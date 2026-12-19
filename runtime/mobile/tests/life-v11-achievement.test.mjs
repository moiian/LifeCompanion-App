import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initialState, applyPlan, applyCheckIn, dayAt } from '../life/contract.mjs';
import {
  achievementOverview, achievementPeriods, achievementHistory, achievementHistoryDetail, achievementRecordRows,
  achievementXpThresholds, claimAchievement, editWish, reserveAchievementClaim, finishAchievementClaim,
  giftTeaser, listWishes, failAchievementClaim, pendingAchievementClaims, recoverAchievementClaims,
  requestAchievementRetry, reviewAchievement, updateAchievements
} from '../life/achievement.mjs';
import {
  achievementSnapshot, migrateAchievementStorage, normalizeAchievementSnapshot, readAchievementStorage,
  restoreAchievementSnapshot, writeAchievementStorage
} from '../life/achievement-storage.mjs';

const moment = (day,clock='11:00:00')=>Date.parse(day+'T'+clock+'+08:00');
const START=moment('2030-04-01');
const TASK={id:'task',goal_id:'g',title:'A synthetic task',description:'',completion:'Manual',repeat:'daily',
  points:2,xp:50,icon:'bolt',category:'life',target:2,enabled:true};
const PLAN={schema_version:2,plan_id:'life',revision:1,requirements_revision:1,sample:false,title:'Exercise fixture',
  zone:'Asia/Shanghai',start_date:'2030-04-01',end_date:'2030-06-30',
  goals:[{id:'g',title:'Goal fixture',description:''}],tasks:[TASK]};
const partners=[
  {id:'companion.three',nickname:'Synthetic Three',avatar:null},
  {id:'companion:one-long',nickname:'Synthetic One',avatar:'/fixture-one'},
  {id:'companion_two',nickname:'Synthetic Two',avatar:null}
];
const fixture=(overrides={},epoch=START,roster=partners)=>{
  const s=initialState();
  applyPlan(s,{...PLAN,...overrides});
  updateAchievements(s,epoch,roster);
  return s;
};
function wish(s,id='wish_a',tier='weekly_small',extra={}){
  return editWish(s,{type:'add',id,title:'A stingray sketch',icon:'⭐',tier,description:'Ink on scrap paper.',...extra},START);
}
function bind(s,slotId,wishId='wish_a',overrides={}){
  const reserved=reserveAchievementClaim(s,START,slotId);
  assert.ok(reserved,slotId);
  assert.equal(finishAchievementClaim(s,START,slotId,reserved.attempt,{wishId,teaserQuote:giftTeaser('warm','en'),
    revealMessage:'Secret congratulations for the fixture.',fulfillment:'companion',...overrides}),true);
  return reserved;
}
function submit(s,n,epoch,taskId='task'){
  return applyCheckIn(s,{type:'complete',event_id:'e'+n,task_id:taskId,revision:s.plan.revision,day:dayAt(epoch,s.plan.zone)},epoch,'b'+n);
}
function undo(s,n,epoch,taskId='task'){
  return applyCheckIn(s,{type:'undo',event_id:'u'+n,task_id:taskId,revision:s.plan.revision,day:dayAt(epoch,s.plan.zone)},epoch,'bu'+n);
}

test('ISO week numbering and Shanghai-local first activation; exact 40%/75% freezes',()=>{
  assert.equal(achievementPeriods('2021-01-01').week.key,'2020-W53');
  assert.equal(achievementPeriods('2024-12-30').week.key,'2025-W01');
  const tasks=[TASK,{...TASK,id:'intake',repeat:'weekly_count',target:5},
    {...TASK,id:'wed',repeat:'weekly',weekdays:[3],target:2}];
  const s=fixture({tasks});
  const before=achievementOverview(s,START).week;
  assert.equal(before.cycleKey,'2030-W14');
  assert.deepEqual(before.slots.map(x=>x.threshold),[9,16]);
  s.plan.tasks=[];
  updateAchievements(s,moment('2030-04-03'),partners);
  assert.deepEqual(achievementOverview(s,moment('2030-04-03')).week.slots.map(x=>x.threshold),[9,16]);
  // 4 remaining days × 2 daily completions; no date assumptions from the clock or prototype.
  const mid=fixture({start_date:'2030-04-04'},moment('2030-04-04','00:30:00'));
  assert.deepEqual(achievementOverview(mid,moment('2030-04-04')).week.slots.map(x=>x.threshold),[4,6]);
  const initial=initialState();applyPlan(initial,PLAN);
  updateAchievements(initial,moment('2030-04-04'),partners,{activating:true});
  assert.deepEqual(achievementOverview(initial,moment('2030-04-04')).week.slots.map(x=>x.threshold),[4,6]);
  const empty=fixture({tasks:[]});
  assert.deepEqual(achievementOverview(empty,START).week.slots.map(x=>x.threshold),[3,6]);
});

