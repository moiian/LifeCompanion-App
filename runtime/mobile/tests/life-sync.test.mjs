import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,applyPlan,applyCheckIn,applyReward,ledgerDocument,feedbackDocument,saveRequirements,rewardBalance} from '../life/contract.mjs';
import {editTask,upgradePlan} from '../life/product.mjs';
import {syncPreview,beginSync,finishSync,abandonSync,syncStatus,localFingerprint} from '../life/sync.mjs';
const epoch=Date.parse('2030-01-02T10:00:00+08:00'),A='a'.repeat(40),B='b'.repeat(40),C='c'.repeat(40);
const plan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:true,title:'Synthetic',
  zone:'Asia/Shanghai',start_date:'2030-01-01',end_date:'2030-03-31',goals:[{id:'g',title:'G',description:''}],
  tasks:[{id:'a',goal_id:'g',title:'A',description:'',completion:'Manual',repeat:'daily',points:6}]};
const requirements={schema_version:1,revision:1,sample:true,updated_at:new Date(epoch).toISOString(),goals:[{id:'g',title:'G',details:''}],constraints:[]};
const remote=(docs={},head=A,repo_id=1,sample=true)=>({repo_id,head,sample,docs:{plan:null,requirements:null,feedback:null,ledger:null,...docs}});
const fixture=()=>{const s=initialState();applyPlan(s,plan);saveRequirements(s,requirements,epoch);return s;};
const preview=(s,r,choices={},scope='all')=>syncPreview(s,{remote:r,choices,scope},epoch);
const confirm=(s,p,target)=>{beginSync(s,p,target,epoch);return finishSync(s,{repo_id:p.repo_id,target,head:target},epoch+1);};
function after(r,p,head){return remote({...r.docs,...p.writes},head,r.repo_id,r.sample);}
const act=(s,key)=>applyCheckIn(s,{event_id:key,task_id:'a',day:'2030-01-02',revision:s.plan.revision,type:'complete'},epoch,'batch');
test('one preview prepares all four files, commit once, no-op second sync and local dirty tracking',()=>{
 const s=fixture(),r=remote();act(s,'one');applyReward(s,{type:'add',reward_id:'r',title:'Reward',cost:2},epoch);
 applyReward(s,{type:'redeem',reward_id:'r',redemption_id:'x'},epoch);
 const before=JSON.stringify(s),p=preview(s,r);assert.equal(p.ready,true);assert.equal(Object.keys(p.writes).length,4);
 assert.equal(JSON.stringify(s),before);assert.equal(p.local_ledger.balance,4);assert.equal(confirm(s,p,B).status,'success');
 const next=after(r,p,B);const same=preview(s,next);assert.equal(same.ready,true);assert.deepEqual(same.writes,{});
 assert.equal(confirm(s,same,B).status,'success');assert.equal(syncStatus(s,1).dirty,false);
 applyReward(s,{type:'refund',redemption_id:'x',refund_id:'refund'},epoch);assert.equal(syncStatus(s,1).dirty,true);
 const change=preview(s,next);assert.deepEqual(Object.keys(change.writes),['ledger']);assert.equal(change.writes.ledger.refunds.length,1);
});
test('remote plan only change downloads; local edit uploads from known baseline',()=>{
 const s=fixture(),r=remote({plan,requirements});const first=preview(s,r);confirm(s,first,B);const same=after(r,first,B);
 const newer={...plan,revision:2,title:'Remote updated'},cloud=remote({...same.docs,plan:newer},C);
 const pull=preview(s,cloud);assert.equal(pull.ready,true);assert.equal(pull.items.plan.action,'download');assert.equal(pull.next_plan.title,'Remote updated');
 confirm(s,pull,A);const latest=after(cloud,pull,A);
 editTask(s,{expectedRevision:s.plan.revision,task:{...upgradePlan(s.plan).tasks[0],target:3}});
 const push=preview(s,latest);assert.equal(push.items.plan.action,'upload');assert.equal(push.writes.plan.schema_version,2);
 assert.equal(push.writes.plan.revision,s.plan.revision);
});
test('both sides edit, equal revision divergent, no baseline and explicit selection',()=>{
 const s=fixture(),r=remote({plan,requirements}),p=preview(s,r);confirm(s,p,B);const same=after(r,p,B);
 editTask(s,{expectedRevision:s.plan.revision,task:{...upgradePlan(s.plan).tasks[0],target:2}});
 const other={...plan,revision:2,title:'Remote changed'},cloud=remote({...same.docs,plan:other},C);
 const conflict=preview(s,cloud);assert.equal(conflict.ready,false);assert.equal(conflict.items.plan.action,'conflict');
 const pick=preview(s,cloud,{plan:'local'});assert.equal(pick.ready,true);assert.equal(pick.writes.plan.revision,3);
 const chooseRemote=preview(s,cloud,{plan:'remote'});assert.equal(chooseRemote.ready,true);
 assert.equal(chooseRemote.next_plan.title,'Remote changed');assert.equal(chooseRemote.next_plan.revision,3);
 const fresh=fixture(),firstConflict=preview(fresh,remote({plan:{...plan,title:'Different'},requirements}));
 assert.equal(firstConflict.ready,false);assert.equal(firstConflict.items.plan.reason,'no_common_baseline');
 const sameRevision=preview(fixture(),remote({plan:{...plan,revision:2,title:'Different'},requirements}),{},'plan');
 assert.equal(sameRevision.ready,false);
 // Different repository cannot inherit previous baseline.
 const swapped=preview(s,remote({...same.docs},B,2));
 assert.equal(swapped.ready,false);assert.equal(swapped.items.plan.reason,'no_common_baseline');
});
test('requirements conflict, cancellation and known remote deletion remain explicit',()=>{
 const s=fixture(),r=remote({plan,requirements}),p=preview(s,r);confirm(s,p,B);const same=after(r,p,B);
 saveRequirements(s,{...s.requirements,constraints:['Local']},epoch+1);
 const cloud=remote({...same.docs,requirements:{...requirements,revision:2,constraints:['Remote']}},C);
 const q=preview(s,cloud);assert.equal(q.ready,false);assert.equal(q.items.requirements.action,'conflict');
 const chosen=preview(s,cloud,{requirements:'local'});assert.equal(chosen.ready,true);assert.equal(chosen.writes.requirements.revision,3);
 const missing=preview(s,remote({...same.docs,plan:null},C));assert.equal(missing.ready,false);assert.equal(missing.items.plan.reason,'remote_deleted');
 const bad=preview(s,remote({...same.docs,ledger:null},C),{requirements:'local'});assert.equal(bad.ready,false);assert.equal(bad.items.ledger.reason,'remote_deleted');
});
test('fresh device sees restore required and does not overwrite legacy feedback or ledger',()=>{
 const owner=fixture();act(owner,'one');applyReward(owner,{type:'add',reward_id:'r',title:'Reward',cost:2},epoch);
 applyReward(owner,{type:'redeem',reward_id:'r',redemption_id:'x'},epoch);
 const cloud=remote({plan,requirements,feedback:feedbackDocument(owner,2),ledger:ledgerDocument(owner,2)});
 const fresh=initialState(),p=preview(fresh,cloud);assert.equal(p.ready,true);assert.equal(p.requires_restore,true);
 assert.equal(p.items.ledger.action,'restore_required');assert.equal(p.writes.ledger,undefined);assert.equal(p.writes.feedback,undefined);
 assert.equal(confirm(fresh,p,A).status,'partial');assert.equal(rewardBalance(fresh,true),0);assert.equal(fresh.plan.title,plan.title);
 const legacyOnly=preview(initialState(),remote({...cloud.docs,ledger:null}));
 assert.equal(legacyOnly.ready,false);assert.equal(legacyOnly.items.ledger.reason,'unknown_feedback');
 const wrongDomain=preview(fixture(),remote({plan:{...plan,sample:false}},A,1,true));
 assert.equal(wrongDomain.ready,false);assert.equal(wrongDomain.items.plan.reason,'sample_domain');
});
test('local CAS before publication, durable recovery after local concurrent change, no blind replay',()=>{
 const s=fixture(),p=preview(s,remote());act(s,'one');
 assert.throws(()=>beginSync(s,p,B,epoch),/LIFE_SYNC_CONFLICT/);
 const again=preview(s,remote());beginSync(s,again,B,epoch);
 assert.equal(syncStatus(s,1).pending.target,B);
 assert.throws(()=>preview(s,remote()),/LIFE_SYNC_PENDING/);
 applyReward(s,{type:'add',reward_id:'r',title:'Reward',cost:2},epoch);
 const recovered=structuredClone(s);assert.equal(finishSync(recovered,{repo_id:1,target:B,head:C},epoch).reason,'local_changed');
 assert.equal(recovered.rewards.length,1);assert.equal(recovered.events.length,1);assert.equal(syncStatus(recovered,1).dirty,true);
 assert.throws(()=>finishSync(recovered,{repo_id:1,target:B,head:C},epoch));
 assert.throws(()=>abandonSync(s,{repo_id:1,target:B,acknowledged:false},epoch));
 assert.equal(abandonSync(s,{repo_id:1,target:B,acknowledged:true},epoch).status,'unknown');
 assert.equal(s.events.length,1);assert.equal(syncStatus(s,1).pending,null);
});
test('advanced scopes share conflict checks without silently publishing other documents',()=>{
 const s=fixture(),r=remote({plan,requirements:{...requirements,constraints:['Remote']}});
 const all=preview(s,r);assert.equal(all.ready,false);
 const onlyPlan=preview(s,r,{},'plan');assert.equal(onlyPlan.ready,true);assert.deepEqual(onlyPlan.writes,{});
 confirm(s,onlyPlan,A);assert.equal(syncStatus(s,1).dirty,true);
 const onlyDraft=preview(s,r,{requirements:'local'},'requirements');assert.equal(onlyDraft.ready,true);
 assert.deepEqual(Object.keys(onlyDraft.writes),['requirements']);
 const different=preview(s,remote({plan:{...plan,title:'Remote'}},C),{},'ledger');
 assert.equal(different.ready,false);assert.equal(different.items.ledger.reason,'sync_plan_first');
});

test('later Task change after proven commit returns partial; no remote update is silently adopted',()=>{
 const s=fixture(),p=preview(s,remote());beginSync(s,p,B,epoch);
 const receipt=finishSync(s,{repo_id:1,target:B,head:C,remote_changed:true},epoch);
 assert.equal(receipt.status,'partial');assert.equal(receipt.reason,'remote_changed');assert.equal(syncStatus(s,1).dirty,true);
});
