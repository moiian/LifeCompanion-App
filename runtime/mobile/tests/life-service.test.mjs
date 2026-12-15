import test from 'node:test';
import assert from 'node:assert/strict';
import {LifeService} from '../life/service.mjs';
import {initialState} from '../life/contract.mjs';
const plan={schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:true,title:'Synthetic',zone:'Asia/Shanghai',
 start_date:'2030-01-01',end_date:'2030-01-31',goals:[{id:'g',title:'G',description:''}],
 tasks:['a','b','c'].map(id=>({id:'demo_'+id,goal_id:'g',title:id,description:'',completion:'manual',repeat:'daily',points:1}))};
function fixture({ready=true,quiet=false,busy=false,wakeResult=true,multiple=false}={}){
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
 const s=new LifeService(rt,{store,now:()=>now,uuid:()=> 'batch-'+(++counter)});s.import(plan);
 return {s,rt,profile,store,calls,advance:ms=>{now+=ms;},get armed(){return armed;},
  complete:(key,task='a',type='complete')=>s.action({event_id:key,instance_id:'demo_'+task+'@2030-01-02',revision:1,type})};
}
test('three completions dispatch one bounded wake, record receipt, do not replay',async()=>{
 const f=fixture();await f.s.settings({companion_id:f.profile.id,enabled:true});
 f.complete('a');f.advance(8000);f.complete('b','b');f.advance(7000);f.complete('c','c');
 await f.s.dispatch();assert.equal(f.calls.length,0);
 f.advance(20000);await f.s.dispatch();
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
