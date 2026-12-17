import test from 'node:test';
import assert from 'node:assert/strict';
import {LifeService} from '../life/service.mjs';
import {initialState,rewardBalance} from '../life/contract.mjs';
const plan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:false,title:'Synthetic',zone:'Asia/Shanghai',
 start_date:'2030-01-01',end_date:'2030-01-31',goals:[{id:'g',title:'G',description:''}],
 tasks:['a','b','c'].map(id=>({id:'fixture_'+id,goal_id:'g',title:id,description:'',completion:'manual',repeat:'daily',points:1}))};
function fixture({ready=true,quiet=false,busy=false,wakeResult=true,multiple=false,sample=false}={}){
 let now=Date.parse('2030-01-02T10:00:00+08:00'),state=initialState(),counter=0,armed;
 const live={phase:'idle',revision:0,pending:[],workTasks:new Map()},calls=[];
 const store={read:()=>structuredClone(state),mutate(fn){const next=structuredClone(state);const value=fn(next);state=next;return value;},close(){}};
 const profile={id:'companion-fixture',model:{provider:'fixture',model:'fixture'},settings:{proactiveEnabled:true,quietHours:{enabled:quiet,start:'09:00',end:'11:00'}}};
 const second={...profile,id:'companion-second',settings:{...profile.settings,quietHours:{...profile.settings.quietHours,enabled:false}}};
 const profiles=multiple?[profile,second]:[profile],states=new Map(profiles.map(p=>[p.id,{...live,pending:[],workTasks:new Map()}]));
 const rt={lifeCheckInSupported:ready,started:true,closed:false,ctx:{logger:{warn(){}}},state:id=>states.get(id),states,
  store:{profiles:async()=>profiles,getState:async()=>({memoryRevision:0,pendingMessageIds:[]}),getMessage:async(_id,id)=>({id,role:'user'})},
  profileForUse:async id=>profiles.find(p=>p.id===id),clock:async()=>({currentTime:new Date(now).toISOString(),timeZone:'Asia/Shanghai'}),
  chatExecution:id=>({quiescent:typeof busy==='function'?!busy(id):!busy}),maintenance:{recovery(_key,at,fn){armed={at,fn};},cancelRecovery(){armed=null;}},
  wake:async(id,intent)=>{calls.push({id,intent});return wakeResult;}};
 const s=new LifeService(rt,{store,now:()=>now,uuid:()=> 'batch-'+(++counter)});s.import({...plan,sample});
 return {s,rt,profile,store,calls,advance:ms=>{now+=ms;},get armed(){return armed;},
  complete:(key,task='a',type='complete')=>s.action({event_id:key,instance_id:'fixture_'+task+'@2030-01-02',revision:1,type})};
}
test('same pending completions naturally share immediate wake, record receipt, do not replay',async()=>{
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');const due=f.armed.at;f.complete('b','b');f.complete('c','c');
 assert.equal(f.armed.at,due);assert.equal(due,Date.parse('2030-01-02T10:00:00+08:00'));
 await f.s.dispatch();
 assert.equal(f.calls.length,1);const {id,intent}=f.calls[0];
 assert.equal(intent.completions.length,3);assert.equal(intent.sourceIds.length,0);
 assert.equal(f.s.validBatch(id,intent.lifeBatchId),true);
 f.s.recordDelivery(id,intent.lifeBatchId,['msg-1']);await f.s.dispatch();
 assert.equal(f.calls.length,1);assert.equal(f.store.read().batches[0].status,'sent');
});
test('undo before wake removes it, undo during wake invalidates the remaining draft',async()=>{
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');f.complete('b','b');f.complete('undo-a','a','undo');f.advance(20000);
 await f.s.dispatch();const {id,intent}=f.calls[0];assert.equal(intent.completions.length,1);
 f.complete('undo-b','b','undo');assert.equal(f.s.validBatch(id,intent.lifeBatchId),false);
});
test('quiet hours, stop and absent integration never dispatch',async()=>{
 const q=fixture({quiet:true});await q.s.settings({companion_id:q.profile.id,enabled:true});
 q.complete('a');q.advance(20000);await q.s.dispatch();assert.equal(q.calls.length,0);assert.equal(q.store.read().batches[0].status,'suppressed');
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');f.s.cancel(f.profile.id);f.advance(20000);await f.s.dispatch();assert.equal(f.calls.length,0);
 const no=fixture({ready:false});await assert.rejects(no.s.settings({companion_id:no.profile.id,enabled:true}));no.complete('a');assert.equal(no.armed,null);
});
test('busy retries without model calls and expires; undispatched wake retries',async()=>{
 const f=fixture({busy:true});await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');f.advance(20000);await f.s.dispatch();assert.equal(f.calls.length,0);assert.ok(f.armed);
 f.advance(300000);await f.s.dispatch();assert.equal(f.calls.length,0);assert.equal(f.store.read().batches[0].status,'suppressed');
 const w=fixture({wakeResult:false});await w.s.settings({companion_id:w.profile.id,enabled:true});
 w.complete('a');w.advance(20000);await w.s.dispatch();assert.equal(w.calls.length,1);assert.equal(w.store.read().batches[0].status,'pending');
});
test('requirements draft needs a real in-flight user source and has no upload effect',async()=>{
 const f=fixture();const args={sourceMessageId:'source',sample:true,goals:[{id:'g',title:'Synthetic',details:'fixture'}],constraints:[]};
 await assert.rejects(f.s.stageRequirements(f.profile.id,args,[]));
 const draft=await f.s.stageRequirements(f.profile.id,args,['source']);assert.equal(draft.goals.length,1);
 assert.equal(f.store.read().requirements.revision,1);assert.equal(f.calls.length,0);
});

