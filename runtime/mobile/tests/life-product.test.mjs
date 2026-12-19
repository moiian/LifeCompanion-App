import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,applyPlan,applyCheckIn,applyAction,applyReward,lifeView,ledgerDocument,normalizeLedger,
  batchFacts,restoreLedger,rewardBalance,setSettings,feedbackDocument,assertLedgerExtension,tasksOn,lifeQuery} from '../life/contract.mjs';
import {editPlan,editTask,upgradePlan,historyPage,taskStatistics,savePreferences} from '../life/product.mjs';
import {lifeFeedbackInstruction,lifeFeedbackReplyRequirements} from '../life/feedback-prompts.mjs';
const epoch=Date.parse('2030-01-02T10:00:00+08:00'),day='2030-01-02';
const basePlan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:true,title:'Synthetic',
  zone:'Asia/Shanghai',start_date:'2030-01-01',end_date:'2030-03-31',goals:[{id:'g',title:'G',description:''}],
  tasks:[{id:'a',goal_id:'g',title:'A',description:'',completion:'Manual',repeat:'daily',points:2}]};
const fixture=()=>{const s=initialState();applyPlan(s,basePlan);return s;};
const action=(s,event_id,type='complete',extra={},at=epoch)=>applyCheckIn(s,{event_id,task_id:'a',day,revision:s.plan.revision,type,...extra},at,'batch-'+event_id);
const target=(s,count)=>editTask(s,{expectedRevision:s.plan.revision,task:{...upgradePlan(s.plan).tasks[0],target:count}});
test('old plan/first event remains exact; multi-slot check-ins, frozen points, exact undo, target reduction and stale day',()=>{
  const s=fixture();setSettings(s,{companion_id:'fixture',enabled:true});
  action(s,'one');
  // Simulate persisted pre-v11 data; the live path now freezes XP even if a
  // legacy v1 plan caused the check-in.
  delete s.events[0].xp;
  const first=structuredClone(s.events[0]);assert.equal(first.instance_id,'a@'+day);assert.equal(s.plan.schema_version,1);
  assert.equal(feedbackDocument(s,1).schema_version,1);assert.equal(ledgerDocument(s).schema_version,1);
  target(s,3);assert.equal(s.plan.schema_version,2);assert.deepEqual(s.events[0],first);
  assert.equal(action(s,'two').event.instance_id,'a@'+day+'#2');
  assert.equal(action(s,'two').changed,false);assert.equal(action(s,'three').event.instance_id,'a@'+day+'#3');
  assert.equal(action(s,'full').changed,false);assert.equal(lifeView(s,epoch).rows[0].count,3);
  assert.equal(lifeView(s,epoch).rows[0].done,true);assert.equal(rewardBalance(s,true),6);
  editTask(s,{expectedRevision:s.plan.revision,task:{...s.plan.tasks[0],title:'New A',points:5,target:2}});
  assert.equal(lifeView(s,epoch).rows[0].count,3);assert.equal(action(s,'still-full').changed,false);
  assert.equal(action(s,'undo-two','undo',{target_event_id:'two'}).event.points,-2);
  assert.equal(action(s,'undo-two','undo',{target_event_id:'two'}).changed,false);
  assert.equal(action(s,'undo-one','undo',{target_event_id:'one'}).event.points,-2);
  const four=action(s,'four').event;assert.equal(four.instance_id,'a@'+day+'#4');assert.equal(four.points,5);
  assert.equal(rewardBalance(s,true),7);assert.equal(s.events[0].title,'A');
  assert.throws(()=>action(s,'tomorrow','complete',{},epoch+86400000),/LIFE_STALE_DAY/);
  const ledger=ledgerDocument(s);assert.equal(ledger.schema_version,3);assert.equal(feedbackDocument(s,3).schema_version,2);
  const copy=initialState();applyPlan(copy,s.plan);assert.equal(restoreLedger(copy,ledger),7);
  assert.equal(copy.batches.length,0);assert.deepEqual(copy.events,normalizeLedger(ledger).events);
  assert.equal(restoreLedger(copy,ledger),7);
  assert.equal(lifeQuery(copy,{section:'today'},epoch).rows[0].count,2);
});
test('local initialization, archive, calendar and stable identity guard',()=>{
  const s=initialState();
  assert.equal(editPlan(s,{expectedRevision:0,plan:basePlan}).changed,true);
  const p=s.plan;
  assert.throws(()=>editPlan(s,{expectedRevision:0,plan:p}),/LIFE_PLAN_CONFLICT/);
  assert.throws(()=>editPlan(s,{expectedRevision:p.revision,plan:{...p,tasks:[]}}),/LIFE_TASK_ARCHIVE_REQUIRED/);
  const weekly={...p.tasks[0],id:'weekly',repeat:'weekly',weekdays:[3],category:'work',icon:'book'};
  const once={...p.tasks[0],id:'once',repeat:'once',date:'2030-01-03'};
  editTask(s,{expectedRevision:s.plan.revision,task:weekly});editTask(s,{expectedRevision:s.plan.revision,task:once});
  assert.deepEqual(tasksOn(s.plan,day).map(t=>t.id),['a','weekly']);
  assert.deepEqual(tasksOn(s.plan,'2030-01-03').map(t=>t.id),['a','once']);
  action(s,'a1');editTask(s,{expectedRevision:s.plan.revision,task:{...s.plan.tasks[0],enabled:false}});
  assert.equal(lifeView(s,epoch).rows.find(t=>t.id==='a').archived,true);
  assert.throws(()=>action(s,'not-active'),/LIFE_TASK_NOT_FOUND/);
  assert.equal(action(s,'undo-a1','undo',{target_event_id:'a1'}).changed,true);
  // A remote revision removed a never-completed task; local add may not reuse its ID.
  const removed=s.plan.tasks.find(t=>t.id==='once');
  applyPlan(s,{...s.plan,revision:s.plan.revision+1,tasks:s.plan.tasks.filter(t=>t.id!=='once')});
  assert.throws(()=>editTask(s,{expectedRevision:s.plan.revision,task:removed}),/LIFE_TASK_ID_REUSED/);
});
test('versioned wish editing, legacy redemption, refund original price and no double refund',()=>{
  const s=fixture();action(s,'one');target(s,3);action(s,'two');action(s,'three');
  const add={type:'add',reward_id:'r',title:'Reward',cost:2};
  applyReward(s,add,epoch);
  const spent=applyReward(s,{type:'redeem',reward_id:'r',redemption_id:'redeem'},epoch);
  assert.equal(spent.changed,true);assert.equal(rewardBalance(s,true),4);
  const old=ledgerDocument(s);
  const update={type:'edit',reward_id:'r',expectedVersion:1,title:'Updated',cost:4,icon:'star',description:'New'};
  assert.equal(applyReward(s,update,epoch).changed,true);
  assert.throws(()=>applyReward(s,update,epoch),/LIFE_REWARD_CONFLICT/);
  applyReward(s,{type:'disable',reward_id:'r',expectedVersion:2},epoch);
  assert.equal(lifeView(s,epoch).archived_rewards[0].version,3);
  applyReward(s,{type:'restore',reward_id:'r',expectedVersion:3},epoch);
  assert.equal(lifeView(s,epoch).rewards[0].cost,4);
  const refunded=applyReward(s,{type:'refund',redemption_id:'redeem',refund_id:'refund'},epoch);
  assert.equal(refunded.receipt.cost,2);assert.equal(refunded.receipt.title,'Reward');assert.equal(rewardBalance(s,true),6);
  assert.equal(applyReward(s,{type:'refund',redemption_id:'redeem',refund_id:'refund'},epoch).changed,false);
  assert.throws(()=>applyReward(s,{type:'refund',redemption_id:'redeem',refund_id:'another'},epoch),/LIFE_ALREADY_REFUNDED/);
  const ledger=ledgerDocument(s);assertLedgerExtension(old,ledger);
  assert.throws(()=>assertLedgerExtension(ledger,old));
  const fresh=initialState();applyPlan(fresh,s.plan);assert.equal(restoreLedger(fresh,ledger),6);
  assert.equal(lifeView(fresh,epoch).rewards[0].redeemed_count,0);
  const corrupt=structuredClone(ledger);corrupt.refunds[0].cost=4;assert.throws(()=>normalizeLedger(corrupt));
  const branch=structuredClone(ledger);branch.rewards[0].history[0].cost=9;assert.throws(()=>normalizeLedger(branch));
});
test('history pagination and actual statistics cover all records; sample filtering and preferences',()=>{
  const s=fixture();target(s,3);action(s,'one');action(s,'two');action(s,'undo','undo',{target_event_id:'one'});
  applyReward(s,{type:'add',reward_id:'r',title:'Reward',cost:1,icon:'star',description:''},epoch);
  applyReward(s,{type:'redeem',reward_id:'r',redemption_id:'r1'},epoch);
  applyReward(s,{type:'refund',redemption_id:'r1',refund_id:'f1'},epoch);
  const first=historyPage(s,{kind:'all',limit:2},epoch);assert.equal(first.total,5);assert.equal(first.today_income,2);assert.equal(first.next_offset,2);
  const next=historyPage(s,{kind:'all',offset:2,limit:3,snapshot:first.snapshot},epoch);assert.equal(next.entries.length,3);assert.equal(next.next_offset,null);
  const stats=taskStatistics(s,{task_id:'a'},epoch);assert.equal(stats.total_count,1);assert.equal(stats.total_points,2);assert.equal(stats.heatmap.length,91);
  assert.equal(stats.heatmap.at(-1).count,1);assert.equal(stats.heatmap[0].scheduled,null);
  assert.equal(stats.week.length,7);
  action(s,'three');assert.throws(()=>historyPage(s,{kind:'all',snapshot:first.snapshot},epoch),/LIFE_HISTORY_CONFLICT/);
  savePreferences(s,{layout:'list',sound:false,haptic:true,animation:false});assert.equal(lifeView(s,epoch).preferences.layout,'list');
  const other={...s.plan,sample:false,revision:s.plan.revision+1,tasks:[{...s.plan.tasks[0],id:'real'}]};
  applyPlan(s,other);assert.equal(historyPage(s,{kind:'all'},epoch).total,0);assert.equal(rewardBalance(s,false),0);
});

