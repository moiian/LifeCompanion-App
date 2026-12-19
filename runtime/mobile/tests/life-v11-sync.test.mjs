import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createNativeLife} from '../native-life.mjs';
import {LifeStore} from '../life/store.mjs';
import {applyPlan,applyCheckIn,applyReward,feedbackDocument,saveRequirements,rewardBalance,MAX_DOCUMENT_BYTES} from '../life/contract.mjs';
import {achievementSnapshot,emptyAchievementState} from '../life/achievement-storage.mjs';
import {syncLedgerDocument} from '../life/sync.mjs';

const epoch=Date.parse('2030-01-02T10:00:00+08:00'), stamp=new Date(epoch).toISOString(),head='1'.repeat(40), next='2'.repeat(40);
const repo_id=42, sample=false;
const initialPlan={schema_version:2,plan_id:'life',revision:1,requirements_revision:1,sample,title:'Synthetic integration test',
  zone:'Asia/Shanghai',start_date:'2030-01-01',end_date:'2030-03-31',goals:[{id:'g',title:'G',description:''}],
  tasks:[{id:'test-a',goal_id:'g',title:'A',description:'',completion:'Manual',repeat:'weekly_count',
    points:6,xp:80,target:5,icon:'task',category:'general',enabled:true}]};
const requirements={schema_version:1,revision:1,sample,updated_at:stamp,goals:[{id:'g',title:'G',details:''}],constraints:[]};
const newRemote=(docs={},branch=head)=>({repo_id,head:branch,sample,docs:{plan:null,requirements:null,feedback:null,ledger:null,...docs}});
const partner={id:'fixture',nickname:'Synthetic partner',avatar:null};
const wish={id:'synthetic-private',title:'synthetic spoiler title',icon:'🎁',tier:'weekly_small',
  description:'synthetic spoiler description',disabled:false,created_at:stamp,updated_at:stamp,sample};
const binding={wishId:wish.id,wishTitle:wish.title,wishIcon:wish.icon,wishDescription:wish.description,
  teaserQuote:'Well done',revealMessage:'synthetic spoiler message',fulfillment:'self'};
const badge={cycleKey:'2030-01',level:2,at:stamp,sample};
const month={key:'2030-01',kind:'month',startDay:'2030-01-01',endDay:'2030-01-31',zone:initialPlan.zone,
  thresholds:[0,100,200,300,400,500,600,700,800,900],partners:Array(5).fill(partner),closed:null,sample};
const week={key:'2030-W01',kind:'week',startDay:'2029-12-31',endDay:'2030-01-06',zone:initialPlan.zone,
  thresholds:[3,5],partners:[partner],closed:null,sample};
const slot=(id,cycleKey,tier,threshold,level,claimed=false)=>({id,cycleKey,tier,threshold,level,partner,
  phase:'bound',attempt:1,binding,claimed:claimed?{kind:'achievement_gift',points:0,xp:0,at:stamp,day:'2030-01-02'}:null,sample});
const seedAchievements={version:1,wishes:[wish],cycles:[month,week],slots:[
  ...[2,4,6,8,10].map(level=>slot('2030-01-lv'+level,month.key,'monthly_major',month.thresholds[level-1],level)),
  slot('2030-W01-small',week.key,'weekly_small',3,null,true),
  slot('2030-W01-big',week.key,'weekly_big',5,null)],badges:[{...badge,level:1},badge]};
