import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizePlan,normalizeRequirements,initialState,applyPlan,applyAction,lifeView,setSettings,batchFacts,feedbackDocument,tasksOn,dayAt,applyReward,patchRequirements,lifeQuery,ledgerDocument,normalizeLedger,assertLedgerExtension,assertLegacyFeedback,restoreLedger} from '../life/contract.mjs';
const epoch=Date.parse('2030-01-02T10:00:00+08:00');
const plan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:true,title:'Synthetic',zone:'Asia/Shanghai',
start_date:'2030-01-01',end_date:'2030-01-31',goals:[{id:'demo',title:'Demo',description:''}],
tasks:[{id:'demo_a',goal_id:'demo',title:'A',description:'',completion:'manual',repeat:'daily',points:2},
{id:'demo_b',goal_id:'demo',title:'B',description:'',completion:'manual',repeat:'weekly',weekdays:[3],points:3},
{id:'demo_c',goal_id:'demo',title:'C',description:'',completion:'manual',repeat:'once',date:'2030-01-02',points:1}]};
const fixture=(real=false)=>{const s=initialState();applyPlan(s,real?{...plan,sample:false,tasks:plan.tasks.map(t=>({...t,id:t.id.replace('demo_','real_')}))}:plan);setSettings(s,{companion_id:'fixture',enabled:true});return s;};
const act=(s,key,task='a',type='complete',at=epoch,revision=1)=>applyAction(s,{event_id:key,instance_id:(s.plan.sample?'demo_':'real_')+task+'@2030-01-02',revision,type},at,'batch_'+key);
test('strict plan and requirements validation',()=>{
 assert.equal(normalizePlan(plan).tasks.length,3);
 assert.throws(()=>normalizePlan({...plan,command:'bad'}));
 assert.throws(()=>normalizePlan({...plan,end_date:'2030-02-30'}));
 assert.throws(()=>normalizePlan({...plan,tasks:[{...plan.tasks[0],goal_id:'missing'}]}));
 assert.throws(()=>normalizePlan({...plan,tasks:[{...plan.tasks[0],time_window:{start:'23:00',end:'01:00'}}]}));
 assert.throws(()=>normalizePlan({...plan,sample:false}));
 assert.equal(normalizeRequirements({schema_version:1,revision:1,sample:true,updated_at:'2030-01-02T00:00:00Z',goals:[],constraints:[]}).revision,1);
});
test('calendar and repeat',()=>{
 assert.equal(dayAt(Date.parse('2030-01-01T17:00:00Z'),'Asia/Shanghai'),'2030-01-02');
 assert.deepEqual(tasksOn(plan,'2030-01-02').map(t=>t.id),['demo_a','demo_b','demo_c']);
 assert.deepEqual(tasksOn(plan,'2030-01-03').map(t=>t.id),['demo_a']);
});
test('complete/undo and duplicate event receipt',()=>{
 const s=fixture();assert.equal(act(s,'one').changed,true);assert.equal(act(s,'one').changed,false);
 assert.equal(act(s,'two').changed,false);assert.equal(lifeView(s,epoch).points,2);
 assert.throws(()=>act(s,'one','b'));assert.equal(act(s,'three','a','undo').changed,true);assert.equal(lifeView(s,epoch).points,0);
 const history=lifeQuery(s,{section:'history'},epoch).events;
 assert.deepEqual(history.map(e=>e.net_status),['reversal','undone']);
 assert.ok(history.every(e=>!e.currently_completed));
 assert.equal(act(s,'four').changed,true);assert.equal(lifeView(s,epoch).points,2);
});
test('plan update retains earned values and rejects stale or conflicting docs',()=>{
 const s=fixture();act(s,'one');assert.equal(applyPlan(s,plan),false);
 assert.throws(()=>applyPlan(s,{...plan,title:'conflict'}));
 applyPlan(s,{...plan,revision:2,tasks:plan.tasks.slice(1)});
 assert.equal(lifeView(s,epoch).rows.find(r=>r.id==='demo_a').archived,true);
 assert.equal(lifeView(s,epoch).points,2);assert.throws(()=>applyPlan(s,plan));assert.throws(()=>act(s,'two','b'));
 assert.equal(act(s,'undo','a','undo',epoch,2).changed,true);assert.equal(lifeView(s,epoch).points,0);
});
test('pending facts never delay first eligibility; undo and authorization',()=>{
 const s=fixture(true);act(s,'one');act(s,'two','b','complete',epoch+15000);act(s,'three','c','complete',epoch+50000);
 assert.equal(s.batches.length,1);const b=s.batches[0];assert.equal(b.due,epoch);
 assert.equal(batchFacts(s,b,epoch+60000).length,3);
 act(s,'four','b','undo',epoch+55000);assert.equal(batchFacts(s,b,epoch+60000).length,2);
 b.status='claimed';act(s,'five','a','undo',epoch+59000);assert.equal(batchFacts(s,b,epoch+60000).length,0);
 setSettings(s,{companion_id:'fixture',enabled:false});assert.equal(batchFacts(s,b,epoch).length,0);
});
test('no feedback from different sample domain, expiry and stale day',()=>{
 const s=fixture();act(s,'one');assert.equal(s.batches.length,1);assert.equal(batchFacts(s,s.batches[0],epoch)[0].sample,true);assert.equal(batchFacts(s,s.batches[0],epoch+300000).length,0);
 assert.throws(()=>act(s,'two','b','complete',epoch+86400000));
 assert.equal(feedbackDocument(s,2).events.length,1);
 applyPlan(s,{...plan,sample:false,revision:2,goals:[{id:'g',title:'Real',description:''}],tasks:[{...plan.tasks[0],id:'r',goal_id:'g'}]});
 assert.equal(feedbackDocument(s,3).events.length,0);assert.equal(lifeView(s,epoch).points,0);
});