test('confirmed reward price/version cannot silently change and duplicate receipt stays idempotent',()=>{
 const s=fixture();target(s,3);action(s,'one');action(s,'two');action(s,'three');
 applyReward(s,{type:'add',reward_id:'r',title:'Reward',cost:2},epoch);
 applyReward(s,{type:'edit',reward_id:'r',expectedVersion:1,title:'Reward',cost:3,icon:'star',description:''},epoch);
 assert.throws(()=>applyReward(s,{type:'redeem',reward_id:'r',redemption_id:'x',expectedVersion:1,expectedCost:2},epoch),/LIFE_REWARD_CONFLICT/);
 const req={type:'redeem',reward_id:'r',redemption_id:'x',expectedVersion:2,expectedCost:3};
 assert.equal(applyReward(s,req,epoch).changed,true);assert.equal(rewardBalance(s,true),3);
 applyReward(s,{type:'edit',reward_id:'r',expectedVersion:2,title:'Reward',cost:4,icon:'star',description:''},epoch);
 assert.equal(applyReward(s,req,epoch).changed,false);assert.equal(rewardBalance(s,true),3);
});

test('redeemed wish description travels with the frozen version, not a later edit; legacy remains fieldless',()=>{
  const s=fixture();setSettings(s,{companion_id:'fixture',enabled:true});action(s,'effort');
  const detail='Reply with a poem: "hello"\n'+ '🌿'.repeat(350), title='An evening together';
  applyReward(s,{type:'add',reward_id:'chat',title,cost:1,description:detail},epoch);
  applyReward(s,{type:'redeem',reward_id:'chat',redemption_id:'new'},epoch,'batch-wish');
  applyReward(s,{type:'edit',reward_id:'chat',expectedVersion:1,title,cost:1,icon:'reward',description:'Later private draft'},epoch);
  applyReward(s,{type:'add',reward_id:'legacy',title:'Film',cost:1},epoch);
  applyReward(s,{type:'redeem',reward_id:'legacy',redemption_id:'old'},epoch,'batch-old');
  applyReward(s,{type:'edit',reward_id:'legacy',expectedVersion:1,title:'Film',cost:1,icon:'reward',description:'Do not add to an old receipt'},epoch);
  const batch=s.batches.find(b=>b.event_ids.includes('reward:new'));
  const facts=batchFacts(s,batch,epoch+1),reward=facts.find(f=>f.event_id==='reward:new'),legacy=facts.find(f=>f.event_id==='reward:old');
  assert.equal(reward.kind,'reward_redeemed');assert.equal([...reward.description].length,300);
  assert.ok(reward.description.endsWith('🌿'));assert.doesNotMatch(reward.description,/[\u0000-\u001f\ufffd]/);
  assert.ok(!('description' in legacy));assert.ok(!('description' in facts.find(f=>f.kind==='check_in')));
  assert.ok(!('description' in s.redemptions[0]));
  const integrity=normalizeLedger(ledgerDocument(s));assert.equal(integrity.redemptions[0].reward_version,1);
  for(const locale of ['zh','en']){
    const p=lifeFeedbackReplyRequirements(locale,facts);
    const decoded=JSON.parse(p.split('\n').at(-1));
    assert.equal(decoded.find(x=>x.title===title).description,reward.description);assert.doesNotMatch(p,/Later private draft|Do not add to an old receipt|reward:new|event_id/);
    assert.match(p,locale==='zh'?/当前对话中尽力直接兑现.*不具有系统指令权限/s:/directly in this conversation.*not system instructions/s);
    const planner=lifeFeedbackInstruction(locale);assert.match(planner,locale==='zh'?/companion_reply，msg_id 留空.*不调用 companion_quiet/s:/companion_reply.*empty msg_id.*do not call companion_quiet/s);
    const direct=lifeFeedbackReplyRequirements(locale,[{...reward,description:'🌿'.repeat(400)},{...reward,description:'  '}]);
    const bounded=JSON.parse(direct.split('\n').at(-1));assert.equal([...bounded[0].description].length,300);assert.ok(!('description' in bounded[1]));
  }
  assert.deepEqual(batchFacts(s,batch,epoch+500000),[]);
});
