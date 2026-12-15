// Logical companion-only backup; never read attachment files, credentials or vector blobs.
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, identity, normalizeRecord, timestamp, RECORD_KINDS } from '../schema.mjs';

export const EMPTY_COMPANION_MEMORY = Object.freeze({
  version:1, originSeq:0, disclosureEpoch:0, records:[], revisions:[], changes:[],
  receipts:[], forgottenSources:[], suppressedSources:[]
});
const fail = () => { throw Object.assign(new Error('MEMORY_SYNC_INVALID'), {code:'MEMORY_SYNC_INVALID'}); };
const omitSpace = value => { const {spaceId,...rest}=value; return rest; };
const safeInteger = value => Number.isSafeInteger(value) && value>=0;
const sourceScope = (source,id) => { identity(source); if(source.startsWith('im:')&&!source.startsWith('im:'+id+':'))fail(); };
const exact = (value,keys) => value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));

function readLogical(db, id, spaceId) {
  const m=db.prepare('SELECT * FROM metadata WHERE singleton=1').get();
  if(!m||m.companion_id!==id||m.space_id!==spaceId)fail();
  const records=db.prepare('SELECT r.data,t.user_text FROM records r LEFT JOIN traces t ON t.id=r.record_id ORDER BY r.record_id').all().map(row=>{
    const value=JSON.parse(row.data);
    if(value.companionId!==id||value.spaceId!==spaceId)fail();
    if(value.payload!==null) {
      if(typeof row.user_text!=='string')fail();
      value.payload.text=row.user_text;
    }
    return omitSpace(value);
  });
  const revisions=db.prepare('SELECT data FROM revisions ORDER BY origin_seq,revision_id').all().map(row=>{
    const value=JSON.parse(row.data);
    if(value.companionId!==id||value.spaceId!==spaceId)fail();
    return omitSpace(value);
  });
  const snapshot={version:1,originSeq:m.origin_seq,disclosureEpoch:m.disclosure_epoch,records,revisions,
    changes:db.prepare('SELECT origin_seq,record_id,revision_id,action FROM changes ORDER BY origin_seq').all(),
    receipts:db.prepare('SELECT operation_id,fingerprint,receipt FROM receipts ORDER BY operation_id').all(),
    forgottenSources:db.prepare('SELECT source_ref FROM forgotten_sources ORDER BY source_ref').all().map(r=>r.source_ref),
    suppressedSources:db.prepare('SELECT source_ref FROM droy_suppressed_sources ORDER BY source_ref').all().map(r=>r.source_ref)};
  validateCompanionMemorySnapshot(snapshot,id);
  return snapshot;
}
export function readCompanionMemorySnapshot(binding, { retained = false } = {}) {
  if(!binding)return structuredClone(EMPTY_COMPANION_MEMORY);
  if((binding.state!=='active'&&!(retained&&binding.state==='retained'))||binding.migration!=='complete')fail();
  const path=join(binding.directory,'memory.sqlite');
  if(!existsSync(path)) {
    if(existsSync(binding.directory+'.identity.json'))fail();
    return structuredClone(EMPTY_COMPANION_MEMORY);
  }
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000; BEGIN;');
    if(db.prepare('PRAGMA application_id').get().application_id!==1146244434||
      db.prepare('PRAGMA user_version').get().user_version!==2)fail();
    return readLogical(db,binding.companionId,binding.memorySpaceId);
  } finally {if(db.isTransaction)db.exec('ROLLBACK');db.close();}
}
const inputKeys=['kind','payload','occurredAt','validFrom','validUntil','sourceRefs','derivedFrom','assertion','actor','retention','state'];
const recordKeys=['schemaVersion','companionId','recordId','revisionId','parentRevisionIds','originNodeId','originSeq','recordedAt',...inputKeys,'lineageRefs','privacy','sharing','evidence'];
function validateRecord(r,id,maxSeq) {
  if(!exact(r,recordKeys)||r.schemaVersion!==1||r.companionId!==id||
    !safeInteger(r.originSeq)||r.originSeq<1||r.originSeq>maxSeq||
    !RECORD_KINDS.includes(r.kind)||!['active','candidate','expired','deleted'].includes(r.state))fail();
  for(const k of ['recordId','revisionId','originNodeId'])identity(r[k]);
  timestamp(r.recordedAt);timestamp(r.occurredAt);
  for(const k of ['sourceRefs','lineageRefs','parentRevisionIds','derivedFrom','evidence'])if(!Array.isArray(r[k])||r[k].length>128)fail();
  for(const s of [...r.sourceRefs,...r.lineageRefs])sourceScope(s,id);
  for(const s of r.parentRevisionIds)identity(s);
  for(const d of r.derivedFrom){if(!exact(d,['recordId','revisionId']))fail();identity(d.recordId);identity(d.revisionId);}
  if(r.state==='deleted') { if(r.payload!==null||r.evidence.length)fail(); }
  else {
    const input=Object.fromEntries(inputKeys.map(k=>[k,r[k]]));
    normalizeRecord({...input,state:r.state==='expired'?'active':r.state},r.recordedAt);
    if(typeof r.payload?.text!=='string')fail();
  }
  for(const e of r.evidence){
    if(!exact(e,['sourceRef','text','occurredAt','role'])||e.role!=='user'||!r.sourceRefs.includes(e.sourceRef)||
      typeof e.text!=='string'||Buffer.byteLength(e.text)>196608)fail();
    sourceScope(e.sourceRef,id);timestamp(e.occurredAt);
  }
  if(r.sharing?.mode!=='local'||r.privacy?.processing!=='authorized-endpoints'||!Array.isArray(r.privacy.categories))fail();
}
export function validateCompanionMemorySnapshot(s,id) {
  identity(id);
  if(!exact(s,Object.keys(EMPTY_COMPANION_MEMORY))||s.version!==1||!safeInteger(s.originSeq)||!safeInteger(s.disclosureEpoch))fail();
  for(const k of ['records','revisions','changes','receipts','forgottenSources','suppressedSources'])
    if(!Array.isArray(s[k])||s[k].length>50000)fail();
  const records=new Map(), revisions=new Map();
  for(const r of s.records){validateRecord(r,id,s.originSeq);if(records.has(r.recordId))fail();records.set(r.recordId,r);}
  for(const r of s.revisions){validateRecord(r,id,s.originSeq);if(revisions.has(r.revisionId)||!records.has(r.recordId))fail();revisions.set(r.revisionId,r);}
  // Every current record must have its own historical identity. Deleted old
  // revisions may have been physically scrubbed by the native forget path.
  for(const r of s.records)if(revisions.get(r.revisionId)?.recordId!==r.recordId||canonical(revisions.get(r.revisionId))!==canonical(r))fail();
  const changes=new Set();
  for(const c of s.changes) {
    if(!exact(c,['origin_seq','record_id','revision_id','action'])||!safeInteger(c.origin_seq)||
      c.origin_seq<1||c.origin_seq>s.originSeq||changes.has(c.origin_seq)||
      revisions.get(c.revision_id)?.recordId!==c.record_id||
      typeof c.action!=='string'||c.action.length>64)fail();
    changes.add(c.origin_seq);
  }
  const receipts=new Set();
  for(const r of s.receipts) {
    if(!exact(r,['operation_id','fingerprint','receipt'])||!/^[0-9a-f]{64}$/.test(r.fingerprint)||typeof r.receipt!=='string')fail();
    identity(r.operation_id);if(receipts.has(r.operation_id))fail();receipts.add(r.operation_id);JSON.parse(r.receipt);
  }
  for(const v of [...s.forgottenSources,...s.suppressedSources])sourceScope(v,id);
  return s;
}
export function importCompanionMemorySnapshot({db,m,save,transaction},snapshot) {
  validateCompanionMemorySnapshot(snapshot,m.companion_id);
  const current=readLogical(db,m.companion_id,m.space_id);
  if(canonical(current)===canonical(snapshot))return {restored:true,replayed:true};
  if(canonical(current)!==canonical(EMPTY_COMPANION_MEMORY))fail();
  const bind=r=>({...r,spaceId:m.space_id});
  return transaction(()=>{
    for(const r of snapshot.records)save(bind(r),'sync',{revision:false});
    for(const r of snapshot.revisions)db.prepare('INSERT INTO revisions VALUES(?,?,?,?)').run(r.revisionId,r.recordId,r.originSeq,canonical(bind(r)));
    for(const c of snapshot.changes)db.prepare('INSERT INTO changes VALUES(?,?,?,?)').run(c.origin_seq,c.record_id,c.revision_id,c.action);
    for(const r of snapshot.receipts)db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(r.operation_id,r.fingerprint,r.receipt);
    for(const s of snapshot.forgottenSources)db.prepare('INSERT INTO forgotten_sources VALUES(?)').run(s);
    for(const s of snapshot.suppressedSources)db.prepare('INSERT INTO droy_suppressed_sources VALUES(?)').run(s);
    db.prepare('UPDATE metadata SET origin_seq=?,disclosure_epoch=? WHERE singleton=1').run(snapshot.originSeq,snapshot.disclosureEpoch);
    return {restored:true,replayed:false};
  });
}
