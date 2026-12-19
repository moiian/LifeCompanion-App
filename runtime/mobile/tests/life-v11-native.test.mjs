import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';

const installed=createRequire(new URL('../../dsh/package.json',import.meta.url));
const hooks=registerHooks({resolve(name,context,next) {
  if(name.startsWith('@deepseek-ai/'))return {url:pathToFileURL(installed.resolve(name)).href,shortCircuit:true};
  return next(name,context);
}});
const {createNativeApi}=await import('../native-api.mjs');
hooks.deregister();

const token=randomUUID(),originalToken=process.env.DROY_WEB_TOKEN;
process.env.DROY_WEB_TOKEN=token;
after(()=>{if(originalToken===undefined)delete process.env.DROY_WEB_TOKEN;else process.env.DROY_WEB_TOKEN=originalToken;});

const DAY='2032-03-01',time=Date.parse(DAY+'T12:00:00Z');
const plan={schema_version:2,plan_id:'life',revision:1,requirements_revision:1,sample:false,title:'Local integration',
  zone:'UTC',start_date:DAY,end_date:DAY,goals:[{id:'test_goal',title:'Test goal',description:''}],
  tasks:[{id:'test_task',goal_id:'test_goal',title:'Test task',description:'',completion:'manual',repeat:'weekly_count',
    points:2,xp:200,target:6,enabled:true,icon:'calendar',category:'general'}]};
const wish={id:'wish_test_alpha',title:'Synthetic wish title',description:'Synthetic bounded request',tier:'weekly_small',icon:'🌿'};
const sealedFields=['wishId','wishTitle','wishIcon','wishDescription','revealMessage','binding','attempt','fulfillment'];
function sealed(view){for(const field of sealedFields)assert.equal(Object.hasOwn(view,field),false,field);}
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'life-native-integration-')),jobs=new Map(),calls=[],wakes=[];
  const profile={id:'room:test.1',nickname:'Test partner',name:'Test partner',avatar:null,model:{provider:'local',model:'synthetic'},
    settings:{proactiveEnabled:true,quietHours:{enabled:false}},personaRevision:1};
  const live={phase:'idle',revision:1,pending:[],workTasks:new Map()},states=new Map([[profile.id,live]]);
  const rt={directory:join(dir,'companions'),closed:false,started:true,lifeCheckInSupported:true,ctx:{logger:{warn(){}}},
    locale:()=> 'en',state:()=>live,states,hasBusyForegroundChat:()=>false,chatExecution:()=>({quiescent:true}),
    store:{profiles:async()=>[],circleDirectory:async()=>[profile],getState:async()=>({memoryRevision:0})},
    clock:async()=>({currentTime:new Date(time).toISOString(),timeZone:'UTC'}),
    maintenance:{recovery:(key,at,fn)=>jobs.set(key,{at,fn}),cancelRecovery:key=>jobs.delete(key)},
    profileForUse:async()=>profile,lifeContext:async()=>({now:time,zone:'UTC',profile,space:{},fence:{personaRevision:1}}),
    getAffectObservation:async()=>({valid:true,computedAt:new Date(time).toISOString(),freshness:'current',simulated:{
      mood:{key:'low_quiet',label:'Quiet',doNotExport:'fixture'},emotions:[],primaryBadge:{key:'sadness',label:'Sad'}}}),
    generate:async(...a)=>{calls.push(a);return JSON.stringify({choice:0,teaser:'calm',revealMessage:'Synthetic future greeting',fulfillment:'companion'});},
    wake:async(id,intent)=>{wakes.push({id,intent});return true;}};
  const api=createNativeApi({droyCompanions:rt}),server=createServer(api.handle);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await api.dispose();server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  async function call(route,data,headers={},method=data===undefined?'GET':'POST') {
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/droy/native/life'+route,{
      method,headers:{'Content-Type':'application/json',Cookie:'droy_session='+token,...headers},...(data===undefined?{}:{body:JSON.stringify(data)})});
    return {status:response.status,payload:response.headers.get('content-type').includes('application/json')?await response.json():await response.text()};
  }
  async function ok(route,body) {const r=await call(route,body);assert.equal(r.status,200,JSON.stringify(r));return r.payload.result;}
  async function step(){
    const key='life-achievement-claim'; rt.lifeCheckIn.giftAi.arm();
    for(let i=0;i<100&&!jobs.has(key);i++)await delay(5);
    const j=jobs.get(key);assert.ok(j);jobs.delete(key);await j.fn();
  }
  return {rt,call,ok,step,calls,wakes,profile,jobs};
}
test('actual native session boundary: cross-origin, absent token, query strings, methods and extra fields cannot reach achievement writes',async t=>{
  const f=await fixture(t);
  for(const path of ['/achievements','/wish-pool','/wish-pool/edit','/achievements/claim','/achievements/review','/achievements/retry','/achievements/history','/achievements/season']){
    const data=['/achievements','/wish-pool'].includes(path)?undefined:{slotId:'2032-W10-small'};
    for(const headers of [{Cookie:''},{origin:'https://example.invalid'}])
      assert.equal((await f.call(path,data,headers)).status,401);
  }
  assert.equal(f.rt.lifeCheckIn,undefined);
  assert.equal((await f.call('/wish-pool/edit',{type:'add',...wish})).payload.error.code,'LIFE_PLAN_REQUIRED');
  assert.equal((await f.call('/achievements?raw=1')).status,400);
  assert.equal((await f.call('/achievements/claim',{slotId:'2032-W10-small',wishId:'invented'})).status,400);
  assert.equal((await f.call('/achievements/retry',{slotId:'../../../x'})).status,400);
  assert.equal((await f.call('/achievements/season',{cycleKey:'2032-14'})).status,400);
  assert.equal((await f.call('/achievements/history',{limit:101})).status,400);
  assert.deepEqual(await f.ok('/wish-pool'),{items:[]});
  const {badgeCollection,...initial}=await f.ok('/achievements');
  assert.deepEqual(initial,{week:null,month:null,historyUnclaimed:0,affect:null});
  assert.equal(badgeCollection.length,10);assert.ok(badgeCollection.every(b=>!b.unlocked&&b.seasonsEarned===0));
  assert.deepEqual(await f.ok('/achievements/history',{}),{items:[],nextOffset:null,total:0});
});