test('two selected companions independently get one wake each; no repeat on subsequent dispatch',async()=>{
 const f=fixture({multiple:true});const ids=[f.profile.id,'companion-second'];
 await f.s.settings({companion_ids:ids,enabled:true});
 f.complete('a');f.advance(8000);f.complete('b','b');f.advance(7000);f.complete('c','c');f.advance(20000);
 await Promise.all([f.s.dispatch(),f.s.dispatch()]);assert.equal(f.calls.length,1);
 await f.s.dispatch();assert.deepEqual(f.calls.map(c=>c.id),ids);
 for(const {id,intent} of f.calls){assert.equal(intent.completions.length,3);assert.equal(f.s.validBatch(id,intent.lifeBatchId),true);f.s.recordDelivery(id,intent.lifeBatchId,['message-'+id]);}
 await f.s.dispatch();assert.equal(f.calls.length,2);assert.equal(f.store.read().events.length,3);
});
test('quiet or busy first recipient does not block an eligible second recipient',async()=>{
 const ids=['companion-fixture','companion-second'];
 for(const options of [{quiet:true},{busy:id=>id===ids[0]}]){
   const f=fixture({multiple:true,...options});await f.s.settings({companion_ids:ids,enabled:true});
   f.complete('a');f.advance(20000);await f.s.dispatch();await f.s.dispatch();
   assert.deepEqual(f.calls.map(c=>c.id),[ids[1]]);
 }
});
test('removing recipients cancels pending delivery for those recipients only; selection does not replay old check-ins',async()=>{
 const f=fixture({multiple:true});const ids=[f.profile.id,'companion-second'];
 await f.s.settings({companion_ids:ids,enabled:true});f.complete('a');
 await f.s.settings({companion_ids:[ids[1]],enabled:true});f.advance(20000);await f.s.dispatch();
 assert.deepEqual(f.calls.map(c=>c.id),[ids[1]]);
 await f.s.settings({companion_ids:ids,enabled:true});await f.s.dispatch();assert.equal(f.calls.length,1);
 await assert.rejects(f.s.settings({companion_ids:['missing'],enabled:true}));
 await f.s.settings({companion_ids:[],enabled:false});assert.equal(f.s.validBatch(ids[1],f.calls[0].intent.lifeBatchId),false);
});