test('reward redemption is atomic with balance and idempotency; undo is not blocked',()=>{
 const s=fixture();act(s,'one');act(s,'two','b');
 applyReward(s,{type:'add',reward_id:'r1',title:'Synthetic reward',cost:4},epoch);
 assert.equal(lifeView(s,epoch).points,5);
 applyReward(s,{type:'redeem',reward_id:'r1',redemption_id:'x1'},epoch);
 applyReward(s,{type:'redeem',reward_id:'r1',redemption_id:'x1'},epoch);
 assert.equal(lifeView(s,epoch).points,1);assert.equal(s.redemptions.length,1);
 assert.throws(()=>applyReward(s,{type:'redeem',reward_id:'r1',redemption_id:'x2'},epoch));
 act(s,'undo','a','undo',epoch+1000);assert.equal(lifeView(s,epoch).balance,-1);assert.equal(lifeView(s,epoch).points,0);
 applyReward(s,{type:'disable',reward_id:'r1'},epoch);assert.equal(lifeView(s,epoch).rewards.length,0);
 assert.equal(lifeView(s,epoch).redemptions.length,1);
});

test('multi-recipient preference is durable data; each event earns once, each selected recipient gets its own batch',()=>{
 const s=fixture(true);setSettings(s,{companion_ids:['a','b','a'],enabled:true});
 act(s,'one');act(s,'two','b','complete',epoch+8000);act(s,'three','c','complete',epoch+15000);
 assert.equal(s.events.length,3);assert.equal(lifeView(s,epoch).points,6);
 assert.deepEqual(lifeView(s,epoch).settings,{companion_ids:['a','b'],enabled:true});
 assert.equal(s.batches.length,2);assert.equal(new Set(s.batches.map(b=>b.id)).size,2);
 for(const b of s.batches)assert.equal(batchFacts(s,b,epoch+35000).length,3);
 // Only the removed recipient loses its pending/claimed/sent permission.
 s.batches[0].status='claimed';s.batches[1].status='sent';
 setSettings(s,{companion_ids:['a','c'],enabled:true});
 assert.equal(s.batches[0].status,'claimed');assert.equal(s.batches[1].status,'suppressed');
 assert.equal(s.batches.some(b=>b.companion_id==='c'),false);
 act(s,'undo-c','c','undo',epoch+36000);
 assert.equal(batchFacts(s,s.batches[0],epoch+36000).length,0);
 setSettings(s,{companion_ids:[],enabled:true});
 assert.equal(lifeView(s,epoch).settings.enabled,false);
});

