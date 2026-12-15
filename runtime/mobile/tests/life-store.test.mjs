import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LifeStore} from '../life/store.mjs';
import {setSettings} from '../life/contract.mjs';
test('local state survives reopen; failed transaction rolls back',()=>{
 const d=mkdtempSync(join(tmpdir(),'life-fixture-'));let store;
 try{
  store=new LifeStore(d);store.mutate(s=>{s.settings={companion_id:'fixture',enabled:true};});
  assert.deepEqual(store.read().settings,{companion_ids:['fixture'],enabled:true});
  store.mutate(s=>setSettings(s,{companion_ids:['fixture','second'],enabled:true}));
  assert.throws(()=>store.mutate(s=>{s.settings.enabled=false;throw Error('fixture');}));
  assert.equal(store.read().settings.enabled,true);
  store.close();store=new LifeStore(d);assert.deepEqual(store.read().settings,{companion_ids:['fixture','second'],enabled:true});
 }finally{store?.close();rmSync(d,{recursive:true,force:true});}
});