test('sequential idle check-ins each admit immediately without a forced merging window',async()=>{
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 for(const key of ['a','b','c']){
   f.complete(key,key);await f.s.dispatch();
   const call=f.calls.at(-1);assert.deepEqual(call.intent.completions.map(e=>e.event_id),[key]);
   f.s.recordDelivery(call.id,call.intent.lifeBatchId,['message-'+key]);
 }
 assert.equal(f.calls.length,3);
});
test('busy check-in is queued and idle callback advances retry without dropping events',async()=>{
 let busy=true;const f=fixture({busy:()=>busy});await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');const original=f.armed.at;await f.s.dispatch();assert.equal(f.calls.length,0);assert.equal(f.armed.at,original+15000);
 f.advance(100);f.complete('b','b');busy=false;f.s.onRuntimeIdle();assert.equal(f.armed.at,original+100);
 await f.s.dispatch();assert.equal(f.calls.length,1);assert.equal(f.calls[0].intent.completions.length,2);
});
test('pending expired fact does not invalidate newer completion; undo after partial send cancels remainder',async()=>{
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');f.advance(299000);f.complete('b','b');f.advance(1100);
 await f.s.dispatch();assert.equal(f.calls.length,1);const {id,intent}=f.calls[0];
 assert.deepEqual(intent.completions.map(e=>e.event_id),['b']);assert.equal(f.s.validBatch(id,intent.lifeBatchId),true);
 f.s.recordDelivery(id,intent.lifeBatchId,['msg']);f.complete('undo','b','undo');assert.equal(f.s.validBatch(id,intent.lifeBatchId),false);
});
test('draft source recheck and revision CAS prevent stale or unsolicited writes',async()=>{
 const f=fixture();const args={sourceMessageId:'source',sample:true,expectedRevision:0,goals:[{id:'a',title:'A',details:''}],cancelGoalIds:[],constraints:[],removeConstraints:[]};
 await assert.rejects(f.s.stageRequirements(f.profile.id,args,['source'],()=>false),/LIFE_SOURCE_REQUIRED/);
 f.rt.store.getMessage=async()=>({role:'assistant'});await assert.rejects(f.s.stageRequirements(f.profile.id,args,['source']),/LIFE_SOURCE_REQUIRED/);
 f.rt.store.getMessage=async()=>({role:'user'});await f.s.stageRequirements(f.profile.id,args,['source']);
 await assert.rejects(f.s.stageRequirements(f.profile.id,args,['source']),/LIFE_REQUIREMENTS_CONFLICT/);
 const update={...args,expectedRevision:1,goals:[{id:'b',title:'B',details:''}]};await f.s.stageRequirements(f.profile.id,update,['source']);
 assert.deepEqual(f.s.query({section:'requirements'}).draft.goals.map(g=>g.id),['a','b']);
});
test('ledger preview is read-only, missing remote creates first revision, stale local restore rejects',()=>{
 const f=fixture();f.complete('a');f.complete('b','b');f.complete('c','c');
 f.s.reward({type:'add',reward_id:'r',title:'Reward',cost:2});f.s.reward({type:'redeem',reward_id:'r',redemption_id:'x'});
 const upload=f.s.ledgerPreview({mode:'upload',remote:null,feedback:null});assert.equal(upload.document.revision,1);
 assert.equal(f.s.ledgerPreview({mode:'upload',remote:upload.document,feedback:null}).unchanged,true);
 const fresh=fixture();const preview=fresh.s.ledgerPreview({mode:'restore',remote:upload.document,feedback:null});
 assert.equal(preview.balance,1);assert.equal(fresh.store.read().events.length,0);
 fresh.s.ledgerRestore({document:preview.document,expected:preview.expected});assert.equal(fresh.store.read().redemptions.length,1);
 assert.throws(()=>fresh.s.ledgerRestore({document:preview.document,expected:preview.expected}),/LIFE_LEDGER_CONFLICT/);
 const stale=fixture(),pending=stale.s.ledgerPreview({mode:'restore',remote:upload.document,feedback:null});
 stale.complete('different');assert.throws(()=>stale.s.ledgerRestore({document:pending.document,expected:pending.expected}),/LIFE_LEDGER_CONFLICT/);
 assert.equal(stale.store.read().events.length,1);
});