test('first accepted completion arms the worker without opening achievements; duplicates, undo and foreground chat never start an inference',async t=>{
  const f=await fixture(t);
  // Seed in an isolated store without scheduling through the import/edit routes.
  await f.ok(''); const s=f.rt.lifeCheckIn;
  let now=time; s.now=()=>now;
  s.import({...plan,end_date:'2032-03-15'});
  const day=() => new Date(now).toISOString().slice(0,10);
  const check=(event_id,type='complete')=>({task_id:'test_task',revision:1,day:day(),type,event_id});
  const key='life-achievement-claim';
  const take=async()=>{
    for(let i=0;i<100&&!f.jobs.has(key);i++)await delay(5);
    const job=f.jobs.get(key);assert.ok(job,'gift job was armed without achievements UI');f.jobs.delete(key);return job;
  };
  f.rt.hasBusyForegroundChat=()=>true;
  assert.equal((await f.ok('/check-in',check('first'))).receipt.changed,true);
  assert.equal(f.calls.length,0);
  await (await take()).fn();
  assert.equal(f.calls.length,0);
  assert.equal((await f.ok('/check-in',check('first'))).receipt.changed,false);
  assert.equal((await f.ok('/check-in',check('second'))).receipt.changed,true);
  assert.equal((await f.ok('/check-in',check('undo','undo'))).receipt.changed,true);
  await delay(15); assert.equal(f.jobs.has(key),false);
  now+=7*86400000;
  assert.equal((await f.ok('/check-in',check('next_week'))).receipt.changed,true);
  await (await take()).fn();
  const committed=s.store.read();
  assert.equal(committed.achievements.cycles.filter(c=>c.kind==='week').length,2);
  assert.equal(committed.achievements.cycles.filter(c=>c.kind==='week'&&c.partners.some(Boolean)).length,2);
  assert.equal(f.calls.length,0); assert.equal(f.wakes.length,0);
});