const sampleWish={...wish,id:'isolated-sample',sample:true};
function action(s,idx){
  return applyCheckIn(s,{event_id:'check-'+idx,task_id:'test-a',day:'2030-01-02',revision:1,type:'complete'},epoch,'batch-'+idx);
}
function seed(store){
  return store.mutate(s=>{
    applyPlan(s,initialPlan);saveRequirements(s,requirements,epoch);
    for(const i of [1,2,3])action(s,i);
    applyReward(s,{type:'add',reward_id:'shop',title:'Synthetic shop reward',cost:3},epoch);
    applyReward(s,{type:'redeem',reward_id:'shop',redemption_id:'redeemed'},epoch);
    applyReward(s,{type:'refund',redemption_id:'redeemed',refund_id:'refunded'},epoch);
    s.achievements=structuredClone(seedAchievements);
    return {state:structuredClone(s),doc:syncLedgerDocument(s),feedback:feedbackDocument(s,1)};
  });
}
async function route(t){
  const directory=mkdtempSync(join(tmpdir(),'v11-life-sync-'));
  const wakeCalls=[];
  const runtime={directory:join(directory,'companions'),started:true,lifeCheckInSupported:true,locale:()=> 'en',
    maintenance:{recovery(){},cancelRecovery(){}},ctx:{logger:{warn(){}}},store:{profiles:async()=>[]},
    wake:async(...args)=>{wakeCalls.push(args);return true;}};
  const native=createNativeLife({droyCompanions:runtime});
  const server=createServer((req,res)=>native.handle(req,res));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const store=new LifeStore(join(dirname(runtime.directory),'droy-life'));
  t.after(async()=>{native.dispose();store.close();const closed=once(server,'close');server.close();await closed;rmSync(directory,{force:true,recursive:true});});
  const call=async(path,data)=>{
    const result=await fetch('http://127.0.0.1:'+server.address().port+'/droy/native/life'+path,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
    return {status:result.status,body:await result.json()};
  };
  return {store,wakeCalls,call,reopen:()=>native.dispose()};
}
const view=async(call,path,data)=>{
  const r=await call(path,data);assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.body.ok,true);return r.body.result;
};
const confirmArgs=(preview,branch=head)=>({preview_id:preview.preview_id,repo_id,head:branch});
const noSpoilers=x=>assert.doesNotMatch(JSON.stringify(x),/synthetic spoiler|wishId|wishTitle|wishDescription|revealMessage/);
test('HTTP preview/prepare/begin/finish atomically restore complete clears and omit private bindings on every display DTO',async t=>{
  const owner=await route(t),device=await route(t);
  const {state,doc,feedback}=seed(owner.store);
  device.store.mutate(s=>{s.achievements={...emptyAchievementState(),wishes:[sampleWish]};s.settings={enabled:true,companion_ids:[partner.id]};});
  const r=newRemote({plan:state.plan,requirements:state.requirements,feedback,ledger:doc});
  const p=await view(device.call,'/sync-preview',{scope:'all',remote:r});
  assert.equal(p.items.ledger.action,'restore');assert.equal(p.items.feedback.action,'unchanged');
  assert.equal(p.ready,true);assert.equal(p.requires_restore,true);
  assert.equal(p.restore_summary.balance,18);assert.equal(p.restore_summary.xp,240);assert.equal(p.restore_summary.check_ins,3);
  assert.equal(p.restore_summary.redemptions,1);assert.equal(p.restore_summary.refunds,1);assert.equal(p.restore_summary.wishes,1);
  assert.equal(p.restore_summary.achievement_months,1);assert.equal(p.restore_summary.achievement_weeks,1);
  assert.equal(p.restore_summary.achievement_badges,2);assert.equal(p.restore_summary.achievement_gifts,1);
  noSpoilers(p);
  assert.deepEqual((await view(device.call,'/sync-prepare',confirmArgs(p))).writes,{});
  const pending=await view(device.call,'/sync-begin',{...confirmArgs(p),target:head});noSpoilers(pending);
  assert.equal(device.store.read().plan,null);assert.deepEqual(device.store.read().events,[]);
  noSpoilers(await view(device.call,'/sync-status',{repo_id}));
  const receipt=await view(device.call,'/sync-finish',{repo_id,target:head,head,remote_changed:false});
  assert.equal(receipt.status,'success');assert.equal(receipt.restored,true);noSpoilers(receipt);
  const local=device.store.read();
  assert.equal(rewardBalance(local,sample),18);assert.deepEqual(local.plan,state.plan);assert.deepEqual(local.requirements,state.requirements);
  assert.deepEqual(local.events,state.events);assert.deepEqual(local.rewards,state.rewards);assert.deepEqual(local.redemptions,state.redemptions);
  assert.deepEqual(local.refunds,state.refunds);assert.deepEqual(local.batches,[]);assert.deepEqual(device.wakeCalls,[]);
  assert.deepEqual(achievementSnapshot(local,sample),doc.achievements);
  assert.deepEqual(achievementSnapshot(local,true).wishes,[sampleWish]);
  assert.equal((await view(device.call,'/sync-status',{repo_id})).dirty,false);
  const noop=await view(device.call,'/sync-preview',{scope:'all',remote:r});
  assert.equal(noop.items.ledger.action,'unchanged');assert.equal(noop.write_count,0);noSpoilers(noop);
});

