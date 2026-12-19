import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LifeStore} from '../life/store.mjs';
import {DatabaseSync} from 'node:sqlite';
import {editTask,upgradePlan} from '../life/product.mjs';
import {syncPreview,beginSync,finishSync,syncStatus} from '../life/sync.mjs';
import {setSettings,applyPlan,applyAction,applyReward,ledgerDocument,restoreLedger,rewardBalance,applyCheckIn,initialState} from '../life/contract.mjs';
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
 const epoch=Date.parse('2030-01-02T10:00:00Z'),plan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:false,title:'Fixture',zone:'UTC',start_date:'2030-01-01',end_date:'2030-01-31',goals:[{id:'g',title:'Fixture',description:''}],tasks:[{id:'a',goal_id:'g',title:'A',description:'',completion:'manual',repeat:'daily',points:6}]};
 try{
  store=new LifeStore(d);
  store.mutate(s=>{applyPlan(s,plan);setSettings(s,{companion_id:'fixture',enabled:true});
   applyAction(s,{event_id:'a',instance_id:'a@2030-01-02',revision:1,type:'complete'},epoch,'batch');
   s.batches[0].due=epoch+20000;
   applyReward(s,{type:'add',reward_id:'r',title:'Reward',cost:2},epoch);
   applyReward(s,{type:'redeem',reward_id:'r',redemption_id:'x'},epoch);
  });
  store.close();store=new LifeStore(d);assert.equal(store.read().batches[0].due,epoch);
  assert.equal(rewardBalance(store.read(),false),4);const ledger=ledgerDocument(store.read());
  store.close();store=new LifeStore(join(d,'fresh'));
  store.mutate(s=>applyPlan(s,plan));store.mutate(s=>restoreLedger(s,ledger));
  store.close();store=new LifeStore(join(d,'fresh'));
  assert.equal(rewardBalance(store.read(),false),4);assert.equal(store.read().batches.length,0);assert.equal(store.read().redemptions.length,1);
 }finally{store?.close();rmSync(d,{recursive:true,force:true});}
});

test('real v1 SQLite row migrates without event rewrite, keeps refund and pending sync on reopen',()=>{
 const d=mkdtempSync(join(tmpdir(),'life-product-v1-'));let store;
 const epoch=Date.parse('2030-01-02T10:00:00Z'),plan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:true,title:'Fixture',zone:'UTC',start_date:'2030-01-01',end_date:'2030-01-31',goals:[{id:'g',title:'Fixture',description:''}],tasks:[{id:'a',goal_id:'g',title:'A',description:'',completion:'manual',repeat:'daily',points:6}]};
 const old=initialState();applyPlan(old,plan);applyAction(old,{event_id:'old',instance_id:'a@2030-01-02',revision:1,type:'complete'},epoch,'batch');
 applyReward(old,{type:'add',reward_id:'r',title:'Reward',cost:2},epoch);applyReward(old,{type:'redeem',reward_id:'r',redemption_id:'spent'},epoch);
 delete old.events[0].xp;
 old.version=1;for(const k of ['refunds','preferences','sync','task_registry'])delete old[k];
 const event=structuredClone(old.events[0]),receipt=structuredClone(old.redemptions[0]);
 try{
  const db=new DatabaseSync(join(d,'life.sqlite'));db.exec('CREATE TABLE life_state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); PRAGMA user_version=1;');
  db.prepare('INSERT INTO life_state(id,json) VALUES(1,?)').run(JSON.stringify(old));db.close();
  store=new LifeStore(d);assert.equal(store.read().version,3);assert.deepEqual(store.read().events[0],event);assert.deepEqual(store.read().redemptions[0],receipt);
  store.mutate(s=>editTask(s,{expectedRevision:s.plan.revision,task:{...upgradePlan(s.plan).tasks[0],target:3}}));
  store.mutate(s=>applyCheckIn(s,{event_id:'second',task_id:'a',day:'2030-01-02',revision:s.plan.revision,type:'complete'},epoch,'batch2'));
  store.mutate(s=>applyReward(s,{type:'refund',redemption_id:'spent',refund_id:'refund'},epoch));
  const remote={repo_id:1,sample:true,head:'a'.repeat(40),docs:{plan:null,requirements:null,feedback:null,ledger:null}};
  const preview=syncPreview(store.read(),{remote},epoch);assert.equal(preview.ready,true);
  store.mutate(s=>beginSync(s,preview,'b'.repeat(40),epoch));store.close();store=new LifeStore(d);
  assert.equal(syncStatus(store.read(),1).pending.target,'b'.repeat(40));
  store.mutate(s=>finishSync(s,{repo_id:1,target:'b'.repeat(40),head:'b'.repeat(40)},epoch));
  assert.equal(rewardBalance(store.read(),true),12);assert.deepEqual(store.read().events[0],event);assert.deepEqual(store.read().redemptions[0],receipt);
  assert.equal(store.read().events[1].instance_id,'a@2030-01-02#2');assert.equal(store.read().refunds[0].cost,2);
  store.close();store=new LifeStore(d);assert.equal(syncStatus(store.read(),1).dirty,false);
 }finally{store?.close();rmSync(d,{recursive:true,force:true});}
});
