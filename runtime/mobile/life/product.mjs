// Product operations; all writes are executed in the existing LifeStore transaction.
import {createHash} from 'node:crypto';
import {shape,id,int,bool,date,lifeError,normalizePlan,applyPlan,activeCompletions,dayAt,tasksOn,rewardBalance,MAX_EVENTS,taskRegistry,effectiveTaskXp,checkinXp,dateShift} from './contract.mjs';
import {achievementRecordRows} from './achievement.mjs';
const fail=code=>{throw lifeError(code);};
export const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const defaults=()=>({layout:'grid',sound:true,haptic:true,animation:true});
export function upgradePlan(plan){
  return normalizePlan({...plan,schema_version:2,tasks:plan.tasks.map(t=>({...t,icon:t.icon??'task',
    category:t.category??'general',target:t.target??1,enabled:t.enabled??true}))});
}
export function editPlan(state,input,resetXpFor=null){
  shape(input,['expectedRevision','plan']);
  const old=state.plan,expected=int(input.expectedRevision,0,Number.MAX_SAFE_INTEGER);
  if(expected!==(old?.revision??0))fail('LIFE_PLAN_CONFLICT');
  const requested=normalizePlan(input.plan);
  if(requested.revision!==(old?.revision??1))fail('LIFE_PLAN_CONFLICT');
  // Older editors do not send XP. Preserve an independently edited XP award.
  const previous=new Map((old?.tasks??[]).map(t=>[t.id,t]));
  const upgraded=upgradePlan(requested);
  const next=normalizePlan({...upgraded,tasks:upgraded.tasks.map(t=>{
    const xp=previous.get(t.id)?.xp;
    return t.id!==resetXpFor&&t.xp===undefined&&xp!==undefined?{...t,xp}:t;
  })});
  if(old){
    if(next.sample!==old.sample||next.zone!==old.zone||next.requirements_revision<old.requirements_revision)fail('LIFE_PLAN_CONFLICT');
    if(old.tasks.some(t=>!next.tasks.some(n=>n.id===t.id)))fail('LIFE_TASK_ARCHIVE_REQUIRED');
    if(equal(upgradePlan(old),next))return {changed:false,plan:old};
  }
  for(const t of next.tasks){
    if(!old?.tasks.some(o=>o.id===t.id)&&taskRegistry(state).has(t.id))fail('LIFE_TASK_ID_REUSED');
  }
  next.revision=expected+1;
  applyPlan(state,next);return {changed:true,plan:state.plan};
}
export function editTask(state,input){
  shape(input,['expectedRevision','task'],['resetXp']);
  const reset=Object.hasOwn(input,'resetXp') && bool(input.resetXp);
  if(reset && (!input.task || Object.hasOwn(input.task,'xp')))fail('LIFE_INVALID_DOCUMENT');
  if(!state.plan)fail('LIFE_TASK_NOT_FOUND');
  const plan=upgradePlan(state.plan),index=plan.tasks.findIndex(t=>t.id===input.task?.id);
  if(reset && index<0)fail('LIFE_TASK_NOT_FOUND');
  if(index<0)plan.tasks.push(input.task);else plan.tasks[index]=input.task;
  return editPlan(state,{expectedRevision:input.expectedRevision,plan},reset?input.task.id:null);
}
export function savePreferences(state,input){
  shape(input,['layout','sound','haptic','animation']);
  if(!['grid','list'].includes(input.layout))fail('LIFE_INVALID_DOCUMENT');
  state.preferences={layout:input.layout,sound:bool(input.sound),haptic:bool(input.haptic),animation:bool(input.animation)};
  return state.preferences;
}
function scope(state){
  const p=state.plan,sample=p?.sample===true,zone=p?.zone??'UTC';
  return {p,sample,zone};
}
function orderedHistory(state){
  const {sample,zone}=scope(state);
  const events=state.events.filter(e=>e.sample===sample).map(e=>({id:e.event_id,kind:e.type,task_id:e.task_id,
    instance_id:e.instance_id,title:e.title,icon:e.icon??'task',day:dayAt(Date.parse(e.at),zone),at:e.at,points:e.points,xp:checkinXp(e),...(e.undo_of?{undo_of:e.undo_of}:{})}));
  const refunds=(state.refunds??[]).filter(e=>e.sample===sample),refunded=new Set(refunds.map(r=>r.redemption_id));
  for(const e of state.redemptions??[])if(e.sample===sample)events.push({id:e.id,kind:'redeem',reward_id:e.reward_id,
    title:e.title,icon:e.icon??'reward',at:e.at,day:dayAt(Date.parse(e.at),zone),points:-e.cost,xp:0,refunded:refunded.has(e.id)});
  for(const e of refunds)events.push({id:e.id,kind:'refund',reward_id:e.reward_id,redemption_id:e.redemption_id,
    title:e.title,icon:e.icon??'reward',at:e.at,day:dayAt(Date.parse(e.at),zone),points:e.cost,xp:0});
  for(const {sample:domain,event_id,...row} of achievementRecordRows(state))if(domain===sample)events.push({...row,id:event_id});
  // At equal timestamps preserve append order, with refunds after redemptions.
  return events.map((e,i)=>({e,i})).sort((a,b)=>b.e.at.localeCompare(a.e.at)||b.i-a.i).map(x=>x.e);
}
export function historyPage(state,input,epoch){
  shape(input,['kind'],['limit','offset','snapshot','task_id','reward_id']);
  if(!['all','checkin','reward','check_in','redeem','achievement'].includes(input.kind))fail('LIFE_INVALID_DOCUMENT');
  const limit=int(input.limit??50,1,100),offset=int(input.offset??0,0,MAX_EVENTS*4),{sample,zone}=scope(state);
  const task=input.task_id===undefined?null:id(input.task_id),reward=input.reward_id===undefined?null:id(input.reward_id);
  const all=orderedHistory(state),day=dayAt(epoch,zone);
  const rows=all.filter(e=>(input.kind==='all'||['checkin','check_in'].includes(input.kind)&&!!e.task_id||['reward','redeem'].includes(input.kind)&&!!e.reward_id||input.kind==='achievement'&&e.kind==='achievement_gift')
    &&(!task||e.task_id===task)&&(!reward||e.reward_id===reward));
  const snapshot=hash(rows);
  if(input.snapshot!==undefined&&input.snapshot!==snapshot)fail('LIFE_HISTORY_CONFLICT');
  return {sample,zone,day,balance:rewardBalance(state,sample),points:Math.max(0,rewardBalance(state,sample)),
    today_income:all.filter(e=>e.day===day&&e.task_id).reduce((n,e)=>n+e.points,0),
    today_income_xp:all.filter(e=>e.day===day&&e.task_id).reduce((n,e)=>n+e.xp,0),
    today_net_points:all.filter(e=>e.day===day).reduce((n,e)=>n+e.points,0),
    snapshot,total:rows.length,entries:rows.slice(offset,offset+limit),next_offset:offset+limit<rows.length?offset+limit:null};
}