test('HTTP transport backup-only payload is absent from preview and fenced by candidate ref; split-domain/oversized imports fail closed',async t=>{
  const f=await route(t);const {state,doc}=seed(f.store);
  const p=await view(f.call,'/sync-preview',{remote:newRemote()});
  assert.equal(p.items.ledger.action,'upload');assert.equal(p.write_count,4);noSpoilers(p);
  const mismatch=await f.call('/sync-prepare',confirmArgs(p,next));
  assert.equal(mismatch.status,409);noSpoilers(mismatch);
  assert.deepEqual((await view(f.call,'/sync-prepare',confirmArgs(p))).writes.ledger.achievements,doc.achievements);
  for(const modified of [
    {...doc,achievements:{...doc.achievements,wishes:[sampleWish]}},
    {...doc,achievements:{...doc.achievements,extra:'x'.repeat(MAX_DOCUMENT_BYTES)}}
  ]){
    const r=await f.call('/sync-preview',{remote:newRemote({plan:state.plan,ledger:modified})});
    assert.equal(r.status,400);noSpoilers(r);
  }
  assert.deepEqual(achievementSnapshot(f.store.read(),sample),doc.achievements);
});

test('local edits after begin protect against replay of the confirmed receipt, including after reopening SQLite',async t=>{
  const owner=await route(t),device=await route(t);const {state,doc,feedback}=seed(owner.store);
  const r=newRemote({plan:state.plan,requirements:state.requirements,feedback,ledger:doc});
  const p=await view(device.call,'/sync-preview',{remote:r});
  await view(device.call,'/sync-begin',{...confirmArgs(p),target:head});
  device.store.mutate(s=>{s.achievements={...emptyAchievementState(),wishes:[{...wish,id:'local-wish'}]};});
  // A durable receipt holds the approved incoming document, but finishing
  // will not replace newly written local state or replay historical claims.
  assert.ok(device.store.read().sync.pending.restore_ledger);device.reopen();
  const result=await view(device.call,'/sync-finish',{repo_id,target:head,head});
  assert.equal(result.status,'partial');assert.equal(result.reason,'local_changed');assert.equal(result.restored,false);noSpoilers(result);
  assert.equal(device.store.read().achievements.wishes[0].id,'local-wish');
  assert.equal(device.store.read().plan,null);assert.deepEqual(device.wakeCalls,[]);
});


