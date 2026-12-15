import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LifeStore} from '../life/store.mjs';
import {setSettings,applyPlan,applyAction,applyReward,ledgerDocument,restoreLedger,rewardBalance} from '../life/contract.mjs';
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

test('legacy pending due migration and real SQLite restored ledger survive reopen',()=>{
 const d=mkdtempSync(join(tmpdir(),'life-ledger-fixture-'));let store;
 const epoch=Date.parse('2030-01-02T10:00:00Z'),plan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:true,title:'Fixture',zone:'UTC',start_date:'2030-01-01',end_date:'2030-01-31',goals:[{id:'g',title:'Fixture',description:''}],tasks:[{id:'a',goal_id:'g',title:'A',description:'',completion:'manual',repeat:'daily',points:6}]};
 try{
  store=new LifeStore(d);
  store.mutate(s=>{applyPlan(s,plan);setSettings(s,{companion_id:'fixture',enabled:true});
   applyAction(s,{event_id:'a',instance_id:'a@2030-01-02',revision:1,type:'complete'},epoch,'batch');
   s.batches[0].due=epoch+20000;
   applyReward(s,{type:'add',reward_id:'r',title:'Reward',cost:2},epoch);
   applyReward(s,{type:'redeem',reward_id:'r',redemption_id:'x'},epoch);
  });
  store.close();store=new LifeStore(d);assert.equal(store.read().batches[0].due,epoch);
  assert.equal(rewardBalance(store.read(),true),4);const ledger=ledgerDocument(store.read());
  store.close();store=new LifeStore(join(d,'fresh'));
  store.mutate(s=>applyPlan(s,plan));store.mutate(s=>restoreLedger(s,ledger));
  store.close();store=new LifeStore(join(d,'fresh'));
  assert.equal(rewardBalance(store.read(),true),4);assert.equal(store.read().batches.length,0);assert.equal(store.read().redemptions.length,1);
 }finally{store?.close();rmSync(d,{recursive:true,force:true});}
});
