import {giftFeedbackFact} from './gift-feedback.mjs';
// Deterministic local check-in contract. No model, network or tool execution.
export const MAX_DOCUMENT_BYTES=256*1024;
export const MAX_EVENTS=20000;
export const EXPIRY_MS=300000;
export const MAX_TASK_XP=100000;
export function lifeError(code='LIFE_INVALID_DOCUMENT') { return Object.assign(new Error(code),{code}); }
const fail=code=>{throw lifeError(code);};
const invalid=()=>fail();
function boundedDocument(doc){if(new TextEncoder().encode(JSON.stringify(doc)).length>=MAX_DOCUMENT_BYTES)fail('LIFE_FEEDBACK_TOO_LARGE');return doc;}
export function shape(o,required,optional=[]) {
  if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>![...required,...optional].includes(k))
    ||required.some(k=>!Object.hasOwn(o,k)))invalid();
}
export function list(x,max){if(!Array.isArray(x)||x.length>max)invalid();return x;}
export function str(x,max,empty=false) {
  if(typeof x!=='string'||x.length>max||(!empty&&!x.trim())||/[\x00-\x08\x0b-\x1f\x7f]/.test(x))invalid();
  return x.trim();
}
export function id(x){if(typeof x!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(x))invalid();return x;}
export function int(x,min,max){if(!Number.isSafeInteger(x)||x<min||x>max)invalid();return x;}
export function bool(x){if(typeof x!=='boolean')invalid();return x;}
export function date(x) {
  if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x+'T00:00:00Z'))
    ||new Date(x+'T00:00:00Z').toISOString().slice(0,10)!==x)invalid();return x;
}
export function timestamp(x){if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(x)||!Number.isFinite(Date.parse(x)))invalid();return new Date(x).toISOString();}
function time(x){if(typeof x!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x))invalid();return x;}
export function zone(x){if(typeof x!=='string'||x.length>80||!/^[A-Za-z0-9_+/-]+$/.test(x))invalid();try{new Intl.DateTimeFormat('en',{timeZone:x});}catch{invalid();}return x;}
const unique=rows=>{if(new Set(rows.map(r=>r.id)).size!==rows.length)invalid();return rows;};
export const rev=x=>int(x,1,Number.MAX_SAFE_INTEGER);
export function normalizePlan(o) {
  shape(o,['schema_version','plan_id','revision','requirements_revision','sample','title','zone','start_date','end_date','goals','tasks']);
  if(![1,2].includes(o.schema_version)||o.plan_id!=='life')invalid();
  const start_date=date(o.start_date),end_date=date(o.end_date);
  if(end_date<start_date||Date.parse(end_date)-Date.parse(start_date)>365*86400000)invalid();
  const sample=bool(o.sample);
  const goals=unique(list(o.goals,32).map(g=>{
    shape(g,['id','title','description']);
    return {id:id(g.id),title:str(g.title,120),description:str(g.description,1200,true)};
  }));
  const tasks=unique(list(o.tasks,64).map(t=>{
    shape(t,['id','goal_id','title','description','completion','repeat','points',...(o.schema_version===2?['icon','category','target','enabled']:[])],['weekdays','date','time_window',...(o.schema_version===2?['xp']:[])]);
    const task={id:id(t.id),goal_id:id(t.goal_id),title:str(t.title,120),description:str(t.description,1200,true),
      completion:str(t.completion,500),repeat:t.repeat,points:int(t.points,0,1000)};
    if(!goals.some(g=>g.id===task.goal_id)||(!sample&&task.id.startsWith('demo_')))invalid();
    if(!['daily','weekly','once',...(o.schema_version===2?['weekly_count']:[])].includes(task.repeat))invalid();
    if(task.repeat==='weekly'){
      task.weekdays=[...new Set(list(t.weekdays,7).map(d=>int(d,1,7)))].sort((a,b)=>a-b);
      if(!task.weekdays.length||Object.hasOwn(t,'date'))invalid();
    }else if(task.repeat==='once'){
      task.date=date(t.date);if(task.date<start_date||task.date>end_date||Object.hasOwn(t,'weekdays'))invalid();
    }else if(Object.hasOwn(t,'date')||Object.hasOwn(t,'weekdays'))invalid();
    if(Object.hasOwn(t,'time_window')){
      shape(t.time_window,['start','end']);const start=time(t.time_window.start),end=time(t.time_window.end);
      if(start>=end)invalid();task.time_window={start,end};
    }
    if(o.schema_version===2)Object.assign(task,{icon:id(t.icon),category:id(t.category),target:int(t.target,1,99),enabled:bool(t.enabled)});
    if(Object.hasOwn(t,'xp'))task.xp=int(t.xp,1,MAX_TASK_XP);
    return task;
  }));
  return boundedDocument({schema_version:o.schema_version,plan_id:'life',revision:rev(o.revision),requirements_revision:rev(o.requirements_revision),
    sample,title:str(o.title,160),zone:zone(o.zone),start_date,end_date,goals,tasks});
}
export function normalizeRequirements(o) {
  shape(o,['schema_version','revision','sample','updated_at','goals','constraints']);
  if(o.schema_version!==1)invalid();
  return boundedDocument({schema_version:1,revision:rev(o.revision),sample:bool(o.sample),updated_at:timestamp(o.updated_at),
    goals:unique(list(o.goals,32).map(g=>{shape(g,['id','title','details']);return {id:id(g.id),title:str(g.title,120),details:str(g.details,1200,true)};})),
    constraints:list(o.constraints,32).map(x=>str(x,500))});
}
export function dayAt(epoch,zoneName) {
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zoneName,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(epoch)).map(x=>[x.type,x.value]));
  return p.year+'-'+p.month+'-'+p.day;
}
// Calendar arithmetic on local date keys is independent of DST and UTC offsets.
export const dateShift=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export const weekStartAt=day=>dateShift(day,-((new Date(day+'T00:00:00Z').getUTCDay()+6)%7));
export const weekDaysRemaining=day=>7-((new Date(day+'T00:00:00Z').getUTCDay()+6)%7);
export const effectiveTaskXp=task=>task.xp??task.points*10;
export const checkinXp=event=>event.xp??event.points*10;
const sameOccurrence=(row,task,day)=>task?.repeat==='weekly_count'?weekStartAt(row.day)===weekStartAt(day):row.day===day;
export function tasksOn(plan,day) {
  if(!plan||day<plan.start_date||day>plan.end_date)return [];
  const weekday=(new Date(day+'T00:00:00Z').getUTCDay()+6)%7+1;
  return plan.tasks.filter(t=>t.enabled!==false&&(t.repeat==='daily'||t.repeat==='weekly_count'||t.repeat==='once'&&t.date===day||t.repeat==='weekly'&&t.weekdays.includes(weekday)));
}
export function initialState(){return {version:3,plan:null,events:[],settings:{companion_ids:[],enabled:false},batches:[],requirements:null,rewards:[],redemptions:[],refunds:[],task_registry:[],sync:{baselines:[],pending:null,last:null},preferences:{layout:'grid',sound:true,haptic:true,animation:true}};}
export function taskRegistry(state){
  const known=new Map((state.task_registry??[]).map(r=>[r.id,r.sample]));
  for(const e of state.events)if(!known.has(e.task_id))known.set(e.task_id,e.sample);
  for(const t of state.plan?.tasks??[])if(!known.has(t.id))known.set(t.id,state.plan.sample);
  return known;
}
export function applyPlan(state,input) {
  const next=normalizePlan(input),old=state.plan;
  if(old) {
    if(next.revision<old.revision||next.requirements_revision<old.requirements_revision)fail('LIFE_STALE_PLAN');
    if(next.revision===old.revision) {
      if(JSON.stringify(next)!==JSON.stringify(old))fail('LIFE_PLAN_CONFLICT');
      return false;
    }
    if(next.zone!==old.zone)fail('LIFE_ZONE_CONFLICT');
    if(old.schema_version===2&&next.schema_version===1&&old.sample===next.sample)fail('LIFE_PLAN_SCHEMA_DOWNGRADE');
    if(old.sample!==next.sample&&next.tasks.some(t=>old.tasks.some(o=>o.id===t.id)))fail('LIFE_SAMPLE_ID_CONFLICT');
  }
  const registry=taskRegistry(state);
  if(next.tasks.some(t=>registry.has(t.id)&&registry.get(t.id)!==next.sample))fail('LIFE_SAMPLE_ID_CONFLICT');
  for(const t of next.tasks)registry.set(t.id,next.sample);
  if(registry.size>4096)fail('LIFE_HISTORY_FULL');
  state.task_registry=[...registry].map(([id,sample])=>({id,sample}));
  if(old)for(const b of state.batches)if(['pending','claimed','sent'].includes(b.status)&&(
    old.sample!==next.sample||b.event_ids.some(key=>{
      const event=state.events.find(e=>e.event_id===key);
      return event&&!next.tasks.some(t=>t.id===event.task_id&&t.enabled!==false);
    })))b.status='suppressed';
  state.plan=next;return true;
}
export function activeCompletions(events) {
  const active=new Map();
  for(const e of events){if(e.type==='complete')active.set(e.instance_id,e);else active.delete(e.instance_id);}
  return active;
}
// Accept old local single-recipient settings on read, but write canonical arrays.
export function normalizeSettings(input) {
  if(input&&Object.hasOwn(input,'companion_id')){
    shape(input,['companion_id','enabled']);
    input={companion_ids:input.companion_id===null?[]:[input.companion_id],enabled:input.enabled};
  }
  shape(input,['companion_ids','enabled']);
  const companion_ids=[...new Set(list(input.companion_ids,128).map(value=>{
    if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value))invalid();
    return value;
  }))];
  return {companion_ids,enabled:bool(input.enabled)&&companion_ids.length>0};
}
export function setSettings(state,input) {
  const next=normalizeSettings(input);
  for(const b of state.batches)if(['pending','claimed','sent'].includes(b.status)
    &&!b.gift_delivery&&(!next.enabled||!next.companion_ids.includes(b.companion_id)))b.status='suppressed';
  state.settings=next;
}
function batchAdd(state,key,sample,epoch,batchId) {
  const settings=normalizeSettings(state.settings);
  if(typeof sample!=='boolean'||state.plan?.sample!==sample||!settings.enabled)return;
  for(const [index,target] of settings.companion_ids.entries()){
    let b=state.batches.find(x=>!x.gift_delivery&&x.status==='pending'&&x.companion_id===target&&x.expires>epoch&&x.event_ids.length<64);
    if(!b){b={id:batchId+':'+index,companion_id:target,status:'pending',first:epoch,due:epoch,expires:epoch+EXPIRY_MS,event_ids:[]};state.batches.push(b);}
    b.event_ids.push(key);
    // Pending facts can join an already eligible batch; never delay its due time.
    b.due=Math.min(b.due,epoch);
    b.expires=Math.max(b.expires,epoch+EXPIRY_MS);
  }
  pruneBatches(state,epoch);
}
function pruneBatches(state,epoch){
  state.batches=state.batches.filter(b=>['pending','claimed'].includes(b.status)||epoch-b.expires<86400000);
}
function cancelFact(state,key){
  for(const b of state.batches)if(b.event_ids.includes(key)){
    if(b.status==='pending'){b.event_ids=b.event_ids.filter(x=>x!==key);if(!b.event_ids.length)b.status='suppressed';}
    else if(['claimed','sent'].includes(b.status))b.status='suppressed';
  }
}
// A colon is forbidden in actual ledger IDs. Reward references cannot collide.
const rewardKey=id=>'reward:'+id;
// Only include bounded, untrusted wish text. Count code points, not UTF-16 units.
export function feedbackDescription(value) {
  if(typeof value!=='string')return {};
  const description=Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu,' ').trim()).slice(0,300).join('').trim();
  return description?{description}:{};
}
function redeemedSnapshot(reward,version) {
  return !reward?null:rewardVersion(reward)===version?rewardSnapshot(reward):reward.history?.[version-1];
}
export function batchFacts(state,b,epoch) {
  const settings=normalizeSettings(state.settings);
  if(!b||!['pending','claimed','sent'].includes(b.status)||epoch>=b.expires
    ||!b.gift_delivery&&(!settings.enabled||!settings.companion_ids.includes(b.companion_id)))return [];
  const sample=state.plan?.sample;
  if(typeof sample!=='boolean')return [];
  if(b.gift_delivery)return b.event_ids.flatMap(key=>{
    const fact=giftFeedbackFact(state,key,b,feedbackDescription);
    return fact?.sample===sample?[fact]:[];
  });
  const active=activeCompletions(state.events),events=new Map([...active.values()].filter(e=>e.sample===sample).map(e=>[e.event_id,e]));
  const refunded=new Set((state.refunds??[]).map(r=>r.redemption_id));
  const rewards=new Map((state.redemptions??[]).filter(r=>r.sample===sample&&!refunded.has(r.id)).map(r=>[rewardKey(r.id),r]));
  const catalog=new Map((state.rewards??[]).filter(r=>r.sample===sample).map(r=>[r.id,r]));
  return b.event_ids.flatMap(key=>{
    const e=events.get(key),r=rewards.get(key);
    if(e&&epoch<Date.parse(e.at)+EXPIRY_MS)return [{kind:'check_in',event_id:key,title:e.title,completed_at:e.at,sample}];
    if(r&&epoch<Date.parse(r.at)+EXPIRY_MS){
      // Versionless receipts predate descriptions; never attach a later catalog edit.
      const snap=r.reward_version===undefined?null:redeemedSnapshot(catalog.get(r.reward_id),r.reward_version);
      const description=snap&&snap.title===r.title&&snap.cost===r.cost?feedbackDescription(snap.description):{};
      return [{kind:'reward_redeemed',event_id:key,title:r.title,...description,redeemed_at:r.at,cost:r.cost,sample}];
    }
    return [];
  });
}
export function applyAction(state,input,epoch,batchId) {
  shape(input,['event_id','instance_id','revision','type']);
  const event_id=id(input.event_id),revision=rev(input.revision),type=input.type;
  if(!['complete','undo'].includes(type)||typeof input.instance_id!=='string'||input.instance_id.length>96)invalid();
  const prior=state.events.find(e=>e.event_id===event_id);
  if(prior){
    if(prior.instance_id!==input.instance_id||prior.revision!==revision||prior.type!==type)fail('LIFE_EVENT_CONFLICT');
    return {changed:false,event:prior};
  }
  const plan=state.plan;if(!plan||revision!==plan.revision)fail('LIFE_STALE_PLAN');
  const day=dayAt(epoch,plan.zone),instance_id=input.instance_id,parts=instance_id.split('@');
  if(parts.length!==2)fail('LIFE_STALE_DAY');
  const task_id=id(parts[0]),task=tasksOn(plan,day).find(t=>t.id===task_id);
  const occurrenceDay=parts[1].split('#')[0];
  const weeklyUndo=type==='undo'&&plan.tasks.find(t=>t.id===task_id)?.repeat==='weekly_count';
  if(occurrenceDay!==day&&(!weeklyUndo||date(occurrenceDay)>day||weekStartAt(occurrenceDay)!==weekStartAt(day)))fail('LIFE_STALE_DAY');
  if(!validInstance(instance_id,task_id,occurrenceDay,plan.schema_version===2||type==='undo'))invalid();
  const active=activeCompletions(state.events).get(instance_id);
  if(type==='complete'&&!task)fail('LIFE_TASK_NOT_FOUND');
  if(type==='complete'&&!active){
    if([...activeCompletions(state.events).values()].filter(e=>e.sample===plan.sample&&e.task_id===task_id&&sameOccurrence(e,task,day)).length>=(task.target??1))fail('LIFE_TASK_FULL');
    if(plan.schema_version===2&&instance_id!==nextInstance(state,task_id,day))fail('LIFE_EVENT_CONFLICT');
  }
  if(active&&active.sample!==plan.sample)fail('LIFE_SAMPLE_ID_CONFLICT');
  if(type==='undo'&&!active||type==='complete'&&active)return {changed:false,event:null};
  if(state.events.length>=MAX_EVENTS)fail('LIFE_HISTORY_FULL');
  const base=type==='complete'?{title:task.title,points:task.points,sample:plan.sample,xp:effectiveTaskXp(task)}:{title:active.title,points:-active.points,sample:active.sample,xp:-checkinXp(active)||0};
  const event={event_id,instance_id,task_id,day:occurrenceDay,type,revision,at:new Date(epoch).toISOString(),...base,
    ...(type==='complete'&&plan.schema_version===2?{icon:task.icon}:type==='undo'&&active.icon?{icon:active.icon}:{}),
    ...(type==='undo'&&(plan.schema_version===2||instance_id.includes('#')||weeklyUndo)?{undo_of:active.event_id}:{})};
  state.events.push(event);
  if(type==='complete')batchAdd(state,event.event_id,event.sample,epoch,batchId);
  else cancelFact(state,active.event_id);
  pruneBatches(state,epoch);
  return {changed:true,event};
}