test('season uses a monotonic front-loaded gain curve and keeps badges independent of wishes',()=>{
  const s=fixture();
  const {month}=achievementOverview(s,START);
  assert.equal(month.maxXp,2250);
  assert.equal(month.level,1);
  assert.equal(month.badges.length,10);
  assert.equal(month.badges[0].unlocked,true);
  assert.deepEqual(month.slots.map(x=>x.level),[2,4,6,8,10]);
  assert.ok(month.slots.every(x=>x.status==='empty_pool'));
  const increments=month.thresholds.slice(1).map((v,i)=>v-month.thresholds[i]);
  assert.equal(increments.length,9);
  assert.ok(increments.every((x,i)=>x%50===0&&x>0&&(i===0||x>=increments[i-1])));
  assert.equal(achievementXpThresholds(0).at(-1),900);
  assert.equal(achievementXpThresholds(1267).at(-1),1000);
  let n=0;
  while(n<month.thresholds[1]/50){
    submit(s,++n,moment('2030-04-0'+(1+Math.floor((n-1)/2))));
  }
  const today=moment('2030-04-0'+(1+Math.floor((n-1)/2)));
  updateAchievements(s,today);
  const reached=achievementOverview(s,today).month;
  assert.equal(reached.level,2);
  assert.equal(reached.xp,month.thresholds[1]);
  assert.equal(reached.currentLevelXp,0);
  assert.equal(reached.progressPercent,0);
  assert.equal(reached.badges[1].unlocked,true);
  undo(s,n,today);
  updateAchievements(s,today);
  const reversed=achievementOverview(s,today).month;
  assert.equal(reversed.level,1);
  assert.equal(reversed.badges[1].unlocked,true);
  assert.equal(reversed.xp,reached.xp-50);
});

test('stable rotation across weeks, same weekly assignee and alternating monthly slots',()=>{
  const s=fixture();
  const snapshot=achievementOverview(s,START);
  assert.ok(snapshot.week.partner);
  assert.ok(snapshot.week.slots.every(x=>x.partner.id===snapshot.week.partner.id));
  assert.ok(snapshot.month.slots.slice(1).every((x,i)=>x.partner.id!==snapshot.month.slots[i].partner.id));
  updateAchievements(s,START,[{id:'test',nickname:'Fixture',avatar:null}]);
  assert.equal(achievementOverview(s,START).week.partner.id,snapshot.week.partner.id);
  const next=moment('2030-04-08');
  updateAchievements(s,next,[...partners].reverse());
  assert.notEqual(achievementOverview(s,next).week.partner.id,snapshot.week.partner.id);
});