test('quiet and no-reply terminal outcomes never dispatch the same claim again',async()=>{
 for(const outcome of ['quiet','no_reply','failed']){
   const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
   f.complete('a');await f.s.dispatch();const {id,intent}=f.calls[0];
   f.s.finishBatch(id,intent.lifeBatchId,outcome);
   assert.equal(f.store.read().batches[0].status,outcome);assert.equal(f.s.validBatch(id,intent.lifeBatchId),false);
   f.s.onRuntimeIdle();await f.s.dispatch();assert.equal(f.calls.length,1);
 }
});

test('product API returns real changed receipts and keeps confirmed sync token server-side',async()=>{
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 const req={event_id:'p1',task_id:'fixture_a',day:'2030-01-02',revision:1,type:'complete'};
 assert.equal(f.s.checkIn(req).changed,true);assert.equal(f.s.checkIn(req).changed,false);
 await f.s.dispatch();assert.equal(f.calls.length,1);
 const remote={repo_id:1,head:'a'.repeat(40),sample:false,docs:{plan:null,requirements:null,feedback:null,ledger:null}};
 const before=JSON.stringify(f.store.read()),p=f.s.syncPreview({remote});
 assert.equal(p.ready,true);assert.equal(p.write_count,3);assert.equal(JSON.stringify(f.store.read()),before);
 assert.equal(p.upload_documents.ledger.events.length,1);
 const binding={preview_id:p.preview_id,repo_id:1,head:remote.head};
 assert.equal(f.s.syncPrepare(binding).writes.plan.revision,1);
 // A new local fact invalidates an otherwise valid preview before ref publication.
 f.complete('new','b');assert.throws(()=>f.s.syncBegin({...binding,target:'b'.repeat(40)}),/LIFE_SYNC_CONFLICT/);
 const next=f.s.syncPreview({remote}),nextBinding={preview_id:next.preview_id,repo_id:1,head:remote.head};
 f.s.syncPrepare(nextBinding);f.s.syncBegin({...nextBinding,target:'b'.repeat(40)});
 f.complete('later','c');
 assert.equal(f.s.syncFinish({repo_id:1,target:'b'.repeat(40),head:'b'.repeat(40)}).status,'partial');
 assert.equal(f.store.read().events.length,3);
});
test('manual preview checks local revision and expiry without changing existing plan',()=>{
 const f=fixture(),original=f.store.read().plan,proposed={...original,revision:2,title:'Updated'};
 assert.equal(f.s.previewChecked({expectedRevision:1,plan:proposed}).title,'Updated');
 assert.equal(f.store.read().plan.title,original.title);
 f.s.importChecked({expectedRevision:1,plan:proposed});
 assert.throws(()=>f.s.importChecked({expectedRevision:1,plan:proposed}),/LIFE_PLAN_CONFLICT/);
 const remote={repo_id:1,head:'a'.repeat(40),sample:false,docs:{plan:null,requirements:null,feedback:null,ledger:null}};
 const p=f.s.syncPreview({remote});f.advance(600001);
 assert.throws(()=>f.s.syncPrepare({preview_id:p.preview_id,repo_id:1,head:remote.head}),/LIFE_SYNC_CONFLICT/);
});