export function validInstance(value,task,day,v2){
  const base=task+'@'+day;
  if(value===base)return true;
  if(!v2||typeof value!=='string'||!value.startsWith(base+'#'))return false;
  const slot=value.slice(base.length+1);
  return /^[1-9][0-9]{0,4}$/.test(slot)&&Number(slot)>=2&&Number(slot)<=MAX_EVENTS+1;
}
export function nextInstance(state,task,day){
  const base=task+'@'+day;
  let max=0;
  for(const e of state.events)if(e.task_id===task&&e.day===day){
    const n=e.instance_id===base?1:Number(e.instance_id.split('#')[1]);
    if(Number.isSafeInteger(n))max=Math.max(max,n);
  }
  return max?base+'#'+(max+1):base;
}
const pZone=state=>state.plan?.zone??'UTC';
// Product endpoint: caller gives task/date, not a fabricated occurrence.
// The generated occurrence is fixed by its durable event receipt.
export function applyCheckIn(state,input,epoch,batchId){
  shape(input,['event_id','task_id','day','revision','type'],['target_event_id']);
  const key=id(input.event_id),task=id(input.task_id),day=date(input.day),revision=rev(input.revision);
  if(!['complete','undo'].includes(input.type)||input.type==='complete'&&Object.hasOwn(input,'target_event_id'))invalid();
  if(Object.hasOwn(input,'target_event_id'))id(input.target_event_id);
  const prior=state.events.find(e=>e.event_id===key);
  if(prior){
    if(prior.task_id!==task||(prior.type==='undo'?dayAt(Date.parse(prior.at),pZone(state)):prior.day)!==day||prior.revision!==revision||prior.type!==input.type||
      input.target_event_id&&prior.undo_of!==input.target_event_id&&!(
        !prior.undo_of&&state.events.slice(0,state.events.indexOf(prior)).findLast(e=>e.instance_id===prior.instance_id)?.event_id===input.target_event_id))fail('LIFE_EVENT_CONFLICT');
    return {changed:false,event:prior};
  }
  const p=state.plan;if(!p||p.revision!==revision)fail('LIFE_STALE_PLAN');
  if(dayAt(epoch,p.zone)!==day)fail('LIFE_STALE_DAY');
  let instance;
  if(input.type==='undo'){
    const metadata=p.tasks.find(x=>x.id===task);
    const active=[...activeCompletions(state.events).values()].filter(e=>e.sample===p.sample&&e.task_id===task&&e.day<=day&&sameOccurrence(e,metadata,day));
    const chosen=input.target_event_id?active.find(e=>e.event_id===id(input.target_event_id)):active.at(-1);
    if(!chosen)return {changed:false,event:null};
    instance=chosen.instance_id;
  }else{
    const t=tasksOn(p,day).find(t=>t.id===task);if(!t)fail('LIFE_TASK_NOT_FOUND');
    if([...activeCompletions(state.events).values()].filter(e=>e.sample===p.sample&&e.task_id===task&&sameOccurrence(e,t,day)).length>=(t.target??1))return {changed:false,event:null};
    instance=p.schema_version===2?nextInstance(state,task,day):task+'@'+day;
  }
  return applyAction(state,{event_id:key,instance_id:instance,revision,type:input.type},epoch,batchId);
}
// Rewards are local, user-defined and purely virtual receipts. No payment,
// purchase, network or model action follows from redemption.
export function rewardBalance(state,sample) {
  const earned=state.events.filter(e=>e.sample===sample).reduce((n,e)=>n+e.points,0);
  return earned-(state.redemptions??[]).filter(r=>r.sample===sample).reduce((n,r)=>n+r.cost,0)+(state.refunds??[]).filter(r=>r.sample===sample).reduce((n,r)=>n+r.cost,0);
}
const rewardSnapshot=r=>({title:r.title,cost:r.cost,enabled:r.enabled,icon:r.icon??'reward',description:r.description??''});
const rewardVersion=r=>r.version??1;
function editRewardEntry(r,patch){
  const prior=rewardSnapshot(r),next={...prior,...patch};
  if(JSON.stringify(prior)===JSON.stringify(next))return false;
  const history=[...(r.history??[]),prior];if(history.length>=256)fail('LIFE_REWARD_LIMIT');
  Object.assign(r,next,{version:rewardVersion(r)+1,history});
  return true;
}
export function applyReward(state,input,epoch,batchId) {
  if(!state.plan)fail('LIFE_TASK_NOT_FOUND');
  const sample=state.plan.sample;
  state.rewards??=[];state.redemptions??=[];state.refunds??=[];
  if(input?.type==='add'){
    shape(input,['type','reward_id','title','cost'],['icon','description']);
    const reward_id=id(input.reward_id),title=str(input.title,120),cost=int(input.cost,1,100000);
    const prior=state.rewards.find(r=>r.id===reward_id);
    if(prior){if(prior.title!==title||prior.cost!==cost||prior.sample!==sample||input.icon!==undefined&&prior.icon!==input.icon||input.description!==undefined&&prior.description!==input.description)fail('LIFE_REWARD_CONFLICT');return {changed:false};}
    if(state.rewards.length>=128)fail('LIFE_REWARD_LIMIT');
    const extra=input.icon!==undefined||input.description!==undefined?{icon:id(input.icon??'reward'),description:str(input.description??'',1200,true),version:1,history:[]}:{};
    state.rewards.push({id:reward_id,title,cost,sample,enabled:true,...extra});return {changed:true};
  }else if(['disable','restore','edit'].includes(input?.type)){
    const editing=input.type==='edit';
    shape(input,editing?['type','reward_id','expectedVersion','title','cost','icon','description']:['type','reward_id'],editing?[]:['expectedVersion']);
    const reward=state.rewards.find(r=>r.id===id(input.reward_id)&&r.sample===sample);
    if(!reward)fail('LIFE_REWARD_NOT_FOUND');
    if(input.expectedVersion!==undefined&&rev(input.expectedVersion)!==rewardVersion(reward))fail('LIFE_REWARD_CONFLICT');
    const patch=editing?{title:str(input.title,120),cost:int(input.cost,1,100000),icon:id(input.icon),description:str(input.description,1200,true)}:{enabled:input.type==='restore'};
    // Keep old v1 disable compatible; once edited every change is versioned.
    if(input.type==='disable'&&!reward.version&&input.expectedVersion===undefined){
      const changed=reward.enabled;reward.enabled=false;return {changed};
    }
    return {changed:editRewardEntry(reward,patch)};
  }else if(input?.type==='redeem'){
    shape(input,['type','reward_id','redemption_id'],['expectedVersion','expectedCost']);
    const reward_id=id(input.reward_id),redemption_id=id(input.redemption_id);
    const prior=state.redemptions.find(r=>r.id===redemption_id);
    if(prior){if(prior.reward_id!==reward_id||prior.sample!==sample||input.expectedVersion!==undefined&&rev(input.expectedVersion)!==(prior.reward_version??1)||input.expectedCost!==undefined&&int(input.expectedCost,1,100000)!==prior.cost)fail('LIFE_REWARD_CONFLICT');return {changed:false,receipt:prior};}
    const reward=state.rewards.find(r=>r.id===reward_id&&r.sample===sample&&r.enabled);
    if(!reward)fail('LIFE_REWARD_NOT_FOUND');
    if(input.expectedVersion!==undefined&&rev(input.expectedVersion)!==rewardVersion(reward)||input.expectedCost!==undefined&&int(input.expectedCost,1,100000)!==reward.cost)fail('LIFE_REWARD_CONFLICT');
    if(rewardBalance(state,sample)<reward.cost)fail('LIFE_REWARD_BALANCE');
    if(state.redemptions.length>=MAX_EVENTS)fail('LIFE_HISTORY_FULL');
    const receipt={id:redemption_id,reward_id,title:reward.title,cost:reward.cost,sample,at:new Date(epoch).toISOString(),
      ...(reward.version?{reward_version:reward.version,icon:reward.icon}:{})};
    state.redemptions.push(receipt);
    // Only new local transactions enqueue feedback, in the same durable mutation.
    if(batchId)batchAdd(state,rewardKey(receipt.id),receipt.sample,epoch,batchId);
    pruneBatches(state,epoch);
    return {changed:true,receipt};
  }else if(input?.type==='refund'){
    shape(input,['type','redemption_id','refund_id']);
    const redemption_id=id(input.redemption_id),refund_id=id(input.refund_id);
    const existing=state.refunds.find(r=>r.id===refund_id);
    if(existing){if(existing.redemption_id!==redemption_id||existing.sample!==sample)fail('LIFE_REWARD_CONFLICT');return {changed:false,receipt:existing};}
    const receipt=state.redemptions.find(r=>r.id===redemption_id&&r.sample===sample);
    if(!receipt)fail('LIFE_REWARD_NOT_FOUND');
    if(state.refunds.some(r=>r.redemption_id===redemption_id))fail('LIFE_ALREADY_REFUNDED');
    if(state.refunds.length>=MAX_EVENTS)fail('LIFE_HISTORY_FULL');
    const refund={id:refund_id,redemption_id,reward_id:receipt.reward_id,title:receipt.title,cost:receipt.cost,sample,at:new Date(epoch).toISOString(),
      ...(receipt.icon?{icon:receipt.icon}:{})};
    state.refunds.push(refund);cancelFact(state,rewardKey(redemption_id));pruneBatches(state,epoch);
    return {changed:true,receipt:refund};
  }else invalid();
}