test('empty and nearest-tier fallback, explicit retry, safe teaser and no private fields before claim',()=>{
  const s=fixture();
  let a=achievementOverview(s,START);
  const slot=a.week.slots[0].slotId;
  assert.equal(a.week.slots[0].status,'empty_pool');
  assert.equal(reserveAchievementClaim(s,START,slot),null);
  wish(s,'wish_a','weekly_big');
  assert.throws(()=>editWish(s,{type:'edit',id:'wish_a',price:9},START));
  let reserved=reserveAchievementClaim(s,START,slot);
  assert.deepEqual(reserved.wishes.map(w=>w.id),['wish_a']);
  assert.ok(failAchievementClaim(s,START,slot,reserved.attempt));
  assert.equal(reviewAchievement(s,START,slot).status,'failed');
  assert.equal(requestAchievementRetry(s,START,slot).preparing,true);
  reserved=bind(s,slot,'wish_a',{teaserQuote:'A stingray sketch'});
  assert.equal(reserved.attempt,2);
  const read=JSON.stringify(achievementOverview(s,START));
  for(const secret of ['wishId','wishTitle','wishIcon','wishDescription','revealMessage','A stingray sketch','Ink on scrap paper'])assert.ok(!read.includes(secret),secret);
  assert.equal(reviewAchievement(s,START,slot).teaserQuote,'');
  const management=JSON.stringify(listWishes(s));
  assert.ok(management.includes('A stingray sketch'));
  assert.ok(!management.includes(slot));
  assert.ok(!management.includes('partner'));
  assert.throws(()=>claimAchievement(s,START,slot),{code:'LIFE_ACHIEVEMENT_NOT_READY'});
});

test('claim keeps its atomic, frozen ledger entry; undo locks unclaimed without rebinding',()=>{
  const s=fixture({tasks:[{...TASK,target:3,xp:100}]});
  wish(s);
  const [small,big]=achievementOverview(s,START).week.slots.map(x=>x.slotId);
  bind(s,small);
  bind(s,big);
  for(let i=0;i<16;i++)submit(s,i+1,moment('2030-04-0'+(1+Math.floor(i/3))));
  const sixth=moment('2030-04-06');
  updateAchievements(s,sixth);
  assert.equal(reviewAchievement(s,sixth,big).status,'ready');
  assert.equal(claimAchievement(s,sixth,small).newClaim,true);
  assert.equal(claimAchievement(s,sixth,small).newClaim,false);
  undo(s,16,sixth);
  updateAchievements(s,sixth);
  assert.equal(reviewAchievement(s,sixth,big).status,'locked');
  assert.equal(reviewAchievement(s,sixth,small).status,'claimed');
  assert.equal(reserveAchievementClaim(s,sixth,big),null);
  const receipts=achievementRecordRows(s);
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].kind,'achievement_gift');
  assert.equal(receipts[0].points,0);
  assert.equal(receipts[0].xp,0);
  editWish(s,{type:'edit',id:'wish_a',title:'New title'},sixth);
  editWish(s,{type:'disable',id:'wish_a'},sixth);
  submit(s,17,sixth);
  assert.equal(claimAchievement(s,sixth,big).gift.wishTitle,'A stingray sketch');
});

test('cross-week and cross-month eligible unclaimed slots stay reviewable and claimable',()=>{
  const s=fixture();
  wish(s);
  const before=achievementOverview(s,START);
  const weekSlot=before.week.slots[0].slotId;
  const monthSlot=before.month.slots[0].slotId;
  bind(s,weekSlot);
  bind(s,monthSlot);
  for(let i=0;i<8;i++)submit(s,i+1,moment('2030-04-0'+(1+Math.floor(i/2))));
  const next=moment('2030-05-01');
  updateAchievements(s,next,partners);
  assert.equal(achievementOverview(s,next).historyUnclaimed,2);
  assert.equal(achievementHistory(s,next).total,2);
  for(const key of [before.week.cycleKey,before.month.cycleKey]){
    const detail=achievementHistoryDetail(s,next,key);
    assert.equal(detail.slots[0].status,'ready');
    assert.ok(!JSON.stringify(detail).includes('A stingray sketch'));
  }
  assert.equal(claimAchievement(s,next,weekSlot).gift.wishId,'wish_a');
  assert.equal(claimAchievement(s,next,monthSlot).newClaim,true);
  assert.equal(achievementOverview(s,next).historyUnclaimed,0);
});

