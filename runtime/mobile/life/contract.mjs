// Deterministic local check-in contract. No model, network or tool execution.
export const MAX_DOCUMENT_BYTES=256*1024;
export const MAX_EVENTS=20000;
export const DEBOUNCE_MS=20000, MAX_DEBOUNCE_MS=60000, EXPIRY_MS=300000;
export function lifeError(code='LIFE_INVALID_DOCUMENT') { return Object.assign(new Error(code),{code}); }
const fail=code=>{throw lifeError(code);};
const invalid=()=>fail();
function shape(o,required,optional=[]) {
  if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>![...required,...optional].includes(k))
    ||required.some(k=>!Object.hasOwn(o,k)))invalid();
}
function list(x,max){if(!Array.isArray(x)||x.length>max)invalid();return x;}
function str(x,max,empty=false) {
  if(typeof x!=='string'||x.length>max||(!empty&&!x.trim())||/[\x00-\x08\x0b-\x1f\x7f]/.test(x))invalid();
  return x.trim();
}
function id(x){if(typeof x!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(x))invalid();return x;}
function int(x,min,max){if(!Number.isSafeInteger(x)||x<min||x>max)invalid();return x;}
function bool(x){if(typeof x!=='boolean')invalid();return x;}
function date(x) {
  if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x+'T00:00:00Z'))
    ||new Date(x+'T00:00:00Z').toISOString().slice(0,10)!==x)invalid();return x;
}
function timestamp(x){if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(x)||!Number.isFinite(Date.parse(x)))invalid();return new Date(x).toISOString();}
function time(x){if(typeof x!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x))invalid();return x;}
function zone(x){if(typeof x!=='string'||x.length>80||!/^[A-Za-z0-9_+/-]+$/.test(x))invalid();try{new Intl.DateTimeFormat('en',{timeZone:x});}catch{invalid();}return x;}
const unique=rows=>{if(new Set(rows.map(r=>r.id)).size!==rows.length)invalid();return rows;};
const rev=x=>int(x,1,Number.MAX_SAFE_INTEGER);
export function normalizePlan(o) {
  shape(o,['schema_version','plan_id','revision','requirements_revision','sample','title','zone','start_date','end_date','goals','tasks']);
  if(o.schema_version!==1||o.plan_id!=='life')invalid();
  const start_date=date(o.start_date),end_date=date(o.end_date);
  if(end_date<start_date||Date.parse(end_date)-Date.parse(start_date)>365*86400000)invalid();
  const sample=bool(o.sample);
  const goals=unique(list(o.goals,32).map(g=>{
    shape(g,['id','title','description']);
    return {id:id(g.id),title:str(g.title,120),description:str(g.description,1200,true)};
  }));
  const tasks=unique(list(o.tasks,64).map(t=>{
    shape(t,['id','goal_id','title','description','completion','repeat','points'],['weekdays','date','time_window']);
    const task={id:id(t.id),goal_id:id(t.goal_id),title:str(t.title,120),description:str(t.description,1200,true),
      completion:str(t.completion,500),repeat:t.repeat,points:int(t.points,0,1000)};
    if(!goals.some(g=>g.id===task.goal_id)||(!sample&&task.id.startsWith('demo_')))invalid();
    if(!['daily','weekly','once'].includes(task.repeat))invalid();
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
    return task;
  }));
  return {schema_version:1,plan_id:'life',revision:rev(o.revision),requirements_revision:rev(o.requirements_revision),
    sample,title:str(o.title,160),zone:zone(o.zone),start_date,end_date,goals,tasks};
}
export function normalizeRequirements(o) {
  shape(o,['schema_version','revision','sample','updated_at','goals','constraints']);
  if(o.schema_version!==1)invalid();
  return {schema_version:1,revision:rev(o.revision),sample:bool(o.sample),updated_at:timestamp(o.updated_at),
    goals:unique(list(o.goals,32).map(g=>{shape(g,['id','title','details']);return {id:id(g.id),title:str(g.title,120),details:str(g.details,1200,true)};})),
    constraints:list(o.constraints,32).map(x=>str(x,500))};
}
export function dayAt(epoch,zoneName) {
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zoneName,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(epoch)).map(x=>[x.type,x.value]));
  return p.year+'-'+p.month+'-'+p.day;
}
export function tasksOn(plan,day) {
  if(!plan||day<plan.start_date||day>plan.end_date)return [];
  const weekday=(new Date(day+'T00:00:00Z').getUTCDay()+6)%7+1;
  return plan.tasks.filter(t=>t.repeat==='daily'||t.repeat==='once'&&t.date===day||t.repeat==='weekly'&&t.weekdays.includes(weekday));
}
export function initialState(){return {version:1,plan:null,events:[],settings:{companion_ids:[],enabled:false},batches:[],requirements:null,rewards:[],redemptions:[]};}
export function applyPlan(state,input) {
  const next=normalizePlan(input),old=state.plan;
  if(old) {
    if(next.revision<old.revision||next.requirements_revision<old.requirements_revision)fail('LIFE_STALE_PLAN');
    if(next.revision===old.revision) {
      if(JSON.stringify(next)!==JSON.stringify(old))fail('LIFE_PLAN_CONFLICT');
      return false;
    }
    if(next.zone!==old.zone)fail('LIFE_ZONE_CONFLICT');
    if(old.sample!==next.sample&&next.tasks.some(t=>old.tasks.some(o=>o.id===t.id)))fail('LIFE_SAMPLE_ID_CONFLICT');
  }
  if(old&&old.sample!==next.sample)for(const b of state.batches)if(['pending','claimed','sent'].includes(b.status))b.status='suppressed';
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
    &&(!next.enabled||!next.companion_ids.includes(b.companion_id)))b.status='suppressed';
  state.settings=next;
}
function batchAdd(state,event,epoch,batchId) {
  const settings=normalizeSettings(state.settings);
  if(!settings.enabled)return;
  for(const [index,target] of settings.companion_ids.entries()){
    let b=state.batches.find(x=>x.status==='pending'&&x.companion_id===target&&x.expires>epoch&&epoch<x.first+MAX_DEBOUNCE_MS);
    if(!b){b={id:batchId+':'+index,companion_id:target,status:'pending',first:epoch,due:epoch+DEBOUNCE_MS,expires:epoch+EXPIRY_MS,event_ids:[]};state.batches.push(b);}
    b.event_ids.push(event.event_id);
    b.due=Math.min(b.first+MAX_DEBOUNCE_MS,epoch+DEBOUNCE_MS);
  }
}
export function batchFacts(state,b,epoch) {
  const settings=normalizeSettings(state.settings);
  if(!b||!['pending','claimed','sent'].includes(b.status)||epoch>=b.expires
    ||!settings.enabled||!settings.companion_ids.includes(b.companion_id))return [];
  const active=activeCompletions(state.events),events=new Map([...active.values()].map(e=>[e.event_id,e]));
  return b.event_ids.map(key=>events.get(key)).filter(Boolean).map(e=>({event_id:e.event_id,title:e.title,completed_at:e.at,sample:e.sample}));
}
export function applyAction(state,input,epoch,batchId) {
  shape(input,['event_id','instance_id','revision','type']);
  const event_id=id(input.event_id),revision=rev(input.revision),type=input.type;
  if(!['complete','undo'].includes(type)||typeof input.instance_id!=='string'||input.instance_id.length>80)invalid();
  const prior=state.events.find(e=>e.event_id===event_id);
  if(prior){
    if(prior.instance_id!==input.instance_id||prior.revision!==revision||prior.type!==type)fail('LIFE_EVENT_CONFLICT');
    return {changed:false,event:prior};
  }
  const plan=state.plan;if(!plan||revision!==plan.revision)fail('LIFE_STALE_PLAN');
  const day=dayAt(epoch,plan.zone),instance_id=input.instance_id,parts=instance_id.split('@');
  if(parts.length!==2||parts[1]!==day)fail('LIFE_STALE_DAY');
  const task_id=id(parts[0]),task=tasksOn(plan,day).find(t=>t.id===task_id);
  const active=activeCompletions(state.events).get(instance_id);
  if(type==='complete'&&!task)fail('LIFE_TASK_NOT_FOUND');
  if(type==='undo'&&!active||type==='complete'&&active)return {changed:false,event:null};
  if(state.events.length>=MAX_EVENTS)fail('LIFE_HISTORY_FULL');
  const base=type==='complete'?{title:task.title,points:task.points,sample:plan.sample}:{title:active.title,points:-active.points,sample:active.sample};
  const event={event_id,instance_id,task_id,day,type,revision,at:new Date(epoch).toISOString(),...base};
  state.events.push(event);
  if(type==='complete')batchAdd(state,event,epoch,batchId);
  else {
    for(const b of state.batches)if(b.event_ids.includes(active.event_id)){
      if(b.status==='pending'){b.event_ids=b.event_ids.filter(key=>key!==active.event_id);if(!b.event_ids.length)b.status='suppressed';}
      else if(b.status==='claimed')b.status='suppressed';
    }
  }
  // Final batches are only a short-lived dedupe fence; event history is never pruned.
  state.batches=state.batches.filter(b=>['pending','claimed'].includes(b.status)||epoch-b.expires<86400000);
  return {changed:true,event};
}

