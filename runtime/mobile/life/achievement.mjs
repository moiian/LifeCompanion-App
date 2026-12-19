import { randomUUID } from 'node:crypto';
import { activeCompletions, dayAt, id, int, lifeError, shape, str, tasksOn } from './contract.mjs';
import {
  emptyAchievementState, normalizeAchievementPartner, normalizeWishIcon, normalizeWishText, WISH_TIERS
} from './achievement-storage.mjs';
import { giftTeaser, checkedTeaser } from './achievement-teaser.mjs';

export { giftTeaser };
const DAY = 86_400_000;
const MILESTONES = [2,4,6,8,10];
const TITLES = ['first_steps','small_wins','keep_moving','steady_effort','finding_rhythm','in_order',
  'perseverance','time_well_spent','shining','life_artist'];
const MAX_WISHES = 256;
const compare = (a,b) => a<b?-1:a>b?1:0;
const partnerView = value => value?{id:value.id,nickname:value.nickname,avatar:value.avatar}:null;
const domain = s=>s.plan?.sample??false;
const data = s=>s.achievements??=emptyAchievementState();
const iso = epoch=>new Date(epoch).toISOString();
const dayMs = day=>Date.parse(day+'T00:00:00Z');
const shift = (day,days)=>iso(dayMs(day)+days*DAY).slice(0,10);
const daysBetween = (a,b)=>(dayMs(b)-dayMs(a))/DAY;
const weekday = day=>(new Date(dayMs(day)).getUTCDay()+6)%7;
const startWeek = day=>shift(day,-weekday(day));
const xpOf = value=>value.xp??value.points*10;
const assert = (condition,code='LIFE_INVALID_DOCUMENT')=>{if(!condition)throw lifeError(code);};

export function achievementPeriods(day) {
  const weekStart=startWeek(day), thursday=shift(weekStart,3), year=thursday.slice(0,4);
  const weekNo=Math.floor(daysBetween(year+'-01-01',thursday)/7)+1;
  const month=day.slice(0,7);
  const [y,m]=month.split('-').map(Number);
  return {
    week:{key:year+'-W'+String(weekNo).padStart(2,'0'),kind:'week',startDay:weekStart,endDay:shift(weekStart,6)},
    month:{key:month,kind:'month',startDay:month+'-01',endDay:iso(Date.UTC(y,m,0)).slice(0,10)}
  };
}

function theory(plan,period,activeFrom) {
  let count=0,xp=0;
  const weekly=new Map();
  let day=period.startDay;
  if (plan?.start_date>day) day=plan.start_date;
  if (activeFrom>day) day=activeFrom;
  const end=plan?.end_date<period.endDay?plan.end_date:period.endDay;
  for (;day<=end;day=shift(day,1)) {
    for (const task of tasksOn(plan,day)) {
      if(task.repeat==='weekly_count'){
        const key=task.id+':'+startWeek(day);
        const week=weekly.get(key)??{task,days:0};
        week.days++;
        weekly.set(key,week);
      }else{
        const target=task.target??1;
        count+=target;
        xp+=target*xpOf(task);
      }
    }
  }
  for(const {task,days} of weekly.values()){
    const target=Math.ceil((task.target??1)*days/7);
    count+=target;
    xp+=target*xpOf(task);
  }
  return {count,xp};
}

export function achievementXpThresholds(theoreticalXp) {
  const units=Math.max(18,Math.ceil(theoreticalXp*0.75/50));
  const weights=[4,5,6,7,8,9,10,11,12], total=weights.reduce((n,w)=>n+w,0);
  const extra=units-9;
  const portions=weights.map((w,i)=>({i,count:1+Math.floor(extra*w/total),remainder:(extra*w)%total}));
  const remaining=units-portions.reduce((n,p)=>n+p.count,0);
  portions.sort((a,b)=>b.remainder-a.remainder||b.i-a.i);
  for(let i=0;i<remaining;i++)portions[i].count++;
  const forward=portions.map(p=>p.count).sort((a,b)=>a-b);
  return forward.reduce((t,n)=>[...t,t.at(-1)+n*50],[0]);
}

const thresholdsFor = (plan,period,activeFrom) => {
  const {count,xp}=theory(plan,period,activeFrom);
  if(period.kind==='month')return achievementXpThresholds(xp);
  if(count===0)return [3,6];
  const small=Math.max(3,Math.ceil(count*0.40));
  return [small,Math.max(small+2,Math.ceil(count*0.75))];
};