test('advanced ledger recovery checks compatible remote plan in addition to original local CAS',()=>{
 const owner=fixture();owner.complete('one');
 const remote=owner.s.ledgerPreview({mode:'upload',remote:null,feedback:null}).document;
 const fresh=fixture(),plan=fresh.store.read().plan;
 assert.throws(()=>fresh.s.ledgerPreview({mode:'restore',remote,feedback:null,remotePlan:{...plan,title:'Different'}}),/LIFE_PLAN_CONFLICT/);
 const preview=fresh.s.ledgerPreview({mode:'restore',remote,feedback:null,remotePlan:plan});
 assert.equal(preview.balance,1);assert.equal(fresh.store.read().events.length,0);
 fresh.s.ledgerRestore({document:preview.document,expected:preview.expected});assert.equal(fresh.store.read().events.length,1);
});

test('new check-in and redemption share one immediate typed wake per recipient; duplicate receipt never requeues',async()=>{
 const f=fixture({multiple:true});await f.s.settings({companion_ids:[f.profile.id,'companion-second'],enabled:true});
 f.complete('earned');const due=f.armed.at;
 f.s.reward({type:'add',reward_id:'r',title:'Reward',cost:1});
 const redeem={type:'redeem',reward_id:'r',redemption_id:'earned'};
 assert.equal(f.s.reward(redeem).changed,true);assert.equal(f.s.reward(redeem).changed,false);
 assert.equal(f.armed.at,due);assert.equal(rewardBalance(f.store.read(),false),0);
 await f.s.dispatch();await f.s.dispatch();
 assert.equal(f.calls.length,2);
 for(const {id,intent} of f.calls){
  assert.deepEqual(intent.completions.map(e=>[e.kind,e.event_id]),[['check_in','earned'],['reward_redeemed','reward:earned']]);
  assert.equal(intent.completions[1].cost,1);assert.equal(intent.sourceIds.length,0);
  assert.equal(f.s.validBatch(id,intent.lifeBatchId),true);
  f.s.recordDelivery(id,intent.lifeBatchId,['m-'+id]);
 }
 await f.s.dispatch();assert.equal(f.calls.length,2);
});
test('refund cancels only pending reward fact, invalidates claimed mixed draft, and a new spend gets a new fact',async()=>{
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');f.s.reward({type:'add',reward_id:'r',title:'Reward',cost:1});
 const spend=id=>f.s.reward({type:'redeem',reward_id:'r',redemption_id:id});
 const refund=(id,refund_id)=>f.s.reward({type:'refund',redemption_id:id,refund_id});
 spend('x');refund('x','f1');spend('y');
 await f.s.dispatch();const {id,intent}=f.calls[0];
 assert.deepEqual(intent.completions.map(e=>e.event_id),['a','reward:y']);
 refund('y','f2');assert.equal(f.s.validBatch(id,intent.lifeBatchId),false);
 spend('z');await f.s.dispatch();
 assert.deepEqual(f.calls[1].intent.completions.map(e=>e.event_id),['reward:z']);
 assert.equal(rewardBalance(f.store.read(),false),0);
});
test('authorized manual sample actions dispatch together while disabled and restored history stay silent',async()=>{
 for(const sample of [true,false]){
  const f=fixture({sample});
  if(sample)await f.s.settings({companion_id:f.profile.id,enabled:true});
  f.complete('a');f.s.reward({type:'add',reward_id:'r',title:'Reward',cost:1});
  f.s.reward({type:'redeem',reward_id:'r',redemption_id:'x'});
  await f.s.dispatch();assert.equal(f.calls.length,sample?1:0);assert.equal(f.store.read().batches.length,sample?1:0);
  if(sample)assert.deepEqual(f.store.read().batches[0].event_ids,['a','reward:x']);
  if(!sample){
   const fresh=fixture();await fresh.s.settings({companion_id:fresh.profile.id,enabled:true});
   const remote=f.s.ledgerPreview({mode:'upload',remote:null,feedback:null}).document;
   const p=fresh.s.ledgerPreview({mode:'restore',remote,feedback:null});
   fresh.s.ledgerRestore({document:p.document,expected:p.expected});
   await fresh.s.dispatch();assert.equal(fresh.calls.length,0);
   assert.equal(fresh.s.reward({type:'redeem',reward_id:'r',redemption_id:'x'}).changed,false);
  }
 }
});
test('reward feedback follows existing busy, quiet and expiry gates',async()=>{
 for(const opts of [{quiet:true},{busy:true}]){
  const f=fixture(opts);f.complete('a');f.s.reward({type:'add',reward_id:'r',title:'Reward',cost:1});
  await f.s.settings({companion_id:f.profile.id,enabled:true});
  f.s.reward({type:'redeem',reward_id:'r',redemption_id:'x'});
  await f.s.dispatch();assert.equal(f.calls.length,0);
  f.advance(300001);await f.s.dispatch();assert.equal(f.calls.length,0);
  assert.equal(f.store.read().batches[0].status,'suppressed');
 }
});
test('a claimed reward survives restart as a fence and is not redispatched',async()=>{
 const f=fixture();f.complete('a');f.s.reward({type:'add',reward_id:'r',title:'Reward',cost:1});
 await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.s.reward({type:'redeem',reward_id:'r',redemption_id:'x'});
 await f.s.dispatch();assert.equal(f.calls.length,1);
 const restarted=new LifeService(f.rt,{store:f.store,now:()=>Date.parse('2030-01-02T10:00:00+08:00'),uuid:()=> 'new-batch'});
 restarted.arm();await restarted.dispatch();assert.equal(f.calls.length,1);
 assert.equal(f.store.read().batches[0].status,'claimed');
});