test('SQLite restores no partial domain data on write error; pending receipt can safely finish after reopen',async t=>{
  const owner=await route(t),device=await route(t);const {state,doc,feedback}=seed(owner.store);
  const p=await view(device.call,'/sync-preview',{remote:newRemote({plan:state.plan,requirements:state.requirements,feedback,ledger:doc})});
  await view(device.call,'/sync-begin',{...confirmArgs(p),target:head});
  device.store.db.exec("CREATE TRIGGER sync_fixture_reject BEFORE INSERT ON life_wish_pool BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  const failure=await device.call('/sync-finish',{repo_id,target:head,head});assert.equal(failure.status,500);
  const old=device.store.read();assert.equal(old.plan,null);assert.equal(old.requirements,null);assert.deepEqual(old.events,[]);
  assert.deepEqual(old.achievements,emptyAchievementState());assert.equal(old.sync.pending.target,head);
  device.store.db.exec('DROP TRIGGER sync_fixture_reject;');device.reopen();
  assert.equal((await view(device.call,'/sync-finish',{repo_id,target:head,head})).status,'success');
  assert.deepEqual(achievementSnapshot(device.store.read(),sample),doc.achievements);assert.deepEqual(device.wakeCalls,[]);
});

test('known backup baseline allows a one-sided wish edit but preserves claimed slots and rejects simultaneous changes',async t=>{
  const owner=await route(t),device=await route(t);const {state,doc,feedback}=seed(owner.store);
  const base={plan:state.plan,requirements:state.requirements,feedback,ledger:doc};
  let p=await view(device.call,'/sync-preview',{remote:newRemote(base)});
  await view(device.call,'/sync-begin',{...confirmArgs(p),target:head});
  await view(device.call,'/sync-finish',{repo_id,target:head,head});
  const updated={...doc,revision:2,achievements:{...doc.achievements,wishes:[{...wish,title:'Updated synthetic wish'}]}};
  p=await view(device.call,'/sync-preview',{remote:newRemote({...base,ledger:updated},next)});
  assert.equal(p.items.ledger.action,'restore');assert.equal(p.write_count,0);noSpoilers(p);
  await view(device.call,'/sync-begin',{...confirmArgs(p,next),target:next});
  assert.equal((await view(device.call,'/sync-finish',{repo_id,target:next,head:next})).status,'success');
  assert.equal(device.store.read().achievements.wishes[0].title,'Updated synthetic wish');
  assert.equal(device.store.read().achievements.slots.find(s=>s.id.endsWith('-small')).binding.wishTitle,wish.title);
  const later='3'.repeat(40);
  const removed={...updated,revision:3,achievements:{...updated.achievements,
    slots:updated.achievements.slots.map(s=>({...s,claimed:null}))}};
  p=await view(device.call,'/sync-preview',{remote:newRemote({...base,ledger:removed},later)});
  assert.equal(p.ready,false);assert.equal(p.items.ledger.reason,'achievements_diverged');
  assert.equal(device.store.read().achievements.slots.find(s=>s.id.endsWith('-small')).claimed.at,stamp);
  device.store.mutate(s=>{s.achievements.wishes[0].title='Other local title';});
  const concurrent={...updated,revision:3,achievements:{...updated.achievements,wishes:[{...wish,title:'Other remote title'}]}};
  p=await view(device.call,'/sync-preview',{remote:newRemote({...base,ledger:concurrent},later)});
  assert.equal(p.ready,false);assert.equal(p.items.ledger.reason,'achievements_diverged');
  assert.equal(device.store.read().achievements.wishes[0].title,'Other local title');
});

test('a late null-to-assigned partner is a compatible snapshot extension; frozen partner identity is not replaced',async t=>{
  const owner=await route(t),device=await route(t);const {state,doc,feedback}=seed(owner.store);
  seed(device.store);
  device.store.mutate(s=>{
    const cycle=s.achievements.cycles.find(c=>c.kind==='month');cycle.partners=cycle.partners.map(()=>null);
    for(const slot of s.achievements.slots.filter(r=>r.cycleKey===cycle.key)){
      slot.partner=null;slot.phase='pending';slot.attempt=0;slot.binding=null;
    }
  });
  const p=await view(device.call,'/sync-preview',{remote:newRemote({plan:state.plan,requirements:state.requirements,feedback,ledger:doc})});
  assert.equal(p.ready,true);assert.equal(p.items.ledger.action,'restore');
  await view(device.call,'/sync-begin',{...confirmArgs(p),target:head});
  assert.equal((await view(device.call,'/sync-finish',{repo_id,target:head,head})).status,'success');
  assert.deepEqual(achievementSnapshot(device.store.read(),sample),doc.achievements);
  const accidental=structuredClone(doc);accidental.revision=2;
  accidental.achievements.cycles.find(c=>c.kind==='month').partners[0]={...partner,id:'changed'};
  accidental.achievements.slots.find(s=>s.id==='2030-01-lv2').partner={...partner,id:'changed'};
  const conflict=await view(device.call,'/sync-preview',{remote:newRemote({plan:state.plan,requirements:state.requirements,feedback,ledger:accidental},next)});
  assert.equal(conflict.ready,false);assert.equal(conflict.items.ledger.reason,'achievements_diverged');
});