// Rewards are local, user-defined and purely virtual receipts. No payment,
// purchase, network or model action follows from redemption.
export function rewardBalance(state,sample) {
  const earned=state.events.filter(e=>e.sample===sample).reduce((n,e)=>n+e.points,0);
  return earned-(state.redemptions??[]).filter(r=>r.sample===sample).reduce((n,r)=>n+r.cost,0);
}
export function applyReward(state,input,epoch) {
  if(!state.plan)fail('LIFE_TASK_NOT_FOUND');
  const sample=state.plan.sample;
  state.rewards??=[];state.redemptions??=[];
  if(input?.type==='add'){
    shape(input,['type','reward_id','title','cost']);
    const reward_id=id(input.reward_id),title=str(input.title,120),cost=int(input.cost,1,100000);
    const prior=state.rewards.find(r=>r.id===reward_id);
    if(prior){if(prior.title!==title||prior.cost!==cost||prior.sample!==sample)fail('LIFE_REWARD_CONFLICT');return;}
    if(state.rewards.length>=128)fail('LIFE_REWARD_LIMIT');
    state.rewards.push({id:reward_id,title,cost,sample,enabled:true});
  }else if(input?.type==='disable'){
    shape(input,['type','reward_id']);
    const reward=state.rewards.find(r=>r.id===id(input.reward_id)&&r.sample===sample);
    if(!reward)fail('LIFE_REWARD_NOT_FOUND');
    reward.enabled=false;
  }else if(input?.type==='redeem'){
    shape(input,['type','reward_id','redemption_id']);
    const reward_id=id(input.reward_id),redemption_id=id(input.redemption_id);
    const prior=state.redemptions.find(r=>r.id===redemption_id);
    if(prior){if(prior.reward_id!==reward_id||prior.sample!==sample)fail('LIFE_REWARD_CONFLICT');return;}
    const reward=state.rewards.find(r=>r.id===reward_id&&r.sample===sample&&r.enabled);
    if(!reward)fail('LIFE_REWARD_NOT_FOUND');
    if(rewardBalance(state,sample)<reward.cost)fail('LIFE_REWARD_BALANCE');
    if(state.redemptions.length>=MAX_EVENTS)fail('LIFE_HISTORY_FULL');
    state.redemptions.push({id:redemption_id,reward_id,title:reward.title,cost:reward.cost,sample,at:new Date(epoch).toISOString()});
  }else invalid();
}