function availablePartners(partners) {
  if(!Array.isArray(partners))return [];
  const eligible = new Map();
  for (const candidate of partners) {
    try {
      const partner=normalizeAchievementPartner(candidate);
      if(partner&&!eligible.has(partner.id))eligible.set(partner.id,partner);
    } catch {} // An unusable avatar/identity cannot prevent check-ins.
  }
  return [...eligible.values()].sort((a,b)=>compare(a.id,b.id));
}
function partnerRotation(cycle,partners){
  const labels=cycle.kind==='week'?[0]:[0,1,2,3,4];
  const index=cycle.kind==='week'?Math.floor(dayMs(cycle.startDay)/(7*DAY)):
    (Number(cycle.startDay.slice(0,4))*12+Number(cycle.startDay.slice(5,7))-1)*5;
  return labels.map(i=>partners.length?partners[((index+i)%partners.length+partners.length)%partners.length]:null);
}

function makeSlots(cycle){
  const {key:cycleKey,sample,kind,thresholds,partners}=cycle;
  const labels=kind==='week'?['small','big']:MILESTONES.map(l=>'lv'+l);
  return labels.map((label,i)=>({id:cycleKey+'-'+label,cycleKey,tier:kind==='week'?WISH_TIERS[i]:'monthly_major',
    threshold:thresholds[kind==='week'?i:MILESTONES[i]-1],level:kind==='week'?null:MILESTONES[i],
    partner:partners[kind==='week'?0:i],phase:'pending',attempt:0,binding:null,claimed:null,sample}));
}

function completionProgress(active,cycle){
  if(cycle.closed)return cycle.closed.progress;
  let tally=0;
  for(const e of active)if(e.day>=cycle.startDay&&e.day<=cycle.endDay){
    tally+=cycle.kind==='week'?1:xpOf(e);
  }
  return tally;
}
function awardBadges(a,cycle,value,epoch){
  const l=cycle.thresholds.reduce((n,t)=>value>=t?n+1:n,0);
  const earned=new Set(a.badges.filter(b=>b.sample===cycle.sample&&b.cycleKey===cycle.key).map(b=>b.level));
  for(let i=1;i<=l;i++)if(!earned.has(i))a.badges.push({cycleKey:cycle.key,level:i,at:iso(epoch),sample:cycle.sample});
}
function activeFor(s,sample=domain(s)){
  return [...activeCompletions(s.events.filter(e=>e.sample===sample)).values()];
}

export function updateAchievements(s,epoch,partners,{activating=false}={}){
  const sample=domain(s),a=data(s),tz=s.plan?.zone??'UTC';
  if(!s.plan)return;
  const today=dayAt(epoch,tz), active=activeFor(s), eligible=availablePartners(partners);
  const current=achievementPeriods(today), activeFrom=activating?today:undefined;
  for(const c of a.cycles) {
    if(c.sample!==sample||c.closed)continue;
    if(c.endDay<dayAt(epoch,c.zone)){
      const progress=completionProgress(active,c);
      if(c.kind==='month')awardBadges(a,c,progress,epoch);
      c.closed={at:iso(epoch),progress};
    }
  }
  for(const period of today>=s.plan.start_date&&today<=s.plan.end_date?Object.values(current):[]){
    let cycle=a.cycles.find(c=>c.sample===sample&&c.key===period.key);
    if(!cycle){
      cycle={...period,zone:tz,thresholds:thresholdsFor(s.plan,period,activeFrom),partners:partnerRotation(period,eligible),
        closed:null,sample};
      a.cycles.push(cycle);
      a.slots.push(...makeSlots(cycle));
    }
    if(cycle.kind==='month')awardBadges(a,cycle,completionProgress(active,cycle),epoch);
  }
  for(const c of a.cycles){
    if(c.sample!==sample||c.partners.some(Boolean)||!eligible.length)continue;
    // If there was nobody to assign at freeze, fill the entire cycle once on first availability.
    // Ended cycles only need an assignee if there is a gift the user can still open.
    if(c.closed&&c.closed.progress<c.thresholds[c.kind==='week'?0:1])continue;
    c.partners=partnerRotation(c,eligible);
    for(const slot of a.slots){
      if(slot.sample!==sample||slot.cycleKey!==c.key)continue;
      const i=slot.level===null?0:MILESTONES.indexOf(slot.level);
      slot.partner=c.partners[i];
    }
  }
  if(!a.wishes.some(w=>w.sample===sample&&!w.disabled)) {
    for(const slot of a.slots)if(slot.sample===sample&&slot.phase==='pending')slot.phase='empty_pool';
  }
}

