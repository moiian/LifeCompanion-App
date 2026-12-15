import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {canonical} from '@droyagent/memory/schema';
import {MemosMemoryStore,readCompanionMemorySnapshot,validateCompanionMemorySnapshot} from '@droyagent/memory/memos';
import {profileFromTemplate,profileNameKeys,profileName} from '../companions/profiles.mjs';
import {fail,validId,LIMIT,hash} from './github.mjs';
const profileFields=['id','templateId','name','nameCustomized','displayName','personality','personalityOverride','behaviorStyle','behaviorStyleOverride','replyStyle','replyStyleOverride','templateVersion','personaRevision','createdAt'];
const stateFields=['impressions','expressions','jargon','jargonCandidates','events','summary','summaryState','summaryThrough','summaryCursor','summaryRevision',
  'learningCursor','learnedThroughMessageId','factLearningCursor','factsThroughMessageId','languageLearningStatus','memoryRevision','forgottenThrough','forgottenMessageIds'];
const cursorFields=['summaryCursor','learningCursor','factLearningCursor','forgottenThrough'];
const settingsFields=['memoryEnabled','allowProfanity','quietHours','proactiveEnabled'];
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(v);
const cursor=v=>typeof v==='string'&&/^seq:\d+$/.test(v)&&Number.isSafeInteger(Number(v.slice(4)));
const same=(a,b)=>canonical(a)===canonical(b);
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const unsafe=/(?:github_pat_[A-Za-z0-9_]{15,}|gh[pousr]_[A-Za-z0-9]{15,}|\bBearer\s+\S+|\bsk-[\w-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_ -]?key|password|access[_ -]?token|密码|令牌)\s*[:=：]\s*\S+|data:[^;\s]+;base64,)/iu;
export function verifyNoSecrets(value){
  if(typeof value==='string'){if(unsafe.test(value))fail('SYNC_SENSITIVE_CONTENT');}
  else if(Array.isArray(value))value.forEach(verifyNoSecrets);
  else if(object(value))for(const [key,item] of Object.entries(value)){
    if(/^(?:base64|apiKey|accessToken|password|authorization|credential|credentialRef|ref)$/i.test(key))fail('SYNC_SENSITIVE_CONTENT');
    verifyNoSecrets(item);
  }
}
export function portableProfile(profile){
  return {...pick(profile,profileFields),settings:pick(profile.settings??{},settingsFields)};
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
      const sequences=local.messages.map(row=>row.seq);
      const rank=v=>{if(!cursor(v))fail('SYNC_CURSOR_INVALID');const n=Number(v.slice(4));let a=0,b=sequences.length;while(a<b){const mid=(a+b)>>1;if(sequences[mid]<=n)a=mid+1;else b=mid;}return 'seq:'+a;};
      const state=pick(local.state,stateFields);
      // A purge boundary in the binding is also a historical source exclusion.
      const boundary=Math.max(Number((state.forgottenThrough??'seq:0').slice(4)),Number((binding?.sourceCaptureBoundary??'seq:0').slice(4)));
      if(!Number.isSafeInteger(boundary)||boundary<0)fail('SYNC_CURSOR_INVALID');
      state.forgottenThrough='seq:'+boundary;
      const value={version:1,id:companionId,persona:portableProfile(local.profile),
        messages:local.messages.map(row=>remapMessage(portableMessage(JSON.parse(row.data)),rank)),
        learning:remapState(state,rank),tombstones:local.tombstones,memory:readCompanionMemorySnapshot(binding)};
      validateSnapshot(value,companionId);
      return value;
    }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
  }finally{runtime.memoryManagement.delete(companionId);}
}
function only(value,keys){return object(value)&&Object.keys(value).every(k=>keys.includes(k));}
export function validateSnapshot(value,companionId){
  if(!validId(companionId)||!only(value,['version','id','persona','messages','learning','tombstones','memory'])||value.version!==1||value.id!==companionId||
    !only(value.persona,[...profileFields,'settings'])||value.persona.id!==companionId||
    !only(value.persona.settings,settingsFields)||!Array.isArray(value.messages)||value.messages.length>50000||
    !Array.isArray(value.tombstones)||value.tombstones.length>50000||!only(value.learning,stateFields))fail('SYNC_SNAPSHOT_INVALID');
  const p=value.persona,base=profileFromTemplate(p.templateId,{id:companionId});
  if(p.name!==null&&typeof p.name!=='string'||typeof p.nameCustomized!=='boolean'||!date(p.createdAt)||
    !Number.isSafeInteger(p.personaRevision)||p.personaRevision<1||
    !Number.isSafeInteger(p.templateVersion)||p.templateVersion!==base.templateVersion)fail('SYNC_PERSONA_INVALID');
  for(const k of ['displayName','personality','behaviorStyle','replyStyle'])
    if(!only(p[k],['zh','en'])||typeof p[k].zh!=='string'||typeof p[k].en!=='string'||Buffer.byteLength(p[k].zh)>16384||Buffer.byteLength(p[k].en)>16384)fail('SYNC_PERSONA_INVALID');
  for(const k of ['personalityOverride','behaviorStyleOverride','replyStyleOverride'])
    if(typeof p[k]!=='string'||Buffer.byteLength(p[k])>16384)fail('SYNC_PERSONA_INVALID');
  for(const k of ['memoryEnabled','allowProfanity','proactiveEnabled'])if(p.settings[k]!==undefined&&typeof p.settings[k]!=='boolean')fail('SYNC_PERSONA_INVALID');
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
// Only a missing identity can be restored. Do not merge a persona into an
// existing local identity, even if the names look identical.
export async function restoreCompanion(runtime,value){
  const companionId=value.id;validateSnapshot(value,companionId);
  if(runtime.memoryManagement.has(companionId))fail('SYNC_COMPANION_BUSY');
  runtime.memoryManagement.add(companionId);
  let renamed=false;
  try{
    let db=dbFor(runtime);
    try{if(getLocal(db,companionId))fail('SYNC_LOCAL_CONFLICT');}finally{db.close();}
    const archived=value.persona,base=profileFromTemplate(archived.templateId,{id:companionId,now:archived.createdAt});
    // No saved provider credential, workspace, session, or automatic wake is restored.
    const profile={...base,...archived,settings:{...base.settings,...archived.settings,proactiveEnabled:false},model:null,workspaceId:null,chatSessionId:null};
    const binding=await runtime.memorySpaces.ensureActiveSpace(companionId,{profile});
    const store=await MemosMemoryStore.open({directory:binding.directory,companionId,memorySpaceId:binding.memorySpaceId,initialize:true});
    try{await store.importSyncSnapshot(value.memory);}finally{await store.close();}
    db=dbFor(runtime);
    try{
      db.exec('BEGIN IMMEDIATE;');
      if(getLocal(db,companionId))fail('SYNC_LOCAL_CONFLICT');
      // Preserve the restored ID. A pristine built-in profile on a new install
      // can already claim the same name; never change another profile.
      const claimed=key=>!!db.prepare('SELECT 1 FROM name_claims WHERE name_key=?').get(key);
      if(profileNameKeys(profile).some(claimed)){
        const original=profileName(profile,runtime.locale());let n=2;
        do{profile.name=[...original].slice(0,55).join('')+' ('+n+++')';profile.nameCustomized=true;}while(profileNameKeys(profile).some(claimed));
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
      db.exec('COMMIT;');
    }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
  }finally{runtime.memoryManagement.delete(companionId);}
  // Native runtime creates a new chat/work workspace, no historical DSH
  // execution event is replayed. Visible history and learning remain intact.
  let restartRequired=false;
  try{await runtime.prepareWorkspace(companionId);await runtime.startInstance(companionId);}
  catch{restartRequired=true;}
  runtime.emit(null,'profile');
  return {renamed,restartRequired};
}