export function taskStatistics(state,input,epoch){
  shape(input,['task_id'],['week_offset','limit','offset','snapshot']);
  const task_id=id(input.task_id),{p,sample,zone}=scope(state),today=dayAt(epoch,zone);
  const task=p?.tasks.find(t=>t.id===task_id);
  const events=state.events.filter(e=>e.sample===sample&&e.task_id===task_id);
  if(!task&&!events.length)fail('LIFE_TASK_NOT_FOUND');
  const active=[...activeCompletions(events).values()],counts=new Map();
  for(const e of active)counts.set(e.day,(counts.get(e.day)??0)+1);
  const observed=new Set(events.map(e=>e.day));
  const cell=day=>{
    const count=counts.get(day)??0;
    // Current schedule is authoritative for today/future only; no fabricated past rule.
    const scheduled=observed.has(day)?true:day>=today?tasksOn(p,day).some(t=>t.id===task_id):null;
    return {day,count,scheduled,observed:observed.has(day)};
  };
  const weekday=(new Date(today+'T00:00:00Z').getUTCDay()+6)%7;
  const weekStart=dateShift(today,-weekday+7*int(input.week_offset??0,-520,0));
  const paging={kind:'checkin',task_id,...Object.fromEntries(['limit','offset','snapshot'].filter(k=>Object.hasOwn(input,k)).map(k=>[k,input[k]]))};
  return {task_id,title:task?.title??events.at(-1)?.title,icon:task?.icon??events.at(-1)?.icon??'task',
    points_per_checkin:task?.points??null,xp_per_checkin:task?effectiveTaskXp(task):null,
    total_count:active.length,total_points:events.reduce((n,e)=>n+e.points,0),total_xp:events.reduce((n,e)=>n+checkinXp(e),0),
    heatmap:Array.from({length:91},(_,i)=>cell(dateShift(today,i-90))),week_start:weekStart,
    week:Array.from({length:7},(_,i)=>cell(dateShift(weekStart,i))),history:historyPage(state,paging,epoch)};
}
