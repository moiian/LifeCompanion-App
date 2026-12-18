// Pure persona-life domain. No model, scheduler, filesystem, DB or network.
// All timestamps are UTC epoch milliseconds. Host supplies trusted fences and clocks.
export const LIFE_POLICY = Object.freeze({version:1, quantumMs:900000, backfillMs:172800000, maxClockJumpMs:2592000000, maxActivities:96, maxDynamic:48, maxPublicHistory:64, maxTimelineInput:512});
const P=LIFE_POLICY, Q=P.quantumMs, DAY=86400000;
const ACT=Object.freeze({rest:'☕',sing:'🎤',music:'🎧',reading:'📖',shower:'🛁',tidy:'🧹',sleep:'🌙'});
const EMO=Object.freeze({joy:'😊',warmth:'🥰',sadness:'😔',selfBlame:'😞',irritation:'😠',anxiety:'😟',shyness:'☺️'});
const FOCUS=Object.freeze({conversation:'💬',schedule:'📝',care:'🤍',learning:'📚',interest:'✨',reflection:'💭',work:'📂',other:'💭'});
const REAL=Object.freeze({chat:'💬',maintenance:'📂',learning:'📚',work:'📂',reminder:'🔔',checkin:'✅',reward:'🎁'});
const PUBLIC=Object.freeze({signature:'✨',dynamic:'💭',focus:'📝'});
const TYPES=['signature','dynamic','focus'];
const FENCE_KEYS=['personaId','memorySpaceId','incarnation','personaRevision','memoryRevision','configEpoch'];
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
const id=x=>typeof x==='string'&&x.length>0&&x.length<=192&&!/[\u0000-\u001f\u007f]/u.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=8640000000000000-DAY;
const rev=x=>Number.isSafeInteger(x)&&x>=0&&x<Number.MAX_SAFE_INTEGER;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const finite=(x,d=0)=>Number.isFinite(x)?x:d;
const own=(o,k)=>typeof k==='string'&&Object.hasOwn(o,k);
const copy=x=>JSON.parse(JSON.stringify(x));
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const key=(...parts)=>JSON.stringify(parts);
const byLatest=(a,b)=>b.occurredAt-a.occurredAt||cmp(a.eventId,b.eventId);
const exactKeys=(o,allowed)=>plain(o)&&Object.keys(o).every(k=>allowed.includes(k));
export function validFence(f){
  return exactKeys(f,FENCE_KEYS)&&['personaId','memorySpaceId','incarnation'].every(k=>id(f[k]))&&['personaRevision','memoryRevision','configEpoch'].every(k=>rev(f[k]));
}
export function sameFence(a,b){return validFence(a)&&validFence(b)&&FENCE_KEYS.every(k=>a[k]===b[k]);}
function requireFence(f){if(!validFence(f))throw new TypeError('invalid life fence');return {...f};}
function requireTime(t){if(!time(t))throw new TypeError('invalid clock');return t;}
export function emojiFor(domain,kind){
  const map=domain==='emotion'?EMO:domain==='activity'?ACT:domain==='focus'?FOCUS:domain==='real'?REAL:domain==='public'?PUBLIC:null;
  return map&&own(map,kind)?map[kind]:null;
}
export function emotionBubbles(values){
  if(!Array.isArray(values))return [];
  const m=new Map();
  for(const e of values.slice(0,32))if(plain(e)&&own(EMO,e.key)&&Number.isFinite(e.strength)&&e.strength>=.05&&e.strength<=1)
    m.set(e.key,Math.max(m.get(e.key)||0,e.strength));
  return [...m].map(([key,strength])=>({key,strength,emoji:EMO[key]})).sort((a,b)=>b.strength-a.strength||cmp(a.key,b.key)).slice(0,3);
}
function zoneFormatter(zone){
  if(typeof zone!=='string'||zone.length>100)throw new TypeError('invalid zone');
  return new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short'});
}
function local(formatter,t){
  const p=Object.fromEntries(formatter.formatToParts(t).map(v=>[v.type,v.value]));
  return {day:p.year+'-'+p.month+'-'+p.day,minute:Number(p.hour)*60+Number(p.minute),weekend:p.weekday==='Sat'||p.weekday==='Sun'};
}
// Stable non-cryptographic variation, not a security token. No global RNG.
function unit(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}h^=h>>>16;h=Math.imul(h,0x85ebca6b);h^=h>>>13;return (h>>>0)/4294967296;}
function normalizePreferences(p={}){
  const weights={};
  for(const k of Object.keys(ACT))if(k!=='sleep')weights[k]=clamp(finite(p?.weights?.[k],1),0,4);
  return {weights,bedMinute:Math.round(clamp(finite(p?.bedMinute,1380),1200,1439)),wakeMinute:Math.round(clamp(finite(p?.wakeMinute,450),300,720)),mood:clamp(finite(p?.mood),-1,1),arousal:clamp(finite(p?.arousal,.25),0,1)};
}
function sleepAt(s,formatter,t){
  const l=local(formatter,t);
  const j=Math.floor(unit(key(s.seed,l.day,'routine'))*31)-15;
  const bed=clamp(s.preferences.bedMinute+j+(l.weekend?20:0),1200,1439);
  const wake=clamp(s.preferences.wakeMinute+j+(l.weekend?35:0),300,780);
  return l.minute>=bed||l.minute<wake;
}
function nextGrid(t){return (Math.floor(t/Q)+1)*Q;}
function choose(s,formatter,t,prior){
  const l=local(formatter,t), p=s.preferences;
  if(sleepAt(s,formatter,t))return 'sleep';
  const morning=l.minute<660, evening=l.minute>=1140;
  const factors={rest:1.5+(p.mood<0?-p.mood:0),sing:.45+.5*Math.max(0,p.mood)+.3*p.arousal,music:1.4+.25*Math.abs(p.mood),reading:1.3+.35*Math.max(0,-p.mood),shower:evening||morning?.45:0,tidy:morning?1:evening?.65:.5};
  // At most two hygiene/household slots per local day; no physical needs.
  for(const k of ['shower','tidy'])if(s.history.filter(e=>e.kind===k&&local(formatter,e.startAt).day===l.day).length>=2)factors[k]=0;
  const choices=Object.keys(factors).map(k=>[k,factors[k]*p.weights[k]*(k===prior?.kind?.toString()?0.2:1)]);
  const sum=choices.reduce((n,x)=>n+x[1],0); if(sum<=0)return 'rest';
  let u=unit(key(s.seed,l.day,t,'activity'))*sum;
  for(const [k,w] of choices){u-=w;if(u<0)return k;}return 'rest';
}
function makeActivity(s,formatter,t,prior){
  const kind=choose(s,formatter,t,prior);
  let end=nextGrid(t);
  if(kind==='sleep'){
    // UTC grid avoids nonexistent/duplicated wall times at DST transitions.
    for(let i=0;i<60&&sleepAt(s,formatter,end);i++)end+=Q;
  }else{
    const spans={rest:[2,5],sing:[1,3],music:[2,5],reading:[2,6],shower:[1,2],tidy:[1,3]};
    const [a,b]=spans[kind],n=a+Math.floor(unit(key(s.seed,t,'duration'))*(b-a+1));
    for(let i=1;i<n&&!sleepAt(s,formatter,end);i++)end+=Q;
    // End at the first actual sleeping grid, not an invented local timestamp.
  }
  return {eventId:key('virtual',s.fence.personaId,s.seed,s.anchorAt,t,kind),kind,startAt:t,endAt:end,sourceType:'virtual',status:'active',policyVersion:P.version,zone:s.zone};
}
export function createLifeState({fence,now,zone,seed,enabled=true,preferences={}}){
  const f=requireFence(fence);requireTime(now);zoneFormatter(zone);
  if(!id(seed)||typeof enabled!=='boolean')throw new TypeError('invalid life configuration');
  return {version:P.version,fence:f,seed,zone,enabled,paused:false,anchorAt:now,asOf:now,revision:0,preferences:normalizePreferences(preferences),current:null,history:[],historyGapBefore:null};
}
function validActivity(e,s){
  return plain(e)&&id(e.kind)&&own(ACT,e.kind)&&typeof e.eventId==='string'&&e.eventId===key('virtual',s.fence.personaId,s.seed,s.anchorAt,e.startAt,e.kind)&&e.sourceType==='virtual'&&e.policyVersion===P.version&&e.zone===s.zone&&time(e.startAt)&&time(e.endAt)&&e.startAt>=s.anchorAt&&e.endAt>=e.startAt&&['active','completed','interrupted'].includes(e.status);
}
function validLife(s){
  if(!plain(s)||s.version!==P.version||!validFence(s.fence)||!id(s.seed)||!time(s.anchorAt)||!time(s.asOf)||s.asOf<s.anchorAt||!rev(s.revision)||typeof s.enabled!=='boolean'||typeof s.paused!=='boolean'||!plain(s.preferences)||!Array.isArray(s.history)||s.history.length>P.maxActivities)return false;
  try{zoneFormatter(s.zone);}catch{return false;}
  if(JSON.stringify(normalizePreferences(s.preferences))!==JSON.stringify(s.preferences))return false;
  if(s.historyGapBefore!==null&&(!time(s.historyGapBefore)||s.historyGapBefore>s.asOf))return false;
  let end=s.anchorAt;
  for(const e of s.history){if(!validActivity(e,s)||e.status==='active'||e.startAt<end||e.endAt>s.asOf)return false;end=e.endAt;}
  return s.current===null||validActivity(s.current,s)&&s.current.status==='active'&&s.current.startAt>=end&&s.current.startAt<=s.asOf&&s.current.endAt>s.asOf&&!s.paused&&s.enabled;
}
function append(s,e){s.history.push(e);if(s.history.length>P.maxActivities){const old=s.history.shift();s.historyGapBefore=Math.max(s.historyGapBefore??0,old.endAt);}}
function failView(s,reason){return {ok:false,reason,state:s,current:null,events:[],historyGapBefore:null,changed:false};}
// Same pure fold for observation and durable commit. Caller MUST NOT save on read.
export function advanceLife(state,{fence,now}){
  if(!validLife(state)||!sameFence(state.fence,fence))return failView(state,'stale');
  if(!time(now)||now<state.asOf||now-state.asOf>P.maxClockJumpMs)return failView(state,'clockUncertain');
  if(!state.enabled)return failView(state,'disabled');
  const s=copy(state);
  if(s.paused){if(now!==s.asOf){s.asOf=now;s.revision++;}return {ok:true,reason:'paused',state:s,current:null,events:s.history,historyGapBefore:s.historyGapBefore,changed:now!==state.asOf};}
  const f=zoneFormatter(s.zone);
  if(now-s.asOf>P.backfillMs){
    // No detailed reconstructed offline history. Resume at the observed instant.
    if(s.current){append(s,{...s.current,endAt:s.asOf,status:'interrupted'});s.current=null;}
    s.historyGapBefore=now;
    s.current=makeActivity(s,f,now,null);
  }else{
    if(!s.current)s.current=makeActivity(s,f,s.asOf,null);
    let steps=0;
    while(s.current.endAt<=now){
      if(++steps>200)return failView(state,'clockUncertain');
      const old={...s.current,status:'completed'};
      append(s,old);
      s.current=makeActivity(s,f,old.endAt,old);
    }
  }
  const changed=now!==state.asOf||state.current===null;
  s.asOf=now;if(changed)s.revision++;
  return {ok:true,reason:'ok',state:s,current:s.current,events:s.historyGapBefore!==null?s.history:s.history,historyGapBefore:s.historyGapBefore,changed};
}
// Host-authorized checkpoint only. Mood/preferences influence future choices,
// never retroactively reroll an activity because the page was opened.
export function checkpointLife(state,{fence,now,preferences,paused,enabled}){
  if(!validLife(state)||!sameFence(state.fence,fence))return failView(state,'stale');
  if(!time(now)||now<state.asOf||now-state.asOf>P.maxClockJumpMs)return failView(state,'clockUncertain');
  if((paused!==undefined&&typeof paused!=='boolean')||(enabled!==undefined&&typeof enabled!=='boolean'))return failView(state,'invalid');
  const was=state.enabled;
  if(!was&&enabled!==true)return failView(state,'disabled');
  let v=was?advanceLife(state,{fence,now}):{ok:true,state:copy(state)};
  if(!v.ok)return v;
  const s=v.state;
  if(!was){s.enabled=true;s.paused=false;s.asOf=now;s.historyGapBefore=now;s.current=null;}
  if(preferences!==undefined)s.preferences=normalizePreferences(preferences);
  if(paused!==undefined)s.paused=paused;
  if(enabled!==undefined)s.enabled=enabled;
  if((s.paused||!s.enabled)&&s.current){append(s,{...s.current,endAt:now,status:'interrupted'});s.current=null;}
  if(!s.paused&&s.enabled&&!s.current)s.current=makeActivity(s,zoneFormatter(s.zone),now,null);
  const changed=JSON.stringify({...s,revision:state.revision})!==JSON.stringify(state);
  s.revision=state.revision+(changed?1:0);s.asOf=now;
  return {ok:true,reason:!s.enabled?'disabled':s.paused?'paused':'ok',state:s,current:s.enabled?s.current:null,events:s.enabled?s.history:[],historyGapBefore:s.historyGapBefore,changed};
}
// A rejected clock or new lifecycle can be explicitly re-anchored by the host
// after verifying scope. Never automatically fill the missing interval.
export function reanchorLife(state,{fence,now,zone,seed,preferences,enabled}){
  if(!validLife(state)||!validFence(fence)||state.fence.personaId!==fence.personaId||state.fence.memorySpaceId!==fence.memorySpaceId)throw new TypeError('life scope changed');
  return createLifeState({fence,now,zone:zone??state.zone,seed:seed??state.seed,preferences:preferences??state.preferences,enabled:enabled??state.enabled});
}
export function lifeView(state,context){
  const v=advanceLife(state,context);
  return {valid:v.ok,reason:v.reason,virtualActivity:v.current?{...v.current,emoji:emojiFor('activity',v.current.kind),observedAt:context.now}:null,events:v.events,historyGapBefore:v.historyGapBefore};
}
const maxBody={signature:120,dynamic:280,focus:100};
const maxTTL={signature:7*DAY,dynamic:30*DAY,focus:7*DAY};
const forbidden=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|<\/?(?:think|analysis|script)\b|(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9_]{16,}|(?:password|api.?key|token|密码|令牌)\s*[:=]\s*\S{6,})/iu;
function refs(x){return Array.isArray(x)&&x.length<=12&&x.every(id)&&new Set(x).size===x.length;}
function usableAll(ids,check){return typeof check==='function'&&ids.every(x=>{try{return check(x)===true;}catch{return false;}});}
function bodyValid(body,type){return typeof body==='string'&&body.trim()===body&&body.length>0&&[...body].length<=maxBody[type]&&body.length<=maxBody[type]*2&&!forbidden.test(body);}
export function createPublicState(fence){return {version:1,fence:requireFence(fence),revision:0,lastOrder:0,lastAt:0,signature:null,dynamics:[],focus:null,history:[]};}
function validRecord(r,s){
  return plain(r)&&TYPES.includes(r.type)&&r.id===key('public',s.fence.personaId,r.root,r.type)&&id(r.root)&&bodyValid(r.body,r.type)&&time(r.createdAt)&&time(r.expiresAt)&&r.expiresAt>r.createdAt&&r.expiresAt-r.createdAt<=maxTTL[r.type]&&refs(r.sourceIds)&&r.visibility==='persona-home'&&(r.type==='focus'?own(FOCUS,r.kind):r.kind===null);
}
function validPublic(s){
  if(!plain(s)||s.version!==1||!validFence(s.fence)||!rev(s.revision)||!rev(s.lastOrder)||!time(s.lastAt)||!Array.isArray(s.dynamics)||s.dynamics.length>P.maxDynamic||!Array.isArray(s.history)||s.history.length>P.maxPublicHistory)return false;
  if(s.signature!==null&&(!validRecord(s.signature,s)||s.signature.type!=='signature')||s.focus!==null&&(!validRecord(s.focus,s)||s.focus.type!=='focus')||!s.dynamics.every(r=>validRecord(r,s)&&r.type==='dynamic'))return false;
  return s.history.every(r=>validRecord(r,s))&&new Set(s.history.map(r=>r.id)).size===s.history.length&&new Set(s.dynamics.map(r=>r.id)).size===s.dynamics.length;
}
const reject=(state,reason)=>({state,applied:false,reason,event:null});
// raw is untrusted optional model output. trusted is populated by the existing
// executor only, in the same transaction as shared operation deduplication.
// Never pass raw fields into trusted, never mint a root from model text.
export function reducePublic(state,raw,trusted){
  if(!validPublic(state)||!plain(trusted)||!sameFence(state.fence,trusted.fence)||trusted.enabled!==true||trusted.authorized!==true||trusted.settled!==true||trusted.test!==false||trusted.replayed!==false)return reject(state,'stale');
  if(!id(trusted.root)||!rev(trusted.order)||!time(trusted.at)||trusted.at<state.lastAt||trusted.expectedRevision!==state.revision)return reject(state,'stale');
  if(typeof trusted.operationSeen!=='function'||typeof trusted.sourceUsable!=='function'||!refs(trusted.allowedSourceIds))return reject(state,'unverified');
  if(!exactKeys(raw,['type','action','visibility','body','sourceIds','ttlMs','kind','targetId'])||!TYPES.includes(raw.type)||!['publish','withdraw'].includes(raw.action)||raw.visibility!=='persona-home')return reject(state,'invalid');
  const operationId=key('public-op',state.fence.personaId,trusted.root,raw.type);
  try{if(trusted.operationSeen(operationId)!==false)return reject(state,'duplicate');}catch{return reject(state,'unverified');}
  if(trusted.order<=state.lastOrder)return reject(state,'stale');
  const s=copy(state);let event=null;
  if(raw.action==='publish'){
    if(Object.hasOwn(raw,'targetId')||!bodyValid(raw.body,raw.type)||!refs(raw.sourceIds)||!raw.sourceIds.every(x=>trusted.allowedSourceIds.includes(x))||!usableAll(raw.sourceIds,trusted.sourceUsable))return reject(state,'invalid');
    if(raw.type==='focus'?!own(FOCUS,raw.kind):Object.hasOwn(raw,'kind'))return reject(state,'invalid');
    const ttl=raw.ttlMs===undefined?maxTTL[raw.type]:raw.ttlMs;
    if(!Number.isSafeInteger(ttl)||ttl<60000||ttl>maxTTL[raw.type]||!time(trusted.at+ttl))return reject(state,'invalid');
    const record={id:key('public',s.fence.personaId,trusted.root,raw.type),root:trusted.root,type:raw.type,kind:raw.type==='focus'?raw.kind:null,body:raw.body,createdAt:trusted.at,expiresAt:trusted.at+ttl,sourceIds:[...raw.sourceIds],visibility:'persona-home'};
    if(s.history.some(x=>x.id===record.id))return reject(state,'duplicate');
    if(raw.type==='signature')s.signature=record;else if(raw.type==='focus')s.focus=record;else s.dynamics=[record,...s.dynamics].slice(0,P.maxDynamic);
    s.history=[record,...s.history].slice(0,P.maxPublicHistory);
    event={eventId:record.id,kind:raw.type,sourceType:'public',occurredAt:trusted.at,status:'published',emoji:PUBLIC[raw.type],sourceIds:[...record.sourceIds]};
  }else{
    if(!exactKeys(raw,['type','action','visibility','targetId'])||typeof raw.targetId!=='string'||raw.targetId.length>800)return reject(state,'invalid');
    const target=raw.targetId, record=s.history.find(x=>x.id===target&&x.type===raw.type)??(raw.type==='signature'?s.signature:raw.type==='focus'?s.focus:s.dynamics.find(x=>x.id===target));
    if(!record||record.id!==target||record.type!==raw.type)return reject(state,'missing');
    if(s.signature?.id===target)s.signature=null;if(s.focus?.id===target)s.focus=null;
    s.dynamics=s.dynamics.filter(x=>x.id!==target);s.history=s.history.filter(x=>x.id!==target);
    // Shared ledger must tombstone target and delete its publication event atomically.
  }
  s.lastOrder=trusted.order;s.lastAt=trusted.at;s.revision++;
  return {state:s,applied:true,reason:'applied',operationId,event,withdrawnId:raw.action==='withdraw'?raw.targetId:null};
}
// Memory invalidation is host-only; a broad or uncertain dependency clears all.
export function invalidatePublic(state,{fence,nextFence=fence,affectedIds=[],all=false,sourceUsable}){
  if(!validPublic(state)||!sameFence(state.fence,fence)||!validFence(nextFence)||['personaId','memorySpaceId','personaRevision','configEpoch'].some(k=>fence[k]!==nextFence[k])||nextFence.memoryRevision<fence.memoryRevision||!Array.isArray(affectedIds)||affectedIds.length>4096||!affectedIds.every(id))return reject(state,'stale');
  const s=copy(state), affected=new Set(affectedIds);
  const keep=r=>r&&!all&&!r.sourceIds.some(x=>affected.has(x))&&usableAll(r.sourceIds,sourceUsable);
  s.signature=keep(s.signature)?s.signature:null;s.focus=keep(s.focus)?s.focus:null;s.dynamics=s.dynamics.filter(keep);s.history=s.history.filter(keep);
  s.fence={...nextFence};s.revision++;
  return {state:s,applied:true,reason:'invalidated',event:null};
}
function visible(r,now,check){return r&&r.createdAt<=now&&now<r.expiresAt&&usableAll(r.sourceIds,check);}
function safePublic(r){return r?{id:r.id,type:r.type,kind:r.kind,body:r.body,createdAt:r.createdAt,expiresAt:r.expiresAt,visibility:r.visibility,emoji:r.type==='focus'?FOCUS[r.kind]:PUBLIC[r.type]}:null;}
export function publicView(s,{fence,now,enabled,sourceUsable}){
  const empty={signature:null,dynamic:null,dynamics:[],publicFocus:null,events:[]};
  if(enabled!==true||!validPublic(s)||!sameFence(s.fence,fence)||!time(now)||now<s.lastAt||typeof sourceUsable!=='function')return empty;
  const sig=visible(s.signature,now,sourceUsable)?safePublic(s.signature):null;
  const dynamics=s.dynamics.filter(r=>visible(r,now,sourceUsable)).map(safePublic);
  const focus=visible(s.focus,now,sourceUsable)?safePublic(s.focus):null;
  // History contains only still-authorized, nonexpired published records.
  const events=s.history.filter(r=>visible(r,now,sourceUsable)).map(r=>({eventId:r.id,kind:r.type,sourceType:'public',occurredAt:r.createdAt,status:'published',emoji:PUBLIC[r.type]}));
  return {signature:sig,dynamic:dynamics[0]??null,dynamics,publicFocus:focus,events};
}
// Inputs are executor receipts, NOT model proposals. First visible bubble /
// committed task outcome anchors one event per canonical root and phase.
export function normalizeReceipt(r,{fence,now,sourceUsable}){
  if(!plain(r)||!sameFence(r.fence,fence)||!time(now)||!time(r.at)||r.at>now||!id(r.root)||!id(r.receiptId)||!own(REAL,r.kind)||r.committed!==true||r.authorized!==true||r.test!==false||r.replayed!==false||!refs(r.sourceIds)||!usableAll(r.sourceIds,sourceUsable))return null;
  const phase=r.kind==='chat'?'visible':'completed';
  if(r.phase!==phase||r.status!== (r.kind==='chat'?'visible':'completed'))return null;
  return {eventId:key('real',fence.personaId,r.root,phase),kind:r.kind,sourceType:r.kind==='chat'?'interaction':'digital',occurredAt:r.at,status:r.status,emoji:REAL[r.kind]};
}
const FILTERS=['all','virtual','interaction','digital','public','actual','life','status'];
function matches(e,f){return f==='all'||f===e.sourceType||f==='actual'&&['interaction','digital'].includes(e.sourceType)||f==='life'&&e.sourceType==='virtual'||f==='status'&&e.sourceType==='public';}
function asVirtual(e,now){return plain(e)&&own(ACT,e.kind)&&typeof e.eventId==='string'&&e.sourceType==='virtual'&&time(e.startAt)&&time(e.endAt)&&e.startAt<=now&&e.endAt>=e.startAt&&['active','completed','interrupted'].includes(e.status)?{eventId:e.eventId,kind:e.kind,sourceType:'virtual',occurredAt:e.startAt,startAt:e.startAt,endAt:e.endAt,status:e.status,emoji:ACT[e.kind]}:null;}
function safeEvent(e,now){
  if(!plain(e)||typeof e.eventId!=='string'||e.eventId.length>1000||!time(e.occurredAt)||e.occurredAt>now)return null;
  if(e.sourceType==='virtual')return asVirtual(e,now);
  const map=e.sourceType==='public'?PUBLIC:['interaction','digital'].includes(e.sourceType)?REAL:null;
  if(!map||!own(map,e.kind)||e.sourceType==='public'&&e.status!=='published'||e.sourceType==='interaction'&&(e.kind!=='chat'||e.status!=='visible')||e.sourceType==='digital'&&(e.kind==='chat'||e.status!=='completed'))return null;
  return {eventId:e.eventId,kind:e.kind,sourceType:e.sourceType,occurredAt:e.occurredAt,status:e.status,emoji:map[e.kind]};
}
// The host owns bounded queries, authorization and revision. Cursor is an
// opaque-to-UI anchor (not an authorization credential); bind to exact view.
export function timelinePage({fence,revision,now,moods=[],virtual=[],publicEvents=[],receipts=[],sourceUsable,filter='all',cursor=null,limit=10,moreBefore=false}){
  const invalid=reason=>({items:[],nextCursor:null,hasMore:false,cursorInvalid:reason==='cursor',reason});
  if(!validFence(fence)||!rev(revision)||!time(now)||!FILTERS.includes(filter)||![moods,virtual,publicEvents,receipts].every(x=>Array.isArray(x)&&x.length<=P.maxTimelineInput)||typeof sourceUsable!=='function')return invalid('invalid');
  const m=new Map(), add=e=>{if(!e)return;const old=m.get(e.eventId);if(!old||e.occurredAt<old.occurredAt||(e.occurredAt===old.occurredAt&&cmp(JSON.stringify(e),JSON.stringify(old))<0))m.set(e.eventId,e);};
  if(filter==='all')for(const e of moods){
    if(/^mood:[0-9]+$/.test(e?.eventId)&&time(e.occurredAt)&&e.occurredAt<=now)
      add({eventId:e.eventId,occurredAt:e.occurredAt,sourceType:'affect',kind:'mood',status:'completed',emoji:'💭'});
  }
  for(const e of virtual){const v=asVirtual(e,now);if(v)add(v);}
  for(const e of publicEvents){if(e?.sourceType==='public')add(safeEvent(e,now));}
  for(const r of receipts)if(filter!=='all'||['checkin','reward','reminder'].includes(r?.kind))add(normalizeReceipt(r,{fence,now,sourceUsable}));
  const rows=[...m.values()].filter(e=>matches(e,filter)).sort(byLatest);
  let start=0;
  if(cursor!==null){
    try{if(typeof cursor!=='string'||cursor.length>2500)throw Error();const c=JSON.parse(cursor);
      if(!Array.isArray(c)||c.length!==6||c[0]!==fence.personaId||c[1]!==fence.incarnation||c[2]!==revision||c[3]!==filter||c[4]!==now)throw Error();
      const i=rows.findIndex(e=>e.eventId===c[5]);if(i<0)throw Error();start=i+1;
    }catch{return invalid('cursor');}
  }
  const n=Number.isSafeInteger(limit)?clamp(limit,1,25):10,items=rows.slice(start,start+n),moreLocal=start+items.length<rows.length;
  return {items,nextCursor:moreLocal?JSON.stringify([fence.personaId,fence.incarnation,revision,filter,now,items.at(-1).eventId]):null,hasMore:moreLocal||moreBefore===true,cursorInvalid:false,reason:'ok',needsOlderQuery:!moreLocal&&moreBefore===true};
}

// Migration-only projection: the expiry bounded the old UI view, not the
// authorization granted when the record was committed. Never use this for GET.
export function archivedPublicDynamics(state,{fence,now,sourceUsable,candidatesOnly=false}={}) {
  if(!validPublic(state)||!sameFence(state.fence,fence)||!time(now)||now<state.lastAt) return [];
  const records=new Map();
  for(const record of [...state.history,...state.dynamics]){
    if(record.type!=='dynamic'||record.createdAt>now)continue;
    if(!candidatesOnly && (!usableAll(record.sourceIds,sourceUsable) ||
      !record.sourceIds.length&&!/^dynamic:\d{4}-\d{2}-\d{2}:(?:startup|mood):\d+$/u.test(record.root))) continue;
    records.set(record.id,record);
  }
  return [...records.values()].map(({id,root,body,createdAt,sourceIds})=>({id,root,body,createdAt,sourceIds:[...sourceIds]}));
}
