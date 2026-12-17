import {test} from 'node:test';
import {LIFE_POLICY,createLifeState,advanceLife,checkpointLife,reanchorLife,lifeView,emojiFor,emotionBubbles,createPublicState,reducePublic,invalidatePublic,publicView,normalizeReceipt,timelinePage} from '../companions/persona-life/index.mjs';
function eq(a,b){if(JSON.stringify(a)!==JSON.stringify(b))throw Error('not equal: '+JSON.stringify(a)+' vs '+JSON.stringify(b));}
function ok(x){if(!x)throw Error('assertion failed');}
const H=3600000,D=24*H,T=Date.parse('2026-12-16T12:00:00Z');
const F={personaId:'fixture-a',memorySpaceId:'space-a',incarnation:'epoch-a',personaRevision:1,memoryRevision:0,configEpoch:1};
const G={...F,personaId:'fixture-b'};
const context=(now=T,fence=F)=>({fence,now});
const make=(extra={})=>createLifeState({fence:F,now:T,zone:'Asia/Shanghai',seed:'fixture-seed',...extra});
const check=x=>x==='source-a'||x==='source-b';
const trusted=(s,extra={})=>({fence:s.fence,enabled:true,authorized:true,settled:true,test:false,replayed:false,root:'root-'+(s.lastOrder+1),order:s.lastOrder+1,at:T+s.lastOrder*60000,expectedRevision:s.revision,allowedSourceIds:['source-a','source-b'],sourceUsable:check,operationSeen:()=>false,...extra});
const proposal=(type='signature',extra={})=>({type,action:'publish',visibility:'persona-home',body:'想安静读一会儿书。',sourceIds:['source-a'],...(type==='focus'?{kind:'schedule'}:{}),...extra});
const pv=(s,now=T,extra={})=>publicView(s,{fence:s.fence,now,enabled:true,sourceUsable:check,...extra});
const receipt=(extra={})=>({fence:F,root:'chat-root',receiptId:'bubble-1',kind:'chat',at:T,phase:'visible',status:'visible',committed:true,authorized:true,test:false,replayed:false,sourceIds:['source-a'],...extra});
test('lazy read, exact commit equivalence, immutable input and JSON restart',()=>{
 const s=make(),old=JSON.stringify(s),a=advanceLife(s,context(T+6*H)),b=advanceLife(s,context(T+6*H));
 eq(a,b);eq(JSON.stringify(s),old);ok(a.ok&&a.current&&a.events.length>0);
 const restored=JSON.parse(JSON.stringify(a.state));eq(advanceLife(restored,context(T+6*H)).state,restored);
 eq(lifeView(s,context(T+6*H)).virtualActivity,lifeView(restored,context(T+6*H)).virtualActivity);
 const step=advanceLife(s,context(T+2*H));const end=advanceLife(step.state,context(T+6*H));eq(end.current,a.current);eq(end.events,a.events);
});
test('no pre-anchor history, day crossing, bounded long gap',()=>{
 const s=make(),a=advanceLife(s,context(T+36*H));ok(a.ok);ok(a.events.every(e=>e.startAt>=T&&e.endAt<=T+36*H));ok(a.events.length<=LIFE_POLICY.maxActivities);
 const b=advanceLife(a.state,context(T+10*D));ok(b.ok);eq(b.historyGapBefore,T+10*D);eq(b.current.startAt,T+10*D);
 ok(b.events.every(e=>e.startAt<T+36*H));eq(advanceLife(b.state,context(T+10*D)).state,b.state);
});
test('DST spring and fall: strictly monotone UTC intervals and deterministic restart',()=>{
 for(const start of ['2026-03-08T05:00:00Z','2026-11-01T04:00:00Z']){
 const t=Date.parse(start),s=make({now:t,zone:'America/New_York'}),a=advanceLife(s,context(t+30*H));
 ok(a.ok&&a.events.length>0);let end=t;for(const e of [...a.events,a.current]){ok(e.startAt>=end&&e.endAt>e.startAt);end=e.endAt;}
 eq(advanceLife(JSON.parse(JSON.stringify(a.state)),context(t+30*H)).current,a.current);
 }
});
test('rollback/future fence, disabled, interruption, explicit reanchor',()=>{
 const s=advanceLife(make(),context()).state;
 eq(advanceLife(s,context(T-1)).reason,'clockUncertain');eq(advanceLife(s,context(T+31*D)).reason,'clockUncertain');eq(lifeView(s,context(T,G)).virtualActivity,null);
 const pause=checkpointLife(s,{...context(T+1),paused:true});ok(pause.ok);eq(pause.current,null);eq(pause.events.at(-1).status,'interrupted');
 const paused=advanceLife(pause.state,context(T+2*H));eq(paused.current,null);
 const resume=checkpointLife(paused.state,{...context(T+2*H),paused:false});ok(resume.current);eq(resume.current.startAt,T+2*H);
 const off=checkpointLife(resume.state,{...context(T+2*H+1),enabled:false});eq(advanceLife(off.state,context(T+3*H)).reason,'disabled');
 const on=checkpointLife(off.state,{...context(T+3*H),enabled:true});eq(on.current.startAt,T+3*H);eq(on.historyGapBefore,T+3*H);
 const newF={...F,incarnation:'epoch-new',memoryRevision:1};const reset=reanchorLife(on.state,{fence:newF,now:T-100});eq(reset.history,[]);eq(reset.current,null);eq(advanceLife(reset,context(T,newF)).ok,true);
});
test('preferences are bounded, frozen until checkpoint, and affect choices',()=>{
 const noon=Date.parse('2026-12-16T04:00:00Z');
 const only=k=>Object.fromEntries(['rest','sing','music','reading','shower','tidy'].map(x=>[x,x===k?4:0]));
 const a=advanceLife(make({now:noon,preferences:{weights:only('reading'),mood:-99}}),context(noon));
 const b=advanceLife(make({now:noon,fence:G,seed:'other',preferences:{weights:only('music'),mood:99}}),context(noon,G));
 eq(a.current.kind,'reading');eq(b.current.kind,'music');eq(a.state.preferences.mood,-1);eq(b.state.preferences.mood,1);
 const c=checkpointLife(a.state,{...context(noon+1),preferences:{weights:only('music'),mood:1}});eq(c.current.eventId,a.current.eventId);
 const d=advanceLife(c.state,context(c.current.endAt));eq(d.current.kind,'music');
});
test('unknown emoji, actual D keys and top-three mixed emotions',()=>{
 eq(emojiFor('activity','__proto__'),null);eq(emojiFor('activity','sleep'),'🌙');eq(emojiFor('focus','schedule'),'📝');
 eq(emotionBubbles([{key:'joy',strength:.7},{key:'sadness',strength:.8},{key:'joy',strength:.9},{key:'irritation',strength:.5},{key:'warmth',strength:.4},{key:'unknown',strength:1},{key:'anxiety',strength:Infinity}]).map(x=>x.key),['joy','sadness','irritation']);
});
test('optional public choice, separation, expiry, no hidden fields',()=>{
 const s=createPublicState(F);eq(pv(s).signature,null);
 eq(reducePublic(s,null,trusted(s)).applied,false);
 const a=reducePublic(s,proposal(),trusted(s));ok(a.applied);eq(s.signature,null);eq(pv(a.state).signature.body,proposal().body);
 const b=reducePublic(a.state,proposal('dynamic'),trusted(a.state));ok(b.applied);
 const c=reducePublic(b.state,proposal('focus',{ttlMs:60000}),trusted(b.state));ok(c.applied);
 const view=pv(c.state,T+120000);ok(view.signature&&view.dynamic&&view.publicFocus);ok(!JSON.stringify(view).includes('source-a'));
 eq(pv(c.state,T+180000).publicFocus,null);eq(pv(c.state,T+31*D).signature,null);
 eq(pv(c.state,T+120000,{fence:G}).dynamic,null);eq(pv(c.state,T+120000,{enabled:false}).dynamic,null);
});
test('malformed, unauthorized, unverified, stale and replay proposals soft reject',()=>{
 const s=createPublicState(F);
 for(const p of [proposal('signature',{body:'<think>secret'}),proposal('signature',{body:'x'.repeat(121)}),proposal('signature',{sourceIds:['other']}),proposal('signature',{sourceIds:['source-a','source-a']}),proposal('signature',{kind:'work'}),proposal('focus',{kind:'__proto__'}),proposal('signature',{visibility:'private'}),proposal('signature',{rawReasoning:'x'}),proposal('signature',{ttlMs:Infinity})])ok(!reducePublic(s,p,trusted(s)).applied);
 for(const o of [{authorized:false},{settled:false},{test:true},{replayed:true},{fence:G},{expectedRevision:99},{sourceUsable:()=>false},{operationSeen:()=>true},{operationSeen:()=>{throw Error();}}])ok(!reducePublic(s,proposal(),trusted(s,o)).applied);
});
test('withdrawal does not resurrect earlier signature, source invalidation and replay fence',()=>{
 let s=createPublicState(F);const a=reducePublic(s,proposal(),trusted(s));s=a.state;
 const b=reducePublic(s,proposal('signature',{body:'另一条短留言。',sourceIds:['source-b']}),trusted(s));s=b.state;
 const w=reducePublic(s,{type:'signature',action:'withdraw',visibility:'persona-home',targetId:s.signature.id},trusted(s));ok(w.applied);eq(w.withdrawnId,b.state.signature.id);eq(pv(w.state,T+120000).signature,null);
 eq(reducePublic(w.state,proposal(),trusted(w.state,{order:1,root:'root-1'})).applied,false);
 const d=reducePublic(w.state,proposal('dynamic'),trusted(w.state));ok(d.applied);
 const next={...F,memoryRevision:1,incarnation:'epoch-b'};
 const invalid=invalidatePublic(d.state,{fence:F,nextFence:next,affectedIds:['source-a'],sourceUsable:check});ok(invalid.applied);eq(pv(invalid.state,T+180000).dynamic,null);eq(pv(invalid.state,T+180000,{fence:F}).signature,null);
});
test('public retention bounded and durable operation dedup after eviction',()=>{
 let s=createPublicState(F);const ops=new Set();
 for(let i=0;i<80;i++){const p=reducePublic(s,proposal('dynamic'),trusted(s,{operationSeen:k=>ops.has(k)}));ok(p.applied);ops.add(p.operationId);s=p.state;}
 eq(s.dynamics.length,48);eq(s.history.length,64);
 const dup=reducePublic(s,proposal('dynamic'),trusted(s,{root:'root-1',operationSeen:k=>ops.has(k)}));eq(dup.reason,'duplicate');
});
test('only real settled receipts, multiple bubbles and stable pagination',()=>{
 const r=receipt(), c=normalizeReceipt(r,{...context(),sourceUsable:check});ok(c);
 for(const patch of [{test:true},{replayed:true},{authorized:false},{committed:false},{status:'queued'},{phase:'planned'},{fence:G},{at:T+1},{sourceIds:['unknown']}])eq(normalizeReceipt(receipt(patch),{...context(),sourceUsable:check}),null);
 const v=advanceLife(make(),context()).current;
 const p=reducePublic(createPublicState(F),proposal(),trusted(createPublicState(F)));
 const args={...context(),revision:1,virtual:[v],publicEvents:pv(p.state).events,receipts:[r,receipt({receiptId:'bubble-2'}),receipt({root:'learn-root',kind:'maintenance',phase:'completed',status:'completed'})],sourceUsable:check,limit:2};
 const curated=timelinePage({...args,filter:'all',limit:25});
 eq(curated.items.length,2);eq(curated.items.some(e=>['chat','maintenance'].includes(e.kind)),false);
 args.moods=[{eventId:'mood:1',occurredAt:T},{eventId:'mood:2',occurredAt:T}];
 const a=timelinePage(args),b=timelinePage({...args,cursor:a.nextCursor});eq(a.items.length,2);eq(b.items.length,2);eq(new Set([...a.items,...b.items].map(e=>e.eventId)).size,4);eq(b.hasMore,false);
 eq(timelinePage({...args,cursor:a.nextCursor,revision:2}).cursorInvalid,true);eq(timelinePage({...args,cursor:a.nextCursor,now:T+1}).cursorInvalid,true);
 eq(timelinePage({...args,filter:'actual',limit:25}).items.length,2);eq(timelinePage({...args,filter:'life'}).items.length,1);
 eq(timelinePage({...args,receipts:[...args.receipts].reverse()}).items,a.items);
});