test('native UI calls + scheduler + SQLite: secret before reveal, one zero-coin receipt/DM intent after double click, history and old client remain usable',async t=>{
  const f=await fixture(t);
  await f.ok('/achievements');f.rt.lifeCheckIn.now=()=>time;
  await f.ok('/import',plan);
  const empty=await f.ok('/achievements');
  assert.equal(empty.week.slots[0].status,'empty_pool');
  assert.equal(empty.week.partner.id,f.profile.id);
  assert.equal(empty.affect.primaryBadge.key,'sadness');
  assert.equal(empty.affect.mood.doNotExport,undefined);
  assert.equal((await f.ok('/wish-pool/edit',{type:'add',...wish})).id,wish.id);
  for(const type of ['disable','restore'])assert.equal((await f.ok('/wish-pool/edit',{type,id:wish.id})).disabled,type==='disable');
  assert.equal((await f.call('/wish-pool/edit',{type:'edit',id:wish.id,cost:3})).status,400);
  const management=await f.ok('/wish-pool');
  assert.deepEqual(Object.keys(management.items[0]).sort(),['created_at','description','disabled','icon','id','tier','title','updated_at'].sort());
  for(let n=0;n<7;n++)await f.step();
  assert.equal(f.calls.length,7);
  let v=await f.ok('/achievements');
  for(const gift of [...v.week.slots,...v.month.slots]){sealed(gift);assert.ok(gift.teaserQuote);}
  assert.doesNotMatch(JSON.stringify(v),/Synthetic wish title|Synthetic bounded request|Synthetic future greeting/);
  const key={slotId:v.week.slots[0].slotId};
  assert.equal((await f.call('/achievements/claim',key)).status,409);sealed(await f.ok('/achievements/review',key));
  const count=v.week.slots[0].threshold;
  for(let i=1;i<=count;i++)await f.ok('/check-in',{task_id:'test_task',event_id:'http_test_'+i,day:DAY,revision:1,type:'complete'});
  v=await f.ok('/achievements');assert.equal(v.week.slots[0].status,'ready');sealed(v.week.slots[0]);
  assert.deepEqual((await f.ok('/history',{kind:'achievement'})).entries,[]);
  const pair=await Promise.all([f.ok('/achievements/claim',key),f.ok('/achievements/claim',key)]);
  assert.deepEqual(pair.map(p=>p.newClaim).sort(),[false,true]);
  for(const {gift} of pair){assert.equal(gift.wishTitle,wish.title);assert.equal(gift.wishDescription,wish.description);assert.equal(gift.revealMessage,'Synthetic future greeting');}
  assert.equal((await f.ok('/achievements/review',key)).status,'claimed');
  const h=await f.ok('/history',{kind:'achievement',limit:1});assert.equal(h.entries.length,1);assert.equal(h.entries[0].id,'gift:'+key.slotId);assert.equal(h.entries[0].points,0);assert.equal(h.entries[0].xp,0);
  await f.rt.lifeCheckIn.dispatch();await f.rt.lifeCheckIn.dispatch();
  assert.equal(f.wakes.length,1);assert.equal(f.wakes[0].id,f.profile.id);
  assert.equal(f.wakes[0].intent.completions[0].description,wish.description);
  assert.equal((await f.ok('/history',{kind:'checkin'})).total,count);
  f.rt.lifeCheckIn.now=()=>Date.parse('2032-04-01T12:00:00Z');
  const history=await f.ok('/achievements/history',{limit:10});
  assert.ok(history.items.some(i=>i.cycleKey===v.week.cycleKey));assert.ok(history.items.some(i=>i.cycleKey===v.month.cycleKey));
  const old=await f.ok('/achievements/season',{cycleKey:v.month.cycleKey});assert.equal(old.closed,true);
  const later=await f.ok('/achievements');assert.equal(later.month,null);
  assert.equal(later.badgeCollection.length,10);
  for(const b of old.badges.filter(b=>b.unlocked)) {const item=later.badgeCollection[b.level-1];assert.equal(item.unlocked,true);assert.equal(item.seasonsEarned,1);assert.equal(item.firstUnlockedAt,b.unlockedAt);}
  const owed=old.slots.find(g=>g.status==='ready');assert.ok(owed);sealed(owed);
  assert.equal((await f.ok('/achievements/claim',{slotId:owed.slotId})).newClaim,true);
});
