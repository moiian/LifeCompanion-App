import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyCheckIn,applyPlan,applyReward,checkinXp,dayAt,initialState,ledgerDocument,normalizeLedger,restoreLedger,rewardBalance } from '../life/contract.mjs';
import { editTask,historyPage,taskStatistics } from '../life/product.mjs';
import { LifeStore } from '../life/store.mjs';
import { createNativeLife } from '../native-life.mjs';
import { createServer } from 'node:http';

const week=Date.parse('2030-01-01T20:00:00Z'); // Wednesday in Asia/Shanghai
const fri=Date.parse('2030-01-04T03:00:00Z');
const sun=Date.parse('2030-01-06T15:59:59Z');
const mon=sun+1000;
const plan={schema_version:2,plan_id:'life',revision:1,requirements_revision:1,sample:true,title:'Synthetic',
  zone:'Asia/Shanghai',start_date:'2029-12-30',end_date:'2030-02-28',goals:[{id:'g',title:'Fixture',description:''}],
  tasks:[{id:'a',goal_id:'g',title:'A',description:'',completion:'Manual',repeat:'weekly_count',points:2,xp:37,icon:'task',category:'general',target:2,enabled:true}]};
const cmd=(p,event_id,epoch,type='complete',target_event_id)=>({task_id:'a',day:dayAt(epoch,p.zone),revision:p.revision,event_id,type,
  ...(target_event_id?{target_event_id}:{})});
const apply=(s,key,epoch,type,target)=>applyCheckIn(s,cmd(s.plan,key,epoch,type,target),epoch,'batch');

test('production native life routes freeze weekly_count XP, cap across days, undo previous occurrence once, and reset at local Monday',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'life-v11-http-'));
  const runtime={directory:join(dir,'companions'),maintenance:{cancelRecovery(){},recovery(){}},ctx:{logger:{warn(){}}},store:{profiles:async()=>[],circleDirectory:async()=>[]},locale:()=> 'en',closed:false};
  const api=createNativeLife({get:()=>runtime,logger:{warn(){}}});
  const server=createServer((req,res)=>api.handle(req,res));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));api.dispose();rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port+'/droy/native/life';
  const req=async(path,body)=>{
    const res=await fetch(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.headers.get('Cache-Control'),'no-store');
    return {status:res.status,...await res.json()};
  };
  const now=await req('');assert.equal(now.status,200);
  let current=week;runtime.lifeCheckIn.now=()=>current;
  const call=async(path,body)=>{const response=await req(path,body);assert.equal(response.status,200,JSON.stringify(response));return response.result;};
  const imported=await call('/import',plan);
  assert.equal(imported.rows[0].week_days_remaining,5);
  const a=await call('/check-in',cmd(plan,'first',week));
  assert.equal(a.receipt.event.xp,37);assert.equal(a.view.rows[0].earned_xp,37);
  current=fri;
  const b=await call('/check-in',cmd(plan,'second',fri));
  assert.equal(b.view.rows[0].completed,2);assert.equal(b.view.rows[0].done,true);
  assert.equal((await call('/check-in',cmd(plan,'over',fri))).receipt.changed,false);
  const task={...plan.tasks[0],xp:80,points:7};
  assert.equal((await call('/edit-task',{expectedRevision:1,task})).receipt.plan.revision,2);
  const rev2={...plan,revision:2};
  const undo=cmd(rev2,'undo',fri,'undo','first');
  const u=await call('/check-in',undo);
  assert.equal(u.receipt.event.undo_of,'first');assert.equal(u.receipt.event.xp,-37);assert.equal(u.receipt.event.points,-2);
  assert.equal(u.view.rows[0].count,1);assert.equal((await call('/check-in',undo)).receipt.changed,false);
  current=sun;
  const c=await call('/check-in',cmd(rev2,'third',sun));
  assert.equal(c.receipt.event.xp,80);assert.equal(c.view.balance,9);assert.equal(c.view.week_days_remaining,1);
  assert.equal((await call('/check-in',cmd(rev2,'cap',sun))).receipt.changed,false);
  current=mon;
  assert.equal((await call('')).rows[0].count,0);
  assert.equal((await call('/check-in',cmd(rev2,'fresh',mon))).receipt.event.xp,80);
  const page=await call('/history',{kind:'check_in',limit:2});
  assert.equal(page.today_income_xp,80);assert.equal(page.today_net_points,7);assert.deepEqual(page.entries.map(e=>e.xp),[80,80]);assert.equal(page.next_offset,2);
  const rest=await call('/history',{kind:'checkin',offset:2,snapshot:page.snapshot});
  assert.deepEqual(rest.entries.map(e=>[e.id,e.xp,e.day]),[['undo',-37,'2030-01-04'],['second',37,'2030-01-04'],['first',37,'2030-01-02']]);
  assert.equal((await call('/history',{kind:'achievement'})).total,0);
  assert.equal((await call('/history',{kind:'redeem'})).total,0);
});

