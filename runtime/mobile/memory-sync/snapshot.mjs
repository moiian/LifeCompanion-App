import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {canonical} from '@droyagent/memory/schema';
import {MemosMemoryStore,readCompanionMemorySnapshot,validateCompanionMemorySnapshot} from '@droyagent/memory/memos';
import {profileFromTemplate,profileNameKeys,profileName,upgradeCompanionPreset} from '../companions/profiles.mjs';
import {CompanionAffectStore,buildLifeFence} from '../companions/affect-store.mjs';
import {fail,validId,LIMIT,hash} from './github.mjs';
const profileFields=['id','templateId','name','nameCustomized','displayName','personality','personalityOverride','behaviorStyle','behaviorStyleOverride','replyStyle','replyStyleOverride','templateVersion','personaRevision','createdAt'];
const stateFields=['impressions','expressions','jargon','jargonCandidates','events','summary','summaryState','summaryThrough','summaryCursor','summaryRevision',
  'learningCursor','learnedThroughMessageId','factLearningCursor','factsThroughMessageId','languageLearningStatus','memoryRevision','forgottenThrough','forgottenMessageIds'];
const cursorFields=['summaryCursor','learningCursor','factLearningCursor','forgottenThrough'];
const settingsFields=['memoryEnabled','allowProfanity','quietHours','proactiveEnabled'];
const v2SettingsFields=[...settingsFields,'affectEnabled','affectMode'];
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(v);
const cursor=v=>typeof v==='string'&&/^seq:\d+$/.test(v)&&Number.isSafeInteger(Number(v.slice(4)));
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const unsafe=/(?:github_pat_[A-Za-z0-9_]{15,}|gh[pousr]_[A-Za-z0-9]{15,}|\bBearer\s+\S+|\bsk-[\w-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_ -]?key|password|access[_ -]?token|密码|令牌)\s*[:=：]\s*\S+|data:[^;\s]+;base64,|iVBORw0KGgo[A-Za-z0-9+/]{40,}|\/9j\/[A-Za-z0-9+/]{40,}|R0lGOD[A-Za-z0-9+/]{40,})/iu;
export function verifyNoSecrets(value){
  if(typeof value==='string'){if(unsafe.test(value))fail('SYNC_SENSITIVE_CONTENT');}
  else if(Array.isArray(value))value.forEach(verifyNoSecrets);
  else if(object(value))for(const [key,item] of Object.entries(value)){
    if(/^(?:base64|apiKey|accessToken|password|authorization|credential|credentialRef|ref)$/i.test(key))fail('SYNC_SENSITIVE_CONTENT');
    verifyNoSecrets(item);
  }
}
export function portableProfile(profile,{includeAffectSettings=false}={}){
  return {...pick(profile,profileFields),settings:pick(profile.settings??{},includeAffectSettings?v2SettingsFields:settingsFields)};
}
export function portableMessage(m){
  const value={...pick(m,['id','clientId','role','createdAt','replyTo','quoteReply','contextSourceIds','contextRange','contextExcluded']),
    type:'text',status:m.status==='failed'?'failed':'sent',text:m.text||m.transcript||''};
  // Text only. Never copy attachment/ref/voice/task objects or asset URLs.
  const media=(m.attachments??[]).map(a=>a.mediaType?.startsWith('image/')?'image':'attachment');
  if(m.type!=='text'||media.length){
    const label=m.type==='task'?'historical task':m.type==='voice'?'voice omitted':m.type==='sticker'?'sticker omitted':m.type==='image'||media.includes('image')?'image omitted':'attachment omitted';
    const ids=(m.attachments??[]).map(a=>a.id).filter(id);
    value.text=(value.text?value.text+'\n':'')+'['+label+(ids.length?'; IDs: '+ids.join(', '):'')+']';
    if(m.type==='task')value.contextExcluded=true;
  }
  if(m.role==='system')value.contextExcluded=true;
  if(!value.text.trim())value.text='[empty message]';
  return value;
}
function remapState(state,fn){const next=structuredClone(state);for(const key of cursorFields)if(next[key]!=null)next[key]=fn(next[key]);return next;}
function remapMessage(message,fn){const next=structuredClone(message);if(next.contextRange)next.contextRange={after:fn(next.contextRange.after),through:fn(next.contextRange.through)};return next;}
function dbFor(runtime,readOnly=false){
  const db=new DatabaseSync(join(runtime.directory,'companions.sqlite'),{readOnly});
  try{db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');if(db.prepare('PRAGMA user_version').get().user_version!==3||
    db.prepare('PRAGMA application_id').get().application_id!==1146241872)fail('SYNC_SCHEMA_UNSUPPORTED');return db;}
  catch(error){db.close();throw error;}
}
function getLocal(db,companionId){
  const row=db.prepare('SELECT data FROM profiles WHERE id=?').get(companionId);
  if(!row)return null;
  const state=JSON.parse(db.prepare('SELECT data FROM companion_state WHERE companion_id=?').get(companionId)?.data??'{}');
  return {profile:JSON.parse(row.data),state,
    messages:db.prepare('SELECT seq,data FROM messages WHERE companion_id=? ORDER BY seq').all(companionId),
    tombstones:db.prepare('SELECT message_id,client_id FROM message_tombstones WHERE companion_id=? ORDER BY message_id').all(companionId)};
}
function readAffectPortable(runtimeOrDirectory,companionId,validMessageIds){
  if(runtimeOrDirectory?.affectStore)return runtimeOrDirectory.affectStore.exportPortable(companionId,{validMessageIds});
  const dir=typeof runtimeOrDirectory==='string'?runtimeOrDirectory:runtimeOrDirectory?.directory;
  if(!dir||!existsSync(join(dir,'affect.sqlite')))return null;
  const store=CompanionAffectStore.open({directory:dir});
  try{return store.exportPortable(companionId,{validMessageIds});}
  finally{store.close();}
}
function readPersonaLifePortable(runtimeOrDirectory,companionId,validMessageIds){
  if(runtimeOrDirectory?.affectStore)return runtimeOrDirectory.affectStore.exportPortableLife?.(companionId,{validMessageIds})??null;
  const dir=typeof runtimeOrDirectory==='string'?runtimeOrDirectory:runtimeOrDirectory?.directory;
  if(!dir||!existsSync(join(dir,'affect.sqlite')))return null;
  const store=CompanionAffectStore.open({directory:dir});
  try{return store.exportPortableLife?.(companionId,{validMessageIds})??null;}
  finally{store.close();}
}
function projectSnapshot(local,binding,companionId,{affect=null,personaLife=null}={}) {
  const sequences=local.messages.map(row=>row.seq);
  const rank=v=>{if(!cursor(v))fail('SYNC_CURSOR_INVALID');const n=Number(v.slice(4));let a=0,b=sequences.length;while(a<b){const mid=(a+b)>>1;if(sequences[mid]<=n)a=mid+1;else b=mid;}return 'seq:'+a;};
  const state=pick(local.state,stateFields);
  // A purge boundary in the binding is also a historical source exclusion.
  const boundary=Math.max(Number((state.forgottenThrough??'seq:0').slice(4)),Number((binding?.sourceCaptureBoundary??'seq:0').slice(4)));
  if(!Number.isSafeInteger(boundary)||boundary<0)fail('SYNC_CURSOR_INVALID');
  state.forgottenThrough='seq:'+boundary;
  const useV3=Boolean(personaLife);
  const useV2=!useV3&&Boolean(affect);
  const value={version:useV3?3:useV2?2:1,id:companionId,persona:portableProfile(local.profile,{includeAffectSettings:useV2||useV3}),
    messages:local.messages.map(row=>remapMessage(portableMessage(JSON.parse(row.data)),rank)),
    learning:remapState(state,rank),tombstones:local.tombstones,memory:readCompanionMemorySnapshot(binding,{retained:true}),
    ...(useV3?{affect:affect??null,personaLife}:useV2?{affect}:{})};
  validateSnapshot(value,companionId);
  return value;
}
// Called only during native offline deletion, before source rows disappear.
// Never persist the snapshot itself; the digest proves the exact portable
// chat, learning, tombstones, persona and memory projection.
export function captureArchiveFence(directory,companionId,binding) {
  const db=dbFor({directory},true);
  try {
    db.exec('BEGIN;');
    const local=getLocal(db,companionId);
    if(!local || local.state.replyDraft || local.state.pendingMessageIds?.length || local.state.waitingUntil || local.state.pendingIntent)return null;
    const validIds=new Set(local.messages.map(row=>JSON.parse(row.data).id));
    const affect=readAffectPortable(directory,companionId,validIds);
    const personaLife=readPersonaLifePortable(directory,companionId,validIds);
    return hash(projectSnapshot(local,binding,companionId,{affect,personaLife}));
  } finally {if(db.isTransaction)db.exec('ROLLBACK');db.close();}
}
function localProjection(runtime,companionId,binding,db) {
  const local=getLocal(db,companionId);
  if(!local)fail('SYNC_LOCAL_CHANGED');
  const validIds=new Set(local.messages.map(row=>JSON.parse(row.data).id));
  const affect=readAffectPortable(runtime,companionId,validIds);
  const personaLife=readPersonaLifePortable(runtime,companionId,validIds);
  return projectSnapshot(local,binding,companionId,{affect,personaLife});
}
export async function captureCompanion(runtime,companionId){
  if(!validId(companionId))fail('SYNC_INVALID_ID');
  if(runtime.memoryManagement.has(companionId)||runtime.maintenance.active(companionId).length||!runtime.execution(companionId).quiescent)fail('SYNC_COMPANION_BUSY');
  runtime.memoryManagement.add(companionId);
  try{
    const binding=await runtime.memorySpaces.current(companionId);
    if(runtime.maintenance.active(companionId).length||!runtime.execution(companionId).quiescent)fail('SYNC_COMPANION_BUSY');
    const db=dbFor(runtime,true);
    try{
      db.exec('BEGIN;');
      const local=getLocal(db,companionId);if(!local)return null;
      if(local.state.replyDraft||local.state.pendingMessageIds?.length||local.state.waitingUntil||local.state.pendingIntent)fail('SYNC_COMPANION_BUSY');
      const validIds=new Set(local.messages.map(row=>JSON.parse(row.data).id));
      const affect=readAffectPortable(runtime,companionId,validIds);
      const personaLife=readPersonaLifePortable(runtime,companionId,validIds);
      return projectSnapshot(local,binding,companionId,{affect,personaLife});
    }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
  }finally{runtime.memoryManagement.delete(companionId);}
}
function only(value,keys){return object(value)&&Object.keys(value).every(k=>keys.includes(k));}
function validatePortableAffect(affect){
  if(!only(affect,['schemaVersion','algorithmVersion','affectRevision','growthRevision','asOf','baseline','events','growthChanges'])
    ||affect.schemaVersion!==1||typeof affect.algorithmVersion!=='string'||!affect.algorithmVersion.length||affect.algorithmVersion.length>32
    ||!Number.isSafeInteger(affect.affectRevision)||affect.affectRevision<0
    ||!Number.isSafeInteger(affect.growthRevision)||affect.growthRevision<0
    ||!Number.isFinite(affect.asOf)||affect.asOf<0
    ||(affect.baseline!==null&&!object(affect.baseline))
    ||!Array.isArray(affect.events)||affect.events.length>200
    ||!Array.isArray(affect.growthChanges)||affect.growthChanges.length>64)fail('SYNC_SNAPSHOT_INVALID');
  for(const ev of affect.events){
    if(!only(ev,['stableRoot','phase','observedAt','kind','targetRoot','proposal','sourceDeps','algorithmVersion'])
      ||!id(ev.stableRoot)||typeof ev.phase!=='string'||!['appraisal','delivery','reappraisal'].includes(ev.phase)
      ||!Number.isFinite(ev.observedAt)||typeof ev.kind!=='string'||!['appraisal','direct','reappraisal'].includes(ev.kind)
      ||(ev.targetRoot!==undefined&&!id(ev.targetRoot))
      ||!object(ev.proposal)||!Array.isArray(ev.sourceDeps)||ev.sourceDeps.length>32||ev.sourceDeps.some(s=>!id(s))
      ||typeof ev.algorithmVersion!=='string'||!ev.algorithmVersion.length)fail('SYNC_SNAPSHOT_INVALID');
  }
  for(const g of affect.growthChanges){
    if(!only(g,['changeId','reviewId','traitKey','targetValue','previousValue','delta','sourceRoots','createdAt','effectiveAt','shortLabel'])
      ||!id(g.changeId)||!id(g.reviewId)||typeof g.traitKey!=='string'||!g.traitKey.length||g.traitKey.length>64
      ||!Number.isFinite(g.targetValue)||Math.abs(g.targetValue)>0.6001
      ||!Number.isFinite(g.previousValue)||!Number.isFinite(g.delta)
      ||!Array.isArray(g.sourceRoots)||g.sourceRoots.length>32||g.sourceRoots.some(s=>!id(s))
      ||!Number.isFinite(g.createdAt)
      ||(g.effectiveAt!==undefined&&(!Number.isFinite(g.effectiveAt)||g.effectiveAt<0))
      ||typeof g.shortLabel!=='string'||Buffer.byteLength(g.shortLabel)>256)fail('SYNC_SNAPSHOT_INVALID');
  }
}
function validatePortablePersonaLife(life){
  if(!only(life,['schemaVersion','configEpoch','lifeRevision','publicRevision','lastPublicOrder','lifeState','publicState','publicOps','receipts'])
    ||life.schemaVersion!==1
    ||!Number.isSafeInteger(life.configEpoch)||life.configEpoch<0
    ||!Number.isSafeInteger(life.lifeRevision)||life.lifeRevision<0
    ||!Number.isSafeInteger(life.publicRevision)||life.publicRevision<0
    ||!Number.isSafeInteger(life.lastPublicOrder)||life.lastPublicOrder<0
    ||(life.lifeState!==null&&!object(life.lifeState))
    ||(life.publicState!==null&&!object(life.publicState))
    ||!Array.isArray(life.publicOps)||life.publicOps.length>128
    ||!Array.isArray(life.receipts)||life.receipts.length>200)fail('SYNC_SNAPSHOT_INVALID');
  for(const op of life.publicOps){
    if(!only(op,['operationId','status','createdAt'])
      ||typeof op.operationId!=='string'||!op.operationId.length||op.operationId.length>512
      ||!['applied','withdrawn'].includes(op.status)
      ||!Number.isSafeInteger(op.createdAt)||op.createdAt<0)fail('SYNC_SNAPSHOT_INVALID');
  }
  for(const r of life.receipts){
    if(!only(r,['root','phase','receiptId','kind','at','status','sourceIds'])
      ||typeof r.root!=='string'||!r.root.length||r.root.length>192
      ||!['visible','completed'].includes(r.phase)
      ||typeof r.receiptId!=='string'||!r.receiptId.length||r.receiptId.length>192
      ||!['chat','maintenance','learning','work','reminder','checkin','reward'].includes(r.kind)
      ||!Number.isSafeInteger(r.at)||r.at<0||r.status!==r.phase
      ||!Array.isArray(r.sourceIds)||r.sourceIds.length>12
      ||r.sourceIds.some(s=>typeof s!=='string'||!s.length||s.length>192))fail('SYNC_SNAPSHOT_INVALID');
  }
}
export function validateSnapshot(value,companionId){
  const isV3=value?.version===3;
  const isV2=value?.version===2;
  const topKeys=isV3
    ?['version','id','persona','messages','learning','tombstones','memory','affect','personaLife']
    :isV2
      ?['version','id','persona','messages','learning','tombstones','memory','affect']
      :['version','id','persona','messages','learning','tombstones','memory'];
  const allowedSettings=(isV2||isV3)?v2SettingsFields:settingsFields;
  if(!validId(companionId)||!only(value,topKeys)||![1,2,3].includes(value.version)||value.id!==companionId||
    !only(value.persona,[...profileFields,'settings'])||value.persona.id!==companionId||
    !only(value.persona.settings,allowedSettings)||!Array.isArray(value.messages)||value.messages.length>50000||
    !Array.isArray(value.tombstones)||value.tombstones.length>50000||!only(value.learning,stateFields))fail('SYNC_SNAPSHOT_INVALID');
  if(isV2)validatePortableAffect(value.affect);
  if(isV3){if(value.affect!==null)validatePortableAffect(value.affect);validatePortablePersonaLife(value.personaLife);}
  const p=value.persona,base=profileFromTemplate(p.templateId,{id:companionId});
  if(p.name!==null&&typeof p.name!=='string'||typeof p.nameCustomized!=='boolean'||!date(p.createdAt)||
    !Number.isSafeInteger(p.personaRevision)||p.personaRevision<1||
    !Number.isSafeInteger(p.templateVersion)||p.templateVersion!==base.templateVersion)fail('SYNC_PERSONA_INVALID');
  for(const k of ['displayName','personality','behaviorStyle','replyStyle'])
    if(!only(p[k],['zh','en'])||typeof p[k].zh!=='string'||typeof p[k].en!=='string'||Buffer.byteLength(p[k].zh)>16384||Buffer.byteLength(p[k].en)>16384)fail('SYNC_PERSONA_INVALID');
  for(const k of ['personalityOverride','behaviorStyleOverride','replyStyleOverride'])
    if(typeof p[k]!=='string'||Buffer.byteLength(p[k])>16384)fail('SYNC_PERSONA_INVALID');
  for(const k of ['memoryEnabled','allowProfanity','proactiveEnabled','affectEnabled'])if(p.settings[k]!==undefined&&typeof p.settings[k]!=='boolean')fail('SYNC_PERSONA_INVALID');
  if(p.settings.affectMode!==undefined&&!['appraisal','direct','off'].includes(p.settings.affectMode))fail('SYNC_PERSONA_INVALID');
  const hours=p.settings.quietHours;
  if(hours!==undefined&&(!only(hours,['enabled','start','end'])||typeof hours.enabled!=='boolean'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(hours.start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(hours.end)))fail('SYNC_PERSONA_INVALID');
  profileNameKeys({...base,...p});
  const ids=new Set(),clientIds=new Set();
  const checkCursor=v=>{if(!cursor(v)||Number(v.slice(4))>value.messages.length)fail('SYNC_CURSOR_INVALID');return v;};
  remapState(value.learning,checkCursor);
  for(const m of value.messages){
    if(!only(m,['id','clientId','role','createdAt','replyTo','quoteReply','contextSourceIds','contextRange','contextExcluded','type','status','text'])||
      !id(m.id)||ids.has(m.id)||m.clientId!==undefined&&(!id(m.clientId)||clientIds.has(m.clientId))||
      !['user','assistant','system'].includes(m.role)||m.type!=='text'||!['sent','failed'].includes(m.status)||!date(m.createdAt)||
      typeof m.text!=='string'||!m.text.trim()||Buffer.byteLength(m.text)>131072||
      m.replyTo!==undefined&&!id(m.replyTo)||m.quoteReply!==undefined&&typeof m.quoteReply!=='boolean'||
      m.contextExcluded!==undefined&&typeof m.contextExcluded!=='boolean')fail('SYNC_MESSAGE_INVALID');
    if(m.contextSourceIds!==undefined&&(!Array.isArray(m.contextSourceIds)||m.contextSourceIds.some(v=>!id(v))))fail('SYNC_MESSAGE_INVALID');
    if(m.contextRange){if(!only(m.contextRange,['after','through']))fail('SYNC_MESSAGE_INVALID');remapMessage(m,checkCursor);if(Number(m.contextRange.after.slice(4))>Number(m.contextRange.through.slice(4)))fail('SYNC_CURSOR_INVALID');}
    ids.add(m.id);if(m.clientId!==undefined)clientIds.add(m.clientId);
  }
  const tombIds=new Set();
  for(const t of value.tombstones){
    if(!only(t,['message_id','client_id'])||!id(t.message_id)||ids.has(t.message_id)||tombIds.has(t.message_id)||
      t.client_id!==null&&(!id(t.client_id)||clientIds.has(t.client_id)))fail('SYNC_TOMBSTONE_INVALID');
    tombIds.add(t.message_id);
  }
  validateCompanionMemorySnapshot(value.memory,companionId);
  verifyNoSecrets(value);
  if(Buffer.byteLength(canonical(value)+'\n')>LIMIT)fail('SYNC_LIMIT');
  return value;
}
// Inspect retained content without opening it for writes. Match all known
// local memory revisions, suppression/forget sources and persona fields.
export async function checkRetainedSnapshot(spaces,binding,value,{receipt,allowLegacy=false}={}) {
  binding=await spaces.validateCloudRestoreSpace(binding.memorySpaceId,binding.revision);
  const remoteHash=hash(value);
  if(Object.hasOwn(binding,'archiveFence')) {
    if(binding.archiveFence!==remoteHash)fail('SYNC_RESTORE_ARCHIVE_DIVERGED');
  } else if(!allowLegacy||receipt?.remoteHash!==remoteHash||receipt?.localHash!==remoteHash)fail('SYNC_RESTORE_LEGACY_UNVERIFIED');
  const archived=await spaces.persona(binding.memorySpaceId);
  if(Object.entries(archived).some(([key,v])=>!Object.hasOwn(value.persona,key)||canonical(value.persona[key])!==canonical(v)))fail('SYNC_RESTORE_PERSONA_DIVERGED');
  if(hash(readCompanionMemorySnapshot(binding,{retained:true}))!==hash(value.memory))fail('SYNC_RESTORE_MEMORY_DIVERGED');
}
// Only a missing identity can be restored. Never merge into an active profile.
export async function restoreCompanion(runtime,value,{repositoryKey,receipt,allowLegacy=false,expectedSpace}={}){
  const companionId=value.id;validateSnapshot(value,companionId);
  if(runtime.memoryManagement.has(companionId)||runtime.maintenance.active(companionId).length)fail('SYNC_COMPANION_BUSY');
  runtime.memoryManagement.add(companionId);
  let renamed=false,localHash,profileCommitted=false,activated=false;
  try{
    let db=dbFor(runtime);
    try{if(getLocal(db,companionId))fail('SYNC_LOCAL_CONFLICT');}finally{db.close();}
    const archived=value.persona,base=profileFromTemplate(archived.templateId,{id:companionId,now:archived.createdAt});
    // No saved provider credential, workspace, session, or automatic wake is restored.
    const profile=upgradeCompanionPreset({...base,...archived,settings:{...base.settings,...archived.settings,proactiveEnabled:false},model:null,workspaceId:null,chatSessionId:null});
    const remoteHash=hash(value);
    if(!/^[a-f0-9]{64}$/u.test(repositoryKey??''))fail('SYNC_RESTORE_CONFIRM_REQUIRED');
    const spaces=runtime.memorySpaces;
    let binding=await spaces.current(companionId);
    if((await spaces.list()).some(s=>s.companionId===companionId&&['purging','purged'].includes(s.state)))fail('SYNC_RESTORE_PURGE_FENCE');
    if(binding) {
      if(!expectedSpace||expectedSpace.memorySpaceId!==binding.memorySpaceId||expectedSpace.revision!==binding.revision)fail('SYNC_RESTORE_REFRESH');
      if(!['active','retained'].includes(binding.state)||binding.restoreOperation||binding.sourceCaptureBoundary&&binding.sourceCaptureBoundary!=='seq:0')fail('SYNC_RESTORE_PURGE_FENCE');
      if(binding.cloudRestore&&(binding.cloudRestore.remoteHash!==remoteHash||binding.cloudRestore.repositoryKey!==repositoryKey))fail('SYNC_RESTORE_PENDING_OTHER');
      if(binding.state==='retained') {
        await checkRetainedSnapshot(spaces,binding,value,{receipt,allowLegacy});
      } else {
        binding=await spaces.validateCloudRestoreSpace(binding.memorySpaceId,binding.revision);
        const existing=hash(readCompanionMemorySnapshot(binding));
        if(existing!==hash(readCompanionMemorySnapshot(null))&&existing!==hash(value.memory))fail('SYNC_RESTORE_MEMORY_DIVERGED');
      }
    } else {
      if(expectedSpace)fail('SYNC_RESTORE_REFRESH');
      binding=await spaces.ensureActiveSpace(companionId,{profile});
    }
    binding=await spaces.beginCloudRestore(binding.memorySpaceId,{expectedRevision:binding.revision,remoteHash,repositoryKey});
    if(binding.state==='active') {
      const store=await MemosMemoryStore.open({directory:binding.directory,companionId,memorySpaceId:binding.memorySpaceId,initialize:true});
      try{await store.importSyncSnapshot(value.memory);}finally{await store.close();}
    }
    if(runtime.affectStore) {
      if(value.version===3&&value.personaLife) {
        if(value.affect) {
          runtime.affectStore.importPortable(companionId,value.affect,{
            memoryRevision:value.learning?.memoryRevision??0,
            personaRevision:profile.personaRevision??1,
            profile,
          });
        } else {
          runtime.affectStore.purgeCompanion(companionId);
        }
        const lifeFence=buildLifeFence({
          companionId,
          memorySpaceId:binding.memorySpaceId,
          personaRevision:profile.personaRevision??1,
          memoryRevision:value.learning?.memoryRevision??0,
          configEpoch:value.personaLife.configEpoch??0,
          affectEnabled:profile.settings?.affectEnabled!==false,
        });
        runtime.affectStore.importPortableLife?.(companionId,value.personaLife,{
          fence:lifeFence,
          now:Date.now(),
        });
      } else if(value.version===2&&value.affect) {
        runtime.affectStore.importPortable(companionId,value.affect,{
          memoryRevision:value.learning?.memoryRevision??0,
          personaRevision:profile.personaRevision??1,
          profile,
        });
        const lifeFence=buildLifeFence({
          companionId,
          memorySpaceId:binding.memorySpaceId,
          personaRevision:profile.personaRevision??1,
          memoryRevision:value.learning?.memoryRevision??0,
          configEpoch:0,
          affectEnabled:profile.settings?.affectEnabled!==false,
        });
        runtime.affectStore.importPortableLife?.(companionId,null,{fence:lifeFence,now:Date.now()});
      } else {
        // v1 restore initializes a clean neutral D1-D4 and persona-life baseline without replaying old chat.
        runtime.affectStore.purgeCompanion(companionId);
      }
    }
    db=dbFor(runtime);
    try{
      db.exec('BEGIN IMMEDIATE;');
      if(getLocal(db,companionId))fail('SYNC_LOCAL_CONFLICT');
      // Preserve the restored ID. A pristine built-in profile on a new install
      // can already claim the same name; never change another profile.
      const claimed=key=>!!db.prepare('SELECT 1 FROM name_claims WHERE name_key=?').get(key);
      if(profileNameKeys(profile).some(claimed)){
        const original=profileName(profile,runtime.locale());let n=2;
        do{profile.name=[...original].slice(0,55).join('')+' ('+(n++)+')';profile.nameCustomized=true;}while(profileNameKeys(profile).some(claimed));
        renamed=true;
      }
      db.prepare('INSERT INTO profiles VALUES(?,?)').run(companionId,JSON.stringify(profile));
      for(const key of profileNameKeys(profile))db.prepare('INSERT INTO name_claims VALUES(?,?)').run(key,companionId);
      const insert=db.prepare('INSERT INTO messages(companion_id,message_id,client_id,fingerprint,data) VALUES(?,?,?,?,?)');
      const sequences=[];
      // Insert then remap cursor-bearing messages after all destination
      // sequence numbers are known. Both steps are within the same transaction.
      for(const m of value.messages){
        const result=insert.run(companionId,m.id,m.clientId??null,hash(m),JSON.stringify(m));
        sequences.push(Number(result.lastInsertRowid));
      }
      const map=v=>{if(!cursor(v))fail('SYNC_CURSOR_INVALID');const n=Number(v.slice(4));if(n>sequences.length)fail('SYNC_CURSOR_INVALID');return 'seq:'+(n?sequences[n-1]:0);};
      const update=db.prepare('UPDATE messages SET data=?,fingerprint=? WHERE companion_id=? AND message_id=?');
      for(const m of value.messages){const next=remapMessage(m,map);update.run(JSON.stringify(next),hash(next),companionId,m.id);}
      for(const t of value.tombstones)db.prepare('INSERT INTO message_tombstones VALUES(?,?,?)').run(companionId,t.message_id,t.client_id);
      db.prepare('INSERT INTO read_positions VALUES(?,?)').run(companionId,sequences.at(-1)??0);
      db.prepare('INSERT INTO companion_state VALUES(?,?)').run(companionId,JSON.stringify({...remapState(value.learning,map),pendingMessageIds:[],chatNeedsReset:true}));
      // Record the exact local projection (including any name adjustment) before
      // the product-store commit; startup can finish without fetching the cloud.
      localHash=hash(localProjection(runtime,companionId,binding,db));
      await spaces.setCloudRestoreHash(binding.memorySpaceId,{remoteHash,repositoryKey,localHash});
      db.exec('COMMIT;'); profileCommitted=true;
    }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
    await spaces.finishCloudRestore(binding.memorySpaceId,{remoteHash,repositoryKey,localHash}); activated=true;
  }finally{if(!profileCommitted||activated)runtime.memoryManagement.delete(companionId);}
  // Native runtime creates a new chat/work workspace, no historical DSH
  // execution event is replayed. Visible history and learning remain intact.
  let restartRequired=false;
  try{await runtime.prepareWorkspace(companionId);await runtime.startInstance(companionId);}
  catch{restartRequired=true;}
  runtime.emit(null,'profile');
  return {renamed,restartRequired,localHash};
}

// C: invoke immediately after memorySpaces.open, before native management
// recovery, prepareWorkspace or startInstance. No remote request or inference.
export async function recoverCloudRestores(runtime,{resumeRuntime=false}={}) {
  const results=[];
  for(const meta of await runtime.memorySpaces.list()) {
    if(!meta.cloudRestorePending)continue;
    const binding=await runtime.memorySpaces.get(meta.memorySpaceId),pending=binding.cloudRestore,id=binding.companionId;
    if(runtime.maintenance.active(id).length)continue;
    runtime.memoryManagement.add(id);
    let committed=false,completed=false;
    try {
      const db=dbFor(runtime,true);
      try {
        db.exec('BEGIN;');
        const local=getLocal(db,id);
        if(!local)continue; // no profile commit: user may retry identical snapshot
        committed=true;
        await runtime.memorySpaces.validateCloudRestoreSpace(binding.memorySpaceId,binding.revision);
        const validIds=new Set(local.messages.map(row=>JSON.parse(row.data).id));
        const affect=readAffectPortable(runtime,id,validIds);
        const personaLife=readPersonaLifePortable(runtime,id,validIds);
        if(!pending.localHash||hash(projectSnapshot(local,binding,id,{affect,personaLife}))!==pending.localHash)fail('SYNC_RESTORE_RECOVERY_CONFLICT');
      }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
      await runtime.memorySpaces.finishCloudRestore(binding.memorySpaceId,pending); completed=true;
      results.push({id,status:'completed'});
    }catch(error){
      // Keep this identity fenced on an uncertain/corrupt commit. Other
      // companions remain usable. Initialization must skip the locked ID.
      committed=true;
      results.push({id,status:'blocked',code:'SYNC_RESTORE_RECOVERY_CONFLICT'});
    }finally{if(!committed||completed)runtime.memoryManagement.delete(id);}
    if(completed&&resumeRuntime&&runtime.started){
      try{await runtime.prepareWorkspace(id);await runtime.startInstance(id);runtime.emit(null,'profile');}
      catch{results.push({id,status:'restart-required'});}
    }
  }
  return results;
}