export function lifeView(state,epoch) {
  const p=state.plan,active=activeCompletions(state.events);
  const day=p?dayAt(epoch,p.zone):null;
  const rows=tasksOn(p,day).map(t=>{
    const instance_id=t.id+'@'+day,e=active.get(instance_id);
    return {...t,instance_id,done:!!e,earned:e?.points??0,archived:false};
  });
  for(const e of active.values())if(e.day===day&&!rows.some(r=>r.instance_id===e.instance_id)){
    rows.push({id:e.task_id,title:e.title,description:'',completion:'',instance_id:e.instance_id,done:true,earned:e.points,points:e.points,archived:true});
  }
  const sample=p?.sample===true,balance=rewardBalance(state,sample);
  return {plan:p,day,rows,points:Math.max(0,balance),balance,history:state.events.slice(-100).reverse(),
    rewards:(state.rewards??[]).filter(r=>r.sample===sample&&r.enabled),redemptions:(state.redemptions??[]).filter(r=>r.sample===sample).slice(-100).reverse(),
    settings:normalizeSettings(state.settings),requirements:state.requirements,pending:state.batches.filter(b=>b.status==='pending').length,
    last_batch:state.batches.at(-1)?.status??null};
}
export function feedbackDocument(state,revision) {
  const p=state.plan;if(!p)fail('LIFE_TASK_NOT_FOUND');
  const events=state.events.filter(e=>e.sample===p.sample);
  if(events.length>1000)fail('LIFE_FEEDBACK_TOO_LARGE');
  return {schema_version:1,revision:rev(revision),sample:p.sample,plan_id:p.plan_id,plan_revision:p.revision,
    events:events.map(({event_id,instance_id,task_id,day,type,at,points})=>({event_id,instance_id,task_id,day,type,at,points}))};
}