const pick = (s,slotId) => {
  assert(typeof slotId==='string'&&slotId.length<=24);
  const sample=domain(s),a=data(s),slot=a.slots.find(x=>x.sample===sample&&x.id===slotId);
  assert(slot,'LIFE_ACHIEVEMENT_NOT_FOUND');
  return {slot,cycle:a.cycles.find(c=>c.sample===sample&&c.key===slot.cycleKey)};
};
function slotProgress(s,cycle){return completionProgress(activeFor(s,cycle.sample),cycle);}
function safeGift(slot,progress) {
  const claimed=slot.claimed!==null, eligible=progress>=slot.threshold;
  const status=claimed?'claimed':slot.phase==='failed'?'failed':slot.phase==='empty_pool'?'empty_pool':
    eligible&&slot.phase==='bound'?'ready':'locked';
  const result={slotId:slot.id,cycleKey:slot.cycleKey,tier:slot.tier,level:slot.level,
    partner:partnerView(slot.partner),threshold:slot.threshold,progress,remaining:Math.max(0,slot.threshold-progress),
    eligible,status,claimed,preparing:!!slot.partner&&['pending','running'].includes(slot.phase),
    awaitingPartner:!slot.partner&&slot.phase==='pending',
    teaserQuote:checkedTeaser(slot.binding?.teaserQuote,slot.binding?[slot.binding]:[])};
  if(claimed) {
    const {wishId,wishTitle,wishIcon,wishDescription,revealMessage,fulfillment}=slot.binding;
    Object.assign(result,{wishId,wishTitle,wishIcon,wishDescription,revealMessage,fulfillment,claimedAt:slot.claimed.at});
  }
  return result;
}

function badgeView(s,cycle){
  const earned=new Map((s.achievements?.badges??[]).filter(b=>b.sample===cycle.sample&&b.cycleKey===cycle.key)
    .map(b=>[b.level,b.at]));
  return TITLES.map((title,idx)=>({level:idx+1,titleKey:'life_achievement_'+title,unlocked:earned.has(idx+1),
    unlockedAt:earned.get(idx+1)??null}));
}
// Collection spans all seasons in the current sample/live domain. Reaching
// the same level a second time is a new season memory, not a new badge type.
function badgeCollection(s,sample) {
  const result=TITLES.map((title,i)=>({level:i+1,titleKey:'life_achievement_'+title,
    unlocked:false,firstUnlockedAt:null,lastUnlockedAt:null,seasonsEarned:0}));
  for(const row of s.achievements?.badges??[]) {
    if(row.sample!==sample)continue;
    const item=result[row.level-1];
    item.unlocked=true;item.seasonsEarned++;
    if(item.firstUnlockedAt===null||row.at<item.firstUnlockedAt)item.firstUnlockedAt=row.at;
    if(item.lastUnlockedAt===null||row.at>item.lastUnlockedAt)item.lastUnlockedAt=row.at;
  }
  return result;
}
function season(s,cycle,epoch,active){
  const value=completionProgress(active,cycle),today=dayAt(epoch,cycle.zone);
  const slots=data(s).slots.filter(r=>r.sample===cycle.sample&&r.cycleKey===cycle.key)
    .sort((a,b)=>a.threshold-b.threshold).map(r=>safeGift(r,value));
  const base={cycleKey:cycle.key,kind:cycle.kind,startDay:cycle.startDay,endDay:cycle.endDay,
    daysRemaining:cycle.closed?0:Math.max(0,daysBetween(today,cycle.endDay)),closed:!!cycle.closed,
    closedAt:cycle.closed?.at??null,slots};
  if(cycle.kind==='week')return {...base,partner:partnerView(cycle.partners[0]),completed:value};
  const thresholds=cycle.thresholds;
  const level=thresholds.reduce((n,t)=>value>=t?n+1:n,0), max=level===10;
  const currentLevelXp=max?0:value-thresholds[level-1];
  const nextLevelNeedXp=max?0:thresholds[level]-thresholds[level-1];
  return {...base,level,titleKey:'life_achievement_'+TITLES[level-1],xp:value,maxXp:thresholds[9],currentLevelXp,
    nextLevelNeedXp,progressPercent:max?100:Math.floor(currentLevelXp/nextLevelNeedXp*100),
    nextLevelRemainingXp:max?0:nextLevelNeedXp-currentLevelXp,thresholds:[...thresholds],badges:badgeView(s,cycle)};
}
const historical=(a,sample)=>a.cycles.filter(c=>c.sample===sample&&c.closed)
  .sort((a,b)=>compare(b.endDay,a.endDay)||compare(a.kind,b.kind));