test('changing a wish while inference runs never binds stale selected contents',()=>{
  const s=fixture();
  const slotId=achievementOverview(s,START).week.slots[0].slotId;
  wish(s);
  const pending=reserveAchievementClaim(s,START,slotId);
  editWish(s,{type:'edit',id:'wish_a',description:'New content'},START);
  assert.equal(finishAchievementClaim(s,START,slotId,pending.attempt,{wishId:'wish_a',teaserQuote:'',
    revealMessage:'Old result',fulfillment:'self'},pending.wishes[0]),false);
  assert.equal(reviewAchievement(s,START,slotId).status,'failed');
  requestAchievementRetry(s,START,slotId);
  assert.ok(reserveAchievementClaim(s,START,slotId));
  recoverAchievementClaims(s);
  assert.equal(reviewAchievement(s,START,slotId).status,'failed');
  assert.ok(!pendingAchievementClaims(s,START).some(x=>x.slotId===slotId));
});

test('SQLite atomic rollback and snapshot validation preserve both domains independently',()=>{
  const s=fixture();
  wish(s);
  const reserved=reserveAchievementClaim(s,START,achievementOverview(s,START).week.slots[0].slotId);
  assert.ok(reserved);
  const db=new DatabaseSync(':memory:');
  migrateAchievementStorage(db);
  db.exec('BEGIN IMMEDIATE');
  writeAchievementStorage(db,s.achievements);
  db.exec('ROLLBACK');
  assert.equal(readAchievementStorage(db).wishes.length,0);
  db.exec('BEGIN IMMEDIATE');
  writeAchievementStorage(db,s.achievements);
  db.exec('COMMIT');
  const reread={...s,achievements:readAchievementStorage(db)};
  assert.equal(reread.achievements.wishes.length,1);
  assert.equal(reread.achievements.slots.find(x=>x.id===reserved.slotId).phase,'running');
  const snapshot=achievementSnapshot(reread,false);
  assert.ok(snapshot.slots.every(x=>x.phase!=='running'));
  const sample=fixture({sample:true});
  wish(sample,'sample_wish');
  restoreAchievementSnapshot(sample,snapshot,false);
  assert.deepEqual(achievementSnapshot(sample,false),snapshot);
  assert.deepEqual(achievementSnapshot(sample,true).wishes.map(x=>x.id),['sample_wish']);
  const bad=structuredClone(snapshot);
  bad.slots[0].sample=true;
  assert.throws(()=>normalizeAchievementSnapshot(bad,{sample:false}));
  assert.throws(()=>normalizeAchievementSnapshot({...snapshot,slots:snapshot.slots.slice(1)},{sample:false}));
  db.close();
});

test('future and expired plans do not manufacture cycles; completed earlier cycles archive',()=>{
  const future=fixture({start_date:'2030-05-01'});
  assert.equal(achievementOverview(future,START).week,null);
  assert.equal(achievementOverview(future,START).month,null);
  updateAchievements(future,moment('2030-05-01'),partners);
  assert.equal(achievementOverview(future,moment('2030-05-01')).month.cycleKey,'2030-05');
  const expired=fixture({end_date:'2030-04-02'});
  updateAchievements(expired,moment('2030-05-01'),partners);
  assert.equal(achievementOverview(expired,moment('2030-05-01')).month,null);
  assert.equal(achievementHistory(expired,moment('2030-05-01')).total,2);
});

test('collection spans closed and current seasons without leaking the opposite sample domain',()=>{
  const s=initialState();
  s.achievements={version:1,wishes:[],cycles:[],slots:[],badges:[
    {sample:false,cycleKey:'2030-04',level:2,at:'2030-04-07T00:00:00.000Z'},
    {sample:false,cycleKey:'2030-05',level:2,at:'2030-05-03T00:00:00.000Z'},
    {sample:true,cycleKey:'2030-05',level:10,at:'2030-05-09T00:00:00.000Z'}
  ]};
  const collection=achievementOverview(s,START).badgeCollection;
  assert.deepEqual(collection.map(b=>b.level),[1,2,3,4,5,6,7,8,9,10]);
  assert.equal(collection[1].seasonsEarned,2);
  assert.equal(collection[1].firstUnlockedAt,'2030-04-07T00:00:00.000Z');
  assert.equal(collection[1].lastUnlockedAt,'2030-05-03T00:00:00.000Z');
  assert.equal(collection[9].unlocked,false);
});
