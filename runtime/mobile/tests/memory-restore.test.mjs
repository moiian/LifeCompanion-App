import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@droyagent/memory/schema') return { url: new URL('../../memory/schema.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/memos') return { url: new URL('../../memory/memos/store.mjs', import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());


import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const { CompanionStore } = await import('../companions/store.mjs');
const { CompanionMemorySpaces } = await import('../companions/memory-spaces.mjs');
const { profileFromTemplate } = await import('../companions/profiles.mjs');
const { readCompanionMemorySnapshot } = await import('../../memory/memos/store.mjs');
const { hash } = await import('../memory-sync/github.mjs');
const { restoreCompanion, captureCompanion, captureArchiveFence, portableProfile, recoverCloudRestores } = await import('../memory-sync/snapshot.mjs');
const { createNativeMemorySync } = await import('../memory-sync/controller.mjs');

const repoKey='a'.repeat(64);
const opts={repositoryKey:repoKey};
const at='2026-01-01T00:00:00.000Z';
const snapshot=(id='companion-test',text='synthetic history')=>{
  const persona=portableProfile(profileFromTemplate('kaka',{id,name:'Test companion',now:at}));
  persona.settings.proactiveEnabled=false;
  return {version:1,id,persona,messages:[{id:'msg-1',role:'user',type:'text',status:'sent',createdAt:at,text}],
    learning:{forgottenThrough:'seq:0'},tombstones:[],memory:readCompanionMemorySnapshot(null)};
};
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'droy-memory-restore-')),directory=join(root,'companions');
  const store=await CompanionStore.open({directory}),memorySpaces=await CompanionMemorySpaces.open({directory});
  t.after(async()=>{await store.close();await rm(root,{recursive:true,force:true});});
  return {directory,store,memorySpaces,memoryManagement:new Set(),maintenance:{active:()=>[]},execution:()=>({quiescent:true}),
    locale:()=> 'en',prepareWorkspace:async()=>{},startInstance:async()=>{},emit:()=>{}};
}
const spaceOpt=b=>({memorySpaceId:b.memorySpaceId,revision:b.revision});
// Fixture-only approximation of native offline deletion: use isolated temporary
// SQLite, never run deletion against a device or production archive.
async function retain(r,id,legacy=false){
  const profile=await r.store.getProfile(id),b=await r.memorySpaces.current(id);
  const archiveFence=captureArchiveFence(r.directory,id,b);
  await r.memorySpaces.stageArchive(id,{profile,...(legacy?{}:{archiveFence})});
  await r.memorySpaces.retain(id,{operationId:'test-delete'});
  const db=new DatabaseSync(join(r.directory,'companions.sqlite'));
  try{
    db.exec('PRAGMA foreign_keys=ON;BEGIN IMMEDIATE;');
    for(const table of ['read_positions','messages','companion_state','message_tombstones','name_claims','conversation_state'])
      db.prepare('DELETE FROM '+table+' WHERE companion_id=?').run(id);
    db.prepare('DELETE FROM profiles WHERE id=?').run(id);
    db.exec('COMMIT;');
  }finally{if(db.isTransaction)db.exec('ROLLBACK;');db.close();}
  return r.memorySpaces.current(id);
}
test('clean restore, exact archive recovery, same-name isolation and active conflict',async t=>{
  const r=await fixture(t),a=snapshot(),b=snapshot('companion-other','other history');
  await restoreCompanion(r,a,opts);
  const before=await captureCompanion(r,a.id);
  assert.equal(before.messages[0].text,a.messages[0].text);
  await restoreCompanion(r,b,opts);
  const other=await captureCompanion(r,b.id);
  assert.notEqual(other.persona.name,before.persona.name);
  const retained=await retain(r,a.id);
  await assert.rejects(restoreCompanion(r,snapshot(a.id,'stale'),{...opts,expectedSpace:spaceOpt(retained)}),{code:'SYNC_RESTORE_ARCHIVE_DIVERGED'});
  assert.equal((await r.memorySpaces.current(a.id)).state,'retained');
  await restoreCompanion(r,before,{...opts,expectedSpace:spaceOpt(retained)});
  assert.equal((await r.memorySpaces.current(a.id)).memorySpaceId,retained.memorySpaceId);
  assert.deepEqual(await captureCompanion(r,a.id),before);
  assert.deepEqual(await captureCompanion(r,b.id),other);
  await assert.rejects(restoreCompanion(r,before,opts),{code:'SYNC_LOCAL_CONFLICT'});
});
test('legacy restore is explicit, requires matching receipt and retained memory',async t=>{
  const r=await fixture(t),a=snapshot();
  await restoreCompanion(r,a,opts);
  const before=await captureCompanion(r,a.id),h=hash(before),b=await retain(r,a.id,true);
  await assert.rejects(restoreCompanion(r,before,{...opts,expectedSpace:spaceOpt(b)}),{code:'SYNC_RESTORE_LEGACY_UNVERIFIED'});
  await restoreCompanion(r,before,{...opts,expectedSpace:spaceOpt(b),allowLegacy:true,receipt:{localHash:h,remoteHash:h}});
  assert.deepEqual(await captureCompanion(r,a.id),before);
});
test('rollback before product commit permits identical retry; committed restore recovers without cloud',async t=>{
  const r=await fixture(t),a=snapshot();
  const set=r.memorySpaces.setCloudRestoreHash.bind(r.memorySpaces);
  r.memorySpaces.setCloudRestoreHash=async()=>{throw new Error('injected-before-commit');};
  await assert.rejects(restoreCompanion(r,a,opts),/injected-before-commit/);
  r.memorySpaces.setCloudRestoreHash=set;
  const b=await r.memorySpaces.current(a.id);
  assert.ok(b.cloudRestore);assert.equal((await r.store.profiles()).some(x=>x.id===a.id),false);
  await assert.rejects(restoreCompanion(r,snapshot(a.id,'different'),{...opts,expectedSpace:spaceOpt(b)}),{code:'SYNC_RESTORE_PENDING_OTHER'});
  const finish=r.memorySpaces.finishCloudRestore.bind(r.memorySpaces);
  r.memorySpaces.finishCloudRestore=async()=>{throw new Error('injected-after-commit');};
  await assert.rejects(restoreCompanion(r,a,{...opts,expectedSpace:spaceOpt(b)}),/injected-after-commit/);
  assert.ok(r.memoryManagement.has(a.id));
  r.memorySpaces.finishCloudRestore=finish;
  assert.deepEqual(await recoverCloudRestores(r),[{id:a.id,status:'completed'}]);
  assert.equal(r.memoryManagement.has(a.id),false);
  assert.equal((await captureCompanion(r,a.id)).messages[0].text,a.messages[0].text);
  assert.ok((await r.memorySpaces.current(a.id)).cloudReceipt);
  assert.deepEqual(await recoverCloudRestores(r),[]);
});
test('controller rejects stale consent, restores once without publishing and repairs missing receipt',async t=>{
  const r=await fixture(t),a=snapshot(),h=hash(a);
  let published=0;
  const remote={repositoryId:123,manifest:{companions:[{id:a.id,name:'Test companion',hash:h}]}};
  const client={inspect:async()=>remote,read:async()=>a,publish:async()=>{published++;throw new Error('unexpected publish');}};
  const sync=createNativeMemorySync({get:key=>key==='droyCompanions'?r:null},{clientFactory:()=>client});
  const request={repository:'example/test',token:'synthetic'};
  const row=(await sync({...request,operation:'inspect'})).items.find(x=>x.id===a.id);
  assert.equal(row.state,'empty');
  const selected={...request,operation:'sync',confirmed:true,ids:[a.id]};
  assert.equal((await sync(selected)).results[0].code,'SYNC_RESTORE_CONFIRM_REQUIRED');
  assert.equal((await sync({...selected,restoreChoices:{[a.id]:'0'.repeat(64)}})).results[0].code,'SYNC_RESTORE_REFRESH');
  assert.equal((await sync({...selected,restoreChoices:{[a.id]:row.restoreChoice}})).results[0].status,'restored');
  await rm(join(r.directory,'memory-sync-receipts.json'),{force:true});
  assert.equal((await sync(selected)).results[0].status,'unchanged');
  assert.equal(published,0);
});