test('v2 ledger with frozen points, full store catalog and refunds survives SQLite migration without retroactive XP rewrite',()=>{
  const dir=mkdtempSync(join(tmpdir(),'life-v11-v2-'));let store;
  try{
    const old=initialState();
    const {xp, ...t}=plan.tasks[0];applyPlan(old,{...plan,tasks:[{...t,repeat:'daily'}]});
    apply(old,'old',week);delete old.events[0].xp;
    applyReward(old,{type:'add',reward_id:'reward',title:'Fixture',cost:1},week);
    applyReward(old,{type:'redeem',reward_id:'reward',redemption_id:'spent'},week);
    applyReward(old,{type:'refund',redemption_id:'spent',refund_id:'refund'},week);
    const backup=ledgerDocument(old);
    assert.equal(backup.schema_version,2);
    const v2={...old,version:2};
    const db=new DatabaseSync(join(dir,'life.sqlite'));
    db.exec('CREATE TABLE life_state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); PRAGMA user_version=1;');
    db.prepare('INSERT INTO life_state(id,json) VALUES(1,?)').run(JSON.stringify(v2));db.close();
    store=new LifeStore(dir);
    assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,3);
    assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    assert.equal(store.read().version,3);
    assert.deepEqual(ledgerDocument(store.read()),backup);
    assert.equal(historyPage(store.read(),{kind:'all'},week).today_income_xp,20);
    assert.equal(taskStatistics(store.read(),{task_id:'a'},week).total_xp,20);
    assert.equal(historyPage(store.read(),{kind:'redeem'},week).total,2);
    const revised=store.mutate(s=>editTask(s,{expectedRevision:1,task:{...s.plan.tasks[0],xp:53}}));
    assert.equal(revised.plan.tasks[0].xp,53);
    store.mutate(s=>{const {xp,...legacyEdit}=s.plan.tasks[0];editTask(s,{expectedRevision:2,task:{...legacyEdit,title:'Revised'}});});
    assert.equal(store.read().plan.tasks[0].xp,53);
    const undo=store.mutate(s=>apply(s,'undo-old',week,'undo','old'));
    assert.equal(undo.event.xp,-20);assert.equal(Object.hasOwn(store.read().events[0],'xp'),false);
    assert.equal(rewardBalance(store.read(),true),0);
    store.close();store=new LifeStore(dir);
    assert.equal(checkinXp(store.read().events[0]),20);
    assert.equal(store.read().events[1].xp,-20);
  }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
});

test('only an explicit single-task reset removes independent XP; future coins follow 10x and prior receipts stay frozen',()=>{
  const s=initialState();
  applyPlan(s,{...plan,tasks:[plan.tasks[0],{...plan.tasks[0],id:'b',xp:81}]});
  assert.equal(apply(s,'before-reset',week).event.xp,37);
  const {xp,...task}=s.plan.tasks[0];
  editTask(s,{expectedRevision:1,task:{...task,title:'Legacy rename'}});
  assert.equal(s.plan.tasks[0].xp,37);
  assert.throws(()=>editTask(s,{expectedRevision:1,task,resetXp:true}),/LIFE_PLAN_CONFLICT/);
  for(const cmd of [{expectedRevision:2,task:{...task,xp:12},resetXp:true},{expectedRevision:2,task,resetXp:'yes'}])
    assert.throws(()=>editTask(s,cmd),/LIFE_INVALID_DOCUMENT/);
  editTask(s,{expectedRevision:2,task:{...task,points:4},resetXp:true});
  assert.equal(Object.hasOwn(s.plan.tasks[0],'xp'),false);
  assert.equal(s.plan.tasks[1].xp,81);
  editTask(s,{expectedRevision:3,task:{...s.plan.tasks[0],points:0}});
  assert.equal(apply(s,'after-reset',fri).event.xp,0);
  assert.equal(s.events[0].xp,37);
  assert.equal(apply(s,'undo-frozen',fri,'undo','before-reset').event.xp,-37);
});

test('mixed v3 ledger validates signed XP, cross-day reversal receipts, and imports only matching event prefixes',()=>{
  const old=initialState();applyPlan(old,plan);
  apply(old,'first',week);apply(old,'second',fri);
  const prefix=ledgerDocument(old);
  apply(old,'undo',fri,'undo','first');
  const remote=ledgerDocument(old);
  assert.equal(remote.schema_version,3);
  assert.deepEqual(normalizeLedger(remote),remote);
  const copy=initialState();applyPlan(copy,plan);
  restoreLedger(copy,prefix);restoreLedger(copy,remote);
  assert.deepEqual(copy.events,remote.events);
  const bad=structuredClone(remote);bad.events[2].xp=-1;
  assert.throws(()=>normalizeLedger(bad),/LIFE_INVALID_DOCUMENT/);
  const outside=structuredClone(remote);outside.events[2].at=new Date(mon).toISOString();
  assert.throws(()=>normalizeLedger(outside),/LIFE_INVALID_DOCUMENT/);
  const fork=structuredClone(remote);fork.events[0].xp=36;fork.events[2].xp=-36;
  assert.throws(()=>restoreLedger(copy,fork),/LIFE_LEDGER_CONFLICT/);
});

test('failed mutation cannot commit either check-in or XP and future SQLite versions fail closed',()=>{
  const dir=mkdtempSync(join(tmpdir(),'life-v11-rollback-'));let store;
  try{
    store=new LifeStore(dir);store.mutate(s=>applyPlan(s,plan));
    assert.throws(()=>store.mutate(s=>{apply(s,'rollback',week);throw new Error('fixture');}),/fixture/);
    assert.equal(rewardBalance(store.read(),true),0);assert.deepEqual(store.read().events,[]);
    store.db.exec('PRAGMA user_version=7;');store.close();store=null;
    assert.throws(()=>new LifeStore(dir),/LIFE_SCHEMA_UNSUPPORTED/);
    const db=new DatabaseSync(join(dir,'life.sqlite'));
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,7);db.close();
  }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
});