// Local drafts keep the existing DOT v1 document shape; revision is a local CAS.
export function saveRequirements(state,input,epoch) {
  const next=normalizeRequirements(input),old=state.requirements;
  if(old&&next.revision!==old.revision||!old&&next.revision!==1)fail('LIFE_REQUIREMENTS_CONFLICT');
  // Only the manual full-document editor may explicitly change sample domain.
  if(old&&old.sample===next.sample&&JSON.stringify([old.goals,old.constraints])===JSON.stringify([next.goals,next.constraints]))return old;
  next.revision=old?rev(old.revision+1):1;
  next.updated_at=new Date(epoch).toISOString();
  state.requirements=next;return next;
}
export function patchRequirements(state,input,epoch) {
  shape(input,['sample','expectedRevision','goals','cancelGoalIds','constraints','removeConstraints']);
  const old=state.requirements;
  if(int(input.expectedRevision,0,Number.MAX_SAFE_INTEGER)!==(old?.revision??0)||old&&old.sample!==input.sample)fail('LIFE_REQUIREMENTS_CONFLICT');
  const patch=normalizeRequirements({schema_version:1,revision:old?.revision??1,sample:input.sample,updated_at:new Date(epoch).toISOString(),goals:input.goals,constraints:input.constraints});
  const goals=new Map((old?.goals??[]).map(g=>[g.id,g]));
  const cancelled=new Set(list(input.cancelGoalIds,32).map(id));
  for(const key of cancelled){if(!goals.has(key)||patch.goals.some(g=>g.id===key))fail('LIFE_REQUIREMENTS_CONFLICT');goals.delete(key);}
  for(const goal of patch.goals)goals.set(goal.id,goal);
  const remove=new Set(list(input.removeConstraints,32).map(x=>str(x,500)));
  if([...remove].some(x=>!(old?.constraints??[]).includes(x)||patch.constraints.includes(x)))fail('LIFE_REQUIREMENTS_CONFLICT');
  const constraints=[...new Set([...(old?.constraints??[]).filter(x=>!remove.has(x)),...patch.constraints])];
  return saveRequirements(state,{...patch,goals:[...goals.values()],constraints},epoch);
}
export function lifeQuery(state,input,epoch) {
  shape(input,['section'],['limit','offset']);
  const limit=int(input.limit??5,1,10),offset=int(input.offset??0,0,MAX_EVENTS),p=state.plan,sample=p?.sample===true;
  const page=rows=>rows.slice(offset,offset+limit);
  if(input.section==='requirements'){
    const d=state.requirements;
    return {revision:d?.revision??0,draft:d?{sample:d.sample,goals:page(d.goals),constraints:page(d.constraints),
      goal_count:d.goals.length,constraint_count:d.constraints.length}:null};
  }
  if(input.section==='plan')return {plan:p?{revision:p.revision,sample:p.sample,title:p.title,zone:p.zone,start_date:p.start_date,end_date:p.end_date,
    goals:page(p.goals).map(({id,title})=>({id,title})),tasks:page(p.tasks).map(({id,goal_id,title,repeat,weekdays,date,time_window,completion,target,enabled})=>({id,goal_id,title,repeat,weekdays,date,time_window,completion,target:target??1,enabled:enabled??true})),
    goal_count:p.goals.length,task_count:p.tasks.length}:null};
  const day=p?dayAt(epoch,p.zone):null;
  if(input.section==='today'){
    const rows=lifeView(state,epoch).rows.filter(r=>!r.archived);
    return {sample,day,total:rows.length,done:rows.filter(r=>r.done).length,rows:page(rows).map(({id,title,done,completion,count,target})=>({id,title,done,completion,count,target}))};
  }
  if(input.section==='history'){
    const events=state.events.filter(e=>e.sample===sample),active=activeCompletions(events);
    return {sample,events:page(events.reverse()).map(({title,day,type,at,event_id,instance_id,undo_of})=>({
      title,day,type,at,event_id,instance_id,...(undo_of?{undo_of}:{}),
      net_status:type==='undo'?'reversal':active.get(instance_id)?.event_id===event_id?'completed':'undone',
      currently_completed:active.has(instance_id)
    }))};
  }
  invalid();
}
function rewardView(state,r){
  const refunded=new Set((state.refunds??[]).map(x=>x.redemption_id));
  const active=(state.redemptions??[]).filter(x=>x.sample===r.sample&&x.reward_id===r.id&&!refunded.has(x.id));
  const {history:_history,...fields}=r;
  return {...fields,version:rewardVersion(r),icon:r.icon??'reward',description:r.description??'',redeemed_count:active.length,
    latest_redemption:active.at(-1)??null};
}
export function lifeView(state,epoch) {
  const p=state.plan,active=activeCompletions(state.events.filter(e=>e.sample===(p?.sample===true)));
  const day=p?dayAt(epoch,p.zone):null,remaining=day?weekDaysRemaining(day):null;
  const rows=tasksOn(p,day).map(t=>{
    const instance_id=t.id+'@'+day,entries=[...active.values()].filter(e=>e.task_id===t.id&&e.day<=day&&sameOccurrence(e,t,day));
    return {...t,icon:t.icon??'task',category:t.category??'general',target:t.target??1,enabled:true,instance_id,
      xp:effectiveTaskXp(t),count:entries.length,completed:entries.length,done:entries.length>=(t.target??1),
      earned:entries.reduce((n,e)=>n+e.points,0),earned_xp:entries.reduce((n,e)=>n+checkinXp(e),0),
      ...(t.repeat==='weekly_count'?{week_days_remaining:remaining}:{}),active_event_ids:entries.map(e=>e.event_id),archived:false};
  });
  for(const e of active.values())if(e.day===day&&!rows.some(r=>r.id===e.task_id)){
    const entries=[...active.values()].filter(x=>x.day===day&&x.task_id===e.task_id);
    rows.push({id:e.task_id,title:e.title,description:'',completion:'',icon:e.icon??'task',category:'general',target:1,enabled:false,
      instance_id:e.task_id+'@'+day,count:entries.length,completed:entries.length,done:true,earned:entries.reduce((n,x)=>n+x.points,0),points:e.points,
      xp:checkinXp(e),earned_xp:entries.reduce((n,x)=>n+checkinXp(x),0),
      active_event_ids:entries.map(x=>x.event_id),archived:true});
  }
  const sample=p?.sample===true,balance=rewardBalance(state,sample);
  return {plan:p,day,rows,week_days_remaining:remaining,points:Math.max(0,balance),balance,history:state.events.filter(e=>e.sample===sample).slice(-100).reverse(),
    rewards:(state.rewards??[]).filter(r=>r.sample===sample&&r.enabled).map(r=>rewardView(state,r)),archived_rewards:(state.rewards??[]).filter(r=>r.sample===sample&&!r.enabled).map(r=>rewardView(state,r)),redemptions:(state.redemptions??[]).filter(r=>r.sample===sample).slice(-100).reverse(),
    refunds:(state.refunds??[]).filter(r=>r.sample===sample).slice(-100).reverse(),
    preferences:state.preferences??{layout:'grid',sound:true,haptic:true,animation:true},
    settings:normalizeSettings(state.settings),requirements:state.requirements,pending:state.batches.filter(b=>b.status==='pending').length,
    last_batch:state.batches.at(-1)?.status??null};
}
export function feedbackDocument(state,revision) {
  const p=state.plan;if(!p)fail('LIFE_TASK_NOT_FOUND');
  const events=state.events.filter(e=>e.sample===p.sample);
  if(events.length>1000)fail('LIFE_FEEDBACK_TOO_LARGE');
  return boundedDocument({schema_version:events.some(e=>e.instance_id.includes('#'))||p.schema_version===2?2:1,revision:rev(revision),sample:p.sample,plan_id:p.plan_id,plan_revision:p.revision,
    events:events.map(({event_id,instance_id,task_id,day,type,at,points})=>({event_id,instance_id,task_id,day,type,at,points}))});
}