function unclaimedEligible(s,c){
  return data(s).slots.filter(r=>r.sample===c.sample&&r.cycleKey===c.key&&!r.claimed&&c.closed?.progress>=r.threshold).length;
}
export function achievementOverview(s,epoch) {
  const a=data(s),sample=domain(s),active=activeFor(s),p=achievementPeriods(dayAt(epoch,s.plan?.zone??'UTC'));
  const lookup=key=>a.cycles.find(c=>c.sample===sample&&c.key===key),w=lookup(p.week.key),m=lookup(p.month.key);
  return {week:w?season(s,w,epoch,active):null,month:m?season(s,m,epoch,active):null,
    badgeCollection:badgeCollection(s,sample),historyUnclaimed:historical(a,sample).reduce((n,c)=>n+unclaimedEligible(s,c),0)};
}
export function achievementHistory(s,epoch,input={}) {
  shape(input,[],['limit','offset']);
  const limit=int(input.limit??20,1,100),offset=int(input.offset??0,0,16000),a=data(s),sample=domain(s);
  const all=historical(a,sample),active=activeFor(s);
  const items=all.slice(offset,offset+limit).map(c=>{
    const v=season(s,c,epoch,active);
    const {cycleKey,kind,startDay,endDay,closedAt,level,xp,completed}=v;
    const summary=kind==='week'?{completed}:{level,xp,badgesUnlocked:v.badges.filter(b=>b.unlocked).length};
    return {cycleKey,kind,startDay,endDay,closedAt,...summary,unclaimed:unclaimedEligible(s,c)};
  });
  return {items,total:all.length,nextOffset:offset+limit<all.length?offset+limit:null};
}
export function achievementHistoryDetail(s,epoch,cycleKey) {
  assert(typeof cycleKey==='string'&&cycleKey.length<=8);
  const c=historical(data(s),domain(s)).find(x=>x.key===cycleKey);
  assert(c,'LIFE_ACHIEVEMENT_NOT_FOUND');
  return season(s,c,epoch,[]);
}