test('late pending event retains its own five minute lifetime',()=>{
 const s=fixture(true);act(s,'one');act(s,'two','b','complete',epoch+299000);
 assert.equal(s.batches[0].due,epoch);
 assert.deepEqual(batchFacts(s,s.batches[0],epoch+300001).map(e=>e.event_id),['two']);
});
test('incremental draft preserves unrelated goals, rejects stale changes, and supports cancellation',()=>{
 const s=fixture(),patch={sample:true,expectedRevision:0,goals:[{id:'a',title:'A',details:''}],cancelGoalIds:[],constraints:['time'],removeConstraints:[]};
 const d=patchRequirements(s,patch,epoch);assert.equal(d.revision,1);
 const second=patchRequirements(s,{...patch,expectedRevision:1,goals:[{id:'b',title:'B',details:''}],constraints:['budget']},epoch);
 assert.equal(second.revision,2);assert.deepEqual(second.goals.map(g=>g.id),['a','b']);assert.deepEqual(second.constraints,['time','budget']);
 assert.throws(()=>patchRequirements(s,{...patch,expectedRevision:1},epoch),/LIFE_REQUIREMENTS_CONFLICT/);
 const third=patchRequirements(s,{...patch,expectedRevision:2,goals:[{id:'b',title:'New B',details:''}],cancelGoalIds:['a'],constraints:[],removeConstraints:['time']},epoch);
 assert.equal(third.revision,3);assert.deepEqual(third.goals.map(g=>g.title),['New B']);assert.deepEqual(third.constraints,['budget']);
 const before=JSON.stringify(s);assert.equal(lifeQuery(s,{section:'requirements'},epoch).revision,3);assert.equal(lifeQuery(s,{section:'today'},epoch).total,3);assert.equal(lifeQuery(s,{section:'plan'},epoch).plan.tasks.length,3);assert.equal(lifeQuery(s,{section:'history'},epoch).events.length,0);assert.equal(JSON.stringify(s),before);
});
test('reward ledger restores 6 to 4, preserves old feedback, prevents replay and rejects divergent histories',()=>{
 const s=fixture();act(s,'one');act(s,'two','b');act(s,'three','c');assert.equal(lifeView(s,epoch).points,6);
 applyReward(s,{type:'add',reward_id:'r',title:'Synthetic reward',cost:2},epoch);
 applyReward(s,{type:'redeem',reward_id:'r',redemption_id:'x'},epoch);
 const remote=ledgerDocument(s,2),feedback=feedbackDocument(s,3);
 assert.equal(feedback.schema_version,1);assert.equal(feedback.events.length,3);
 assertLegacyFeedback(feedback,remote);assert.throws(()=>assertLegacyFeedback({...feedback,events:[...feedback.events,{event_id:'unknown'}]},remote),/LIFE_LEDGER_CONFLICT/);
 const fresh=fixture();assert.equal(restoreLedger(fresh,remote),4);assert.equal(fresh.batches.length,0);
 assert.equal(restoreLedger(fresh,remote),4);assert.equal(fresh.events.length,3);assert.equal(fresh.redemptions.length,1);
 applyReward(fresh,{type:'redeem',reward_id:'r',redemption_id:'x'},epoch);assert.equal(lifeView(fresh,epoch).points,4);
 act(fresh,'undo','a','undo',epoch+1000);assert.equal(lifeView(fresh,epoch).points,2);
 assert.throws(()=>restoreLedger(fresh,remote),/LIFE_LEDGER_CONFLICT/);
 assertLedgerExtension(remote,ledgerDocument(fresh));
 const divergent=fixture();act(divergent,'different');assert.throws(()=>restoreLedger(divergent,remote),/LIFE_LEDGER_CONFLICT/);
 assert.throws(()=>normalizeLedger({...remote,events:[...remote.events,remote.events[0]]}));
 assert.throws(()=>normalizeLedger({...remote,redemptions:[{...remote.redemptions[0],cost:3}]}));
 assert.throws(()=>normalizeLedger({...remote,events:[{...remote.events[0],type:'undo',points:-2}]}));
 applyReward(s,{type:'disable',reward_id:'r'},epoch);const disabled=ledgerDocument(s);assertLedgerExtension(remote,disabled);assert.throws(()=>assertLedgerExtension(disabled,remote));
 assert.equal(restoreLedger(fixture(),disabled),4);
});