test('known empty output recovery can be reserved once; no reservation after delivery, cancellation or restart',async()=>{
 const f=fixture({multiple:true});const ids=[f.profile.id,'companion-second'];
 await f.s.settings({companion_ids:ids,enabled:true});f.complete('a');
 await f.s.dispatch();await f.s.dispatch();
 const a=f.calls[0],b=f.calls[1];
 assert.equal(f.s.reserveFeedbackFallback(a.id,a.intent.lifeBatchId),true);
 assert.equal(f.s.reserveFeedbackFallback(a.id,a.intent.lifeBatchId),false);
 const restarted=new LifeService(f.rt,{store:f.store,now:()=>Date.parse('2030-01-02T10:00:00+08:00'),uuid:()=> 'new-batch'});
 assert.equal(restarted.reserveFeedbackFallback(a.id,a.intent.lifeBatchId),false);
 f.s.recordDelivery(b.id,b.intent.lifeBatchId,['already-delivered']);
 assert.equal(f.s.reserveFeedbackFallback(b.id,b.intent.lifeBatchId),false);
 f.s.finishBatch(a.id,a.intent.lifeBatchId,'no_reply');
 assert.equal(f.s.reserveFeedbackFallback(a.id,a.intent.lifeBatchId),false);
 f.complete('b','b');await f.s.dispatch();const c=f.calls.at(-1);
 f.s.cancel(c.id);assert.equal(f.s.reserveFeedbackFallback(c.id,c.intent.lifeBatchId),false);
});

test('a second completion supersedes only a live unpublished claim, never a committed one',async()=>{
 const f=fixture(),interrupts=[];
 f.rt.interruptLifeFeedback=(...args)=>interrupts.push(args);
 await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');await f.s.dispatch();
 const {id,intent}=f.calls[0];
 f.advance(570);f.complete('b','b');
 assert.deepEqual(interrupts,[[id,intent.lifeBatchId]]);
 assert.equal(f.s.beginDelivery(id,intent.lifeBatchId),false);
 f.s.finishBatch(id,intent.lifeBatchId,'failed');
 await f.s.dispatch();
 const merged=f.calls[1].intent;
 assert.deepEqual(merged.completions.map(x=>x.event_id),['a','b']);
 assert.equal(f.s.beginDelivery(id,merged.lifeBatchId),true);
 f.complete('c','c');
 f.s.recordDelivery(id,merged.lifeBatchId,['sent']);
 await f.s.dispatch();
 assert.deepEqual(f.calls[2].intent.completions.map(x=>x.event_id),['c']);
 assert.equal(interrupts.length,1);
});