// A separate versioned backup preserves the DOT feedback v1 wire format.
// Full completion facts are necessary to restore old frozen points and undo.
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function normalizeRewardSnapshot(r){
  shape(r,['title','cost','enabled','icon','description']);
  return {title:str(r.title,120),cost:int(r.cost,1,100000),enabled:bool(r.enabled),icon:id(r.icon),description:str(r.description,1200,true)};
}
export function normalizeLedger(input) {
  shape(input,['schema_version','revision','sample','plan_id','plan_revision','zone','events','rewards','redemptions',...([2,3].includes(input?.schema_version)?['refunds']:[])]);
  if(![1,2,3].includes(input.schema_version)||input.plan_id!=='life')invalid();
  const v2=input.schema_version>=2,v3=input.schema_version===3;
  const sample=bool(input.sample),zoneName=zone(input.zone),plan_revision=rev(input.plan_revision);
  const active=new Map(),seen=new Set(),slots=new Map();
  const events=list(input.events,MAX_EVENTS).map(e=>{
    shape(e,['event_id','instance_id','task_id','day','type','revision','at','title','points','sample'],v3?['icon','undo_of','xp']:v2?['icon','undo_of']:[]);
    const event_id=id(e.event_id),task_id=id(e.task_id),day=date(e.day),at=timestamp(e.at),revision=rev(e.revision),title=str(e.title,120),points=int(e.points,-1000,1000);
    const actionDay=dayAt(Date.parse(at),zoneName);
    const crossDayUndo=v3&&e.type==='undo'&&typeof e.undo_of==='string'&&day<=actionDay&&weekStartAt(day)===weekStartAt(actionDay);
    const xp=Object.hasOwn(e,'xp')?int(e.xp,-MAX_TASK_XP,MAX_TASK_XP):undefined;
    if(e.sample!==sample||!validInstance(e.instance_id,task_id,day,v2)||seen.has(event_id)||revision>plan_revision||actionDay!==day&&!crossDayUndo)invalid();
    if(!sample&&task_id.startsWith('demo_'))invalid();
    const prev=active.get(e.instance_id);
    const icon=e.icon===undefined?undefined:id(e.icon),undo=e.undo_of===undefined?undefined:id(e.undo_of);
    if(e.type==='complete'){
      const key=task_id+'@'+day,slot=e.instance_id===key?1:Number(e.instance_id.split('#')[1]),max=slots.get(key)??0;
      if(prev||points<0||(xp!==undefined&&(xp<0||xp===0&&points!==0))||undo!==undefined||(icon!==undefined||slot>1)&&slot!==max+1)invalid();
      slots.set(key,Math.max(max,slot));active.set(e.instance_id,{title,points,event_id,icon,xp});
    }
    else if(e.type==='undo'){if(!prev||points!==-prev.points||(xp!==undefined||prev.xp!==undefined)&&xp!==-checkinXp(prev)||title!==prev.title||icon!==prev.icon||undo!==undefined&&undo!==prev.event_id||e.instance_id.includes('#')&&undo===undefined)invalid();active.delete(e.instance_id);}
    else invalid();
    seen.add(event_id);
    return {event_id,instance_id:e.instance_id,task_id,day,type:e.type,revision,at,title,points,sample,...(icon===undefined?{}:{icon}),...(undo===undefined?{}:{undo_of:undo}),...(xp===undefined?{}:{xp})};
  });
  const rewards=unique(list(input.rewards,128).map(r=>{
    shape(r,['id','title','cost','sample','enabled',...(r.version!==undefined&&v2?['version','icon','description','history']:[])]);if(r.sample!==sample)invalid();
    const base={id:id(r.id),title:str(r.title,120),cost:int(r.cost,1,100000),sample,enabled:bool(r.enabled)};
    if(r.version!==undefined){
      if(!v2)invalid();
      const version=int(r.version,1,256),history=list(r.history,255).map(normalizeRewardSnapshot);
      if(history.length!==version-1)invalid();
      return {...base,icon:id(r.icon),description:str(r.description,1200,true),version,history};
    }
    return base;
  }));
  const catalog=new Map(rewards.map(r=>[r.id,r]));
  const redemptions=unique(list(input.redemptions,MAX_EVENTS).map(r=>{
    shape(r,['id','reward_id','title','cost','sample','at'],v2?['reward_version','icon']:[]);
    const reward=catalog.get(r.reward_id),version=r.reward_version===undefined?1:rev(r.reward_version);
    const snap=redeemedSnapshot(reward,version);
    if(r.sample!==sample||!snap||r.title!==snap.title||r.cost!==snap.cost||r.icon!==undefined&&r.icon!==snap.icon)invalid();
    if(r.reward_version!==undefined&&(r.icon===undefined||!snap.enabled))invalid();
    if(r.reward_version===undefined&&r.icon!==undefined)invalid();
    return {id:id(r.id),reward_id:reward.id,title:snap.title,cost:snap.cost,sample,at:timestamp(r.at),
      ...(r.reward_version===undefined?{}:{reward_version:version,icon:id(r.icon)})};
  }));
  const byRedemption=new Map(redemptions.map(r=>[r.id,r])),refunded=new Set();
  const refunds=v2?unique(list(input.refunds,MAX_EVENTS).map(r=>{
    shape(r,['id','redemption_id','reward_id','title','cost','sample','at'],['icon']);
    const orig=byRedemption.get(r.redemption_id);
    if(!orig||refunded.has(r.redemption_id)||r.sample!==sample||r.reward_id!==orig.reward_id||r.title!==orig.title||r.cost!==orig.cost||r.icon!==orig.icon)invalid();
    refunded.add(r.redemption_id);
    return {id:id(r.id),redemption_id:orig.id,reward_id:orig.reward_id,title:orig.title,cost:orig.cost,sample,at:timestamp(r.at),...(orig.icon?{icon:orig.icon}:{})};
  })):[];
  const doc={schema_version:input.schema_version,revision:rev(input.revision),sample,plan_id:'life',plan_revision,zone:zoneName,events,rewards,redemptions,...(v2?{refunds}:{})};
  if(new TextEncoder().encode(JSON.stringify(doc)).length>MAX_DOCUMENT_BYTES)fail('LIFE_FEEDBACK_TOO_LARGE');
  return doc;
}
export function ledgerDocument(state,revision=1) {
  const p=state.plan;if(!p)fail('LIFE_TASK_NOT_FOUND');
  const filter=rows=>rows.filter(r=>r.sample===p.sample);
  const events=filter(state.events),rewards=filter(state.rewards??[]),redemptions=filter(state.redemptions??[]),refunds=filter(state.refunds??[]);
  const v3=events.some(e=>Object.hasOwn(e,'xp'));
  const v2=v3||p.schema_version===2||events.some(e=>e.icon||e.undo_of||e.instance_id.includes('#'))||rewards.some(r=>r.version)||redemptions.some(r=>r.reward_version)||refunds.length>0;
  return normalizeLedger({schema_version:v3?3:v2?2:1,revision,sample:p.sample,plan_id:p.plan_id,plan_revision:p.revision,zone:p.zone,
    events,rewards,redemptions,...(v2?{refunds}:{})});
}
function prefix(a,b){return a.length<=b.length&&a.every((row,i)=>same(row,b[i]));}
export function assertLedgerExtension(older,newer) {
  if(older.sample!==newer.sample||older.zone!==newer.zone||older.plan_id!==newer.plan_id||older.plan_revision>newer.plan_revision
    ||!prefix(older.events,newer.events)||!prefix(older.redemptions,newer.redemptions)||!prefix(older.refunds??[],newer.refunds??[]))fail('LIFE_LEDGER_CONFLICT');
  const newerRewards=new Map(newer.rewards.map(r=>[r.id,r]));
  for(const r of older.rewards){
    const n=newerRewards.get(r.id);
    if(!n||rewardVersion(n)<rewardVersion(r)||!prefix(r.history??[],n.history??[]))fail('LIFE_LEDGER_CONFLICT');
    const nextAtOld=rewardVersion(n)===rewardVersion(r)?rewardSnapshot(n):n.history?.[rewardVersion(r)-1];
    const prior=rewardSnapshot(r);
    if(!nextAtOld||!same(prior,nextAtOld)&&!(!r.version&&prior.enabled&&same({...prior,enabled:false},nextAtOld)))fail('LIFE_LEDGER_CONFLICT');
  }
}
export function assertLegacyFeedback(input,ledger){
  if(input===null)return;
  if(!input||![1,2].includes(input.schema_version)||input.plan_id!==ledger.plan_id||typeof input.sample!=='boolean'||!Array.isArray(input.events))fail('LIFE_LEDGER_CONFLICT');
  if(input.sample!==ledger.sample)return;
  if(input.events.length>1000)fail('LIFE_FEEDBACK_TOO_LARGE');
  const events=new Map(ledger.events.map(e=>[e.event_id,e]));
  for(const e of input.events){
    const current=events.get(e?.event_id);
    if(!current||!['event_id','instance_id','task_id','day','type','at','points'].every(k=>e[k]===current[k]))fail('LIFE_LEDGER_CONFLICT');
  }
}
export function restoreLedger(state,input) {
  const remote=normalizeLedger(input),local=ledgerDocument(state),known=taskRegistry(state);
  if(remote.events.some(e=>known.has(e.task_id)&&known.get(e.task_id)!==remote.sample))fail('LIFE_SAMPLE_ID_CONFLICT');
  // Newer plan must be imported explicitly first. A newer LOCAL plan is fine.
  if(remote.plan_revision>local.plan_revision)fail('LIFE_STALE_PLAN');
  if(state.plan.schema_version===1&&remote.events.some(e=>e.instance_id.includes('#')))fail('LIFE_PLAN_SCHEMA_DOWNGRADE');
  assertLedgerExtension(local,{...remote,plan_revision:local.plan_revision});
  const other=rows=>rows.filter(r=>r.sample!==remote.sample);
  const otherEvents=other(state.events),otherRewards=other(state.rewards??[]),otherRedemptions=other(state.redemptions??[]),otherRefunds=other(state.refunds??[]);
  if(otherEvents.some(e=>remote.events.some(r=>r.event_id===e.event_id||r.instance_id===e.instance_id))
    ||otherRewards.some(e=>remote.rewards.some(r=>r.id===e.id))||otherRedemptions.some(e=>remote.redemptions.some(r=>r.id===e.id))||otherRefunds.some(e=>(remote.refunds??[]).some(r=>r.id===e.id)))fail('LIFE_LEDGER_CONFLICT');
  if(otherEvents.length+remote.events.length>MAX_EVENTS||otherRewards.length+remote.rewards.length>128||otherRedemptions.length+remote.redemptions.length>MAX_EVENTS||otherRefunds.length+(remote.refunds??[]).length>MAX_EVENTS)fail('LIFE_HISTORY_FULL');
  // No replays from remote history; invalidate only live batches of this domain
  // if the completion history actually changed. Do not touch selection/plan.
  if(!same(local.events,remote.events))for(const b of state.batches)if(['pending','claimed','sent'].includes(b.status))b.status='suppressed';
  state.events.push(...remote.events.slice(local.events.length));
  const catalog=new Map(remote.rewards.map(r=>[r.id,r]));
  state.rewards=(state.rewards??[]).map(r=>r.sample===remote.sample?catalog.get(r.id):r);
  const existing=new Set(state.rewards.map(r=>r.id));
  state.rewards.push(...remote.rewards.filter(r=>!existing.has(r.id)));
  state.redemptions??=[];
  state.redemptions.push(...remote.redemptions.slice(local.redemptions.length));
  state.refunds??=[];state.refunds.push(...(remote.refunds??[]).slice((local.refunds??[]).length));
  for(const r of (remote.refunds??[]).slice((local.refunds??[]).length))cancelFact(state,rewardKey(r.redemption_id));
  const registry=taskRegistry(state);if(registry.size>4096)fail('LIFE_HISTORY_FULL');
  state.task_registry=[...registry].map(([id,sample])=>({id,sample}));
  return rewardBalance(state,remote.sample);
}