export function listWishes(s) {
  return data(s).wishes.filter(w=>w.sample===domain(s)).sort((a,b)=>compare(b.created_at,a.created_at)||compare(a.id,b.id))
    .map(({sample,...wish})=>wish);
}
export function editWish(s,input,epoch) {
  assert(['add','edit','disable','restore'].includes(input?.type));
  const type=input.type,a=data(s),sample=domain(s),now=iso(epoch);
  const add=type==='add',edit=type==='edit';
  if(add)shape(input,['type','title','icon','tier'],['id','description']);
  else shape(input,['type','id'],edit?['title','icon','tier','description']:[]);
  const key=id(input.id??randomUUID()),index=a.wishes.findIndex(w=>w.sample===sample&&w.id===key);
  assert(add?index===-1:index!==-1,add?'LIFE_WISH_EXISTS':'LIFE_WISH_NOT_FOUND');
  assert(!add||a.wishes.filter(w=>w.sample===sample).length<MAX_WISHES,'LIFE_WISH_LIMIT');
  const w=add?{id:key,disabled:false,description:'',created_at:now,sample}:{...a.wishes[index]};
  if(add||edit){
    if(Object.hasOwn(input,'title'))w.title=str(input.title,120);
    if(Object.hasOwn(input,'icon'))w.icon=normalizeWishIcon(input.icon);
    if(Object.hasOwn(input,'tier')){assert(WISH_TIERS.includes(input.tier));w.tier=input.tier;}
    if(Object.hasOwn(input,'description'))w.description=normalizeWishText(input.description);
  }else w.disabled=type==='disable';
  w.updated_at=now<w.created_at?w.created_at:now;
  if(add)a.wishes.push(w);
  else a.wishes[index]=w;
  // Reopen empty-pool slots when wishes become available. Failed inference is explicit retry only.
  if(!w.disabled)for(const slot of a.slots)if(slot.sample===sample&&slot.phase==='empty_pool')slot.phase='pending';
  const {sample:_,...result}=w;
  return result;
}
function candidateWishes(a,slot) {
  const wishes=a.wishes.filter(w=>w.sample===slot.sample&&!w.disabled).sort((a,b)=>compare(a.id,b.id));
  const index=WISH_TIERS.indexOf(slot.tier);
  const priority=[index,...[0,1,2].filter(i=>i!==index).sort((a,b)=>Math.abs(index-a)-Math.abs(index-b)||a-b)];
  for(const i of priority){
    const same=wishes.filter(w=>w.tier===WISH_TIERS[i]);
    if(same.length)return same;
  }
  return [];
}
function canPrepare(s,cycle,slot,epoch){
  if(slot.claimed)return false;
  const day=dayAt(epoch,s.plan?.zone??cycle.zone);
  const active=s.plan&&day>=s.plan.start_date&&day<=s.plan.end_date;
  return (!cycle.closed&&active)||slotProgress(s,cycle)>=slot.threshold;
}
export function pendingAchievementClaims(s,epoch=Date.now()){
  const a=data(s),sample=domain(s);
  return a.slots.filter(slot=>slot.sample===sample&&slot.phase==='pending'&&
    canPrepare(s,a.cycles.find(c=>c.sample===sample&&c.key===slot.cycleKey),slot,epoch))
    .map(slot=>({slotId:slot.id,partner:partnerView(slot.partner)}));
}
export function reserveAchievementClaim(s,epoch,slotId){
  const {slot,cycle}=pick(s,slotId);
  if(slot.phase!=='pending'||!canPrepare(s,cycle,slot,epoch))return null;
  const choices=candidateWishes(data(s),slot);
  if(!choices.length){slot.phase='empty_pool';return null;}
  if(!slot.partner)return null;
  slot.phase='running';
  slot.attempt++;
  return {slotId,tier:slot.tier,partner:{...slot.partner},attempt:slot.attempt,
    wishes:choices.map(({id,title,icon,tier,description})=>({id,title,icon,tier,description}))};
}
export function finishAchievementClaim(s,epoch,slotId,attempt,input,expectedWish){
  const {slot}=pick(s,slotId);
  if(slot.phase!=='running'||slot.attempt!==attempt)return false;
  shape(input,['wishId','teaserQuote','revealMessage','fulfillment']);
  const a=data(s),choices=candidateWishes(a,slot),wish=choices.find(w=>w.id===input.wishId);
  const changed=expectedWish&&wish&&['id','title','icon','tier','description'].some(key=>expectedWish[key]!==wish[key]);
  if(!wish||changed||!['self','companion'].includes(input.fulfillment)){
    slot.phase=choices.length?'failed':'empty_pool';
    return false;
  }
  const binding={wishId:wish.id,wishTitle:wish.title,wishIcon:wish.icon,wishDescription:wish.description,
    teaserQuote:checkedTeaser(input.teaserQuote,a.wishes.filter(w=>w.sample===slot.sample)),revealMessage:str(input.revealMessage,600,true),
    fulfillment:input.fulfillment};
  slot.binding=binding;slot.phase='bound';
  return true;
}
export function failAchievementClaim(s,epoch,slotId,attempt,{deferred=false}={}){
  const {slot}=pick(s,slotId);
  if(slot.phase!=='running'||slot.attempt!==attempt)return false;
  slot.phase=deferred?'pending':'failed';
  return true;
}
export function recoverAchievementClaims(s){
  const a=data(s);
  for(const slot of a.slots)if(slot.phase==='running')slot.phase='failed';
}
export function requestAchievementRetry(s,epoch,slotId){
  const {slot,cycle}=pick(s,slotId);
  assert(canPrepare(s,cycle,slot,epoch)&&['failed','empty_pool'].includes(slot.phase),'LIFE_ACHIEVEMENT_NOT_RETRYABLE');
  slot.phase=candidateWishes(data(s),slot).length?'pending':'empty_pool';
  return safeGift(slot,slotProgress(s,cycle));
}
export function reviewAchievement(s,epoch,slotId) {
  const {slot,cycle}=pick(s,slotId);
  return safeGift(slot,slotProgress(s,cycle));
}
export function claimAchievement(s,epoch,slotId) {
  const {slot,cycle}=pick(s,slotId),progress=slotProgress(s,cycle);
  if(slot.claimed)return {gift:safeGift(slot,progress),newClaim:false};
  assert(progress>=slot.threshold&&slot.phase==='bound','LIFE_ACHIEVEMENT_NOT_READY');
  slot.claimed={kind:'achievement_gift',points:0,xp:0,at:iso(epoch),day:dayAt(epoch,cycle.zone)};
  return {gift:safeGift(slot,progress),newClaim:true};
}
export function achievementRecordRows(s){
  return (s.achievements?.slots??[]).filter(slot=>slot.sample===domain(s)&&slot.claimed!==null).map(slot=>({
    event_id:'gift:'+slot.id,type:slot.claimed.kind,...slot.claimed,
    title:slot.binding.wishTitle,icon:slot.binding.wishIcon,description:slot.binding.wishDescription,
    revealMessage:slot.binding.revealMessage,partner:partnerView(slot.partner),cycleKey:slot.cycleKey,slotId:slot.id,sample:slot.sample}));
}
