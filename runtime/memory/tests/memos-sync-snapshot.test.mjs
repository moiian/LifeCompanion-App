import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemosMemoryStore,readCompanionMemorySnapshot} from '../memos/store.mjs';
import {canonical} from '../schema.mjs';

test('portable logical memory round trip preserves record identity and native query',async()=>{
  const root=await mkdtemp(join(tmpdir(),'droy-memory-sync-'));
  const companionId='companion-test';
  const binding=memorySpaceId=>({directory:join(root,memorySpaceId),companionId,memorySpaceId,state:'active',migration:'complete',initialize:true});
  let source,target;
  try {
    const a=binding('space-a'),b=binding('space-b');
    source=await MemosMemoryStore.open(a);
    const record=await source.record({operationId:'test-record',record:{kind:'fact',payload:{text:'霜莓-417'},sourceRefs:['im:companion-test:msg-one']}});
    await source.close();source=null;
    const snapshot=readCompanionMemorySnapshot(a);
    assert.equal(snapshot.records[0].recordId,record.recordId);
    target=await MemosMemoryStore.open(b);
    assert.equal((await target.importSyncSnapshot(snapshot)).restored,true);
    assert.equal((await target.get({recordId:record.recordId})).payload.text,'霜莓-417');
    assert.equal((await target.importSyncSnapshot(snapshot)).replayed,true);
    await target.close();target=null;
    assert.equal(canonical(readCompanionMemorySnapshot(b)),canonical(snapshot));
  }finally{await source?.close();await target?.close();await rm(root,{recursive:true,force:true});}
});
