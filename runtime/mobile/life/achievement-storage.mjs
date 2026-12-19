import { id, int, list, shape, str, bool, date, zone, timestamp, lifeError } from './contract.mjs';

export const WISH_TIERS = Object.freeze(['weekly_small','weekly_big','monthly_major']);
const PHASES = ['pending','running','bound','failed','empty_pool'];
const MAX = Number.MAX_SAFE_INTEGER;
const invalid = () => { throw lifeError('LIFE_INVALID_ACHIEVEMENT'); };
const safeKey = x => typeof x === 'string' && /^\d{4}-(?:W(?:0[1-9]|[1-4][0-9]|5[0-3])|(?:0[1-9]|1[0-2]))$/.test(x) ? x : invalid();
const checkSlotId = x => typeof x === 'string' && /^\d{4}-(?:W\d{2}-(?:small|big)|\d{2}-lv(?:2|4|6|8|10))$/.test(x) ? x : invalid();
const enumValue = (x, values) => values.includes(x) ? x : invalid();
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;

export const emptyAchievementState = () => ({version:1,wishes:[],cycles:[],slots:[],badges:[]});
export const normalizeWishText = value => {
  const s=str(value,600,true);
  if ([...s].length>300) invalid();
  return s;
};
export function normalizeWishIcon(value) {
  return str(value,64);
}
export function normalizeAchievementPartner(value) {
  if (value===null) return null;
  shape(value,['id','nickname','avatar']);
  if(typeof value.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value.id))invalid();
  return {id:value.id,nickname:str(value.nickname,120),avatar:value.avatar===null?null:str(value.avatar,512)};
}

const TABLES = Object.freeze({
  wishes:{table:'life_wish_pool',key:r=>r.id},
  cycles:{table:'life_achievement_cycles',key:r=>r.key},
  slots:{table:'life_achievement_gifts',key:r=>r.id},
  badges:{table:'life_achievement_badges',key:r=>r.cycleKey+'-'+r.level}
});
const domainKey = (sample,key) => (sample?'sample:':'live:')+key;
export function migrateAchievementStorage(db) {
  for (const {table} of Object.values(TABLES)) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (key TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL)`);
  }
}
export function readAchievementStorage(db) {
  const result=emptyAchievementState();
  for (const [key,{table}] of Object.entries(TABLES)) {
    result[key]=db.prepare(`SELECT json FROM ${table} ORDER BY key`).all().map(row=>JSON.parse(row.json));
  }
  return result;
}
export function writeAchievementStorage(db,value) {
  if (!value) return;
  for (const [key,{table,key:rowKey}] of Object.entries(TABLES)) {
    const rows=value[key].map(row=>[domainKey(row.sample,rowKey(row)),JSON.stringify(row)]);
    const existing=new Map(db.prepare(`SELECT key,json FROM ${table}`).all().map(row=>[row.key,row.json]));
    const write=db.prepare(`INSERT INTO ${table} (key,json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json`);
    for (const [key,json] of rows) {
      if (existing.get(key)!==json) write.run(key,json);
      existing.delete(key);
    }
    if (existing.size) {
      const remove=db.prepare(`DELETE FROM ${table} WHERE key=?`);
      for (const key of existing.keys()) remove.run(key);
    }
  }
}

function domain(input,expected) {
  const sample=bool(input);
  if (expected!==undefined&&sample!==expected) invalid();
  return sample;
}
function normalizeWish(r,sample) {
  shape(r,['id','title','icon','tier','description','disabled','created_at','updated_at','sample']);
  const created_at=timestamp(r.created_at),updated_at=timestamp(r.updated_at);
  if (created_at>updated_at) invalid();
  return {id:id(r.id),title:str(r.title,120),icon:normalizeWishIcon(r.icon),tier:enumValue(r.tier,WISH_TIERS),
    description:normalizeWishText(r.description),disabled:bool(r.disabled),created_at,updated_at,sample:domain(r.sample,sample)};
}
function normalizeCycle(r,sample) {
  shape(r,['key','kind','startDay','endDay','zone','thresholds','partners','closed','sample']);
  const kind=enumValue(r.kind,['week','month']),key=safeKey(r.key),startDay=date(r.startDay),endDay=date(r.endDay);
  const distance=(Date.parse(endDay)-Date.parse(startDay))/86_400_000;
  const start=new Date(startDay+'T00:00:00Z'), year=start.getUTCFullYear(), month=start.getUTCMonth();
  if (kind==='week') {
    if (start.getUTCDay()!==1||distance!==6) invalid();
    start.setUTCDate(start.getUTCDate()+3);
    const isoYear=start.getUTCFullYear(), isoWeek=Math.ceil(((+start-Date.UTC(isoYear,0,1))/86_400_000+1)/7);
    if(key!==String(isoYear).padStart(4,'0')+'-W'+String(isoWeek).padStart(2,'0'))invalid();
  } else {
    if(startDay!==key+'-01'||endDay!==new Date(Date.UTC(year,month+1,0)).toISOString().slice(0,10))invalid();
  }
  const expected=kind==='week'?2:10;
  const thresholds=list(r.thresholds,expected).map(t=>int(t,0,MAX));
  if (thresholds.length!==expected || thresholds.some((t,i)=>i>0&&t<=thresholds[i-1])) invalid();
  if (kind==='week' ? thresholds[0]<3||thresholds[1]<thresholds[0]+2 :
    thresholds[0]!==0||thresholds.at(-1)<900||thresholds.some(t=>t%50!==0)) invalid();
  const n=kind==='week'?1:5;
  const partners=list(r.partners,n).map(normalizeAchievementPartner);
  if(partners.length!==n) invalid();
  let closed=null;
  if(r.closed!==null){
    shape(r.closed,['progress','at']);
    closed={progress:int(r.closed.progress,0,MAX),at:timestamp(r.closed.at)};
  }
  return {key,kind,startDay,endDay,zone:zone(r.zone),thresholds,partners,closed,sample:domain(r.sample,sample)};
}
function normalizeSlot(r,sample) {
  shape(r,['id','cycleKey','tier','threshold','level','partner','phase','attempt','binding','claimed','sample']);
  const phase=enumValue(r.phase,PHASES),partner=normalizeAchievementPartner(r.partner);
  if(phase==='running')invalid();
  let binding=null,claimed=null;
  if(r.binding!==null) {
    shape(r.binding,['wishId','wishTitle','wishIcon','wishDescription','teaserQuote','revealMessage','fulfillment']);
    const b=r.binding;
    binding={wishId:id(b.wishId),wishTitle:str(b.wishTitle,120),wishIcon:normalizeWishIcon(b.wishIcon),
      wishDescription:normalizeWishText(b.wishDescription),teaserQuote:str(b.teaserQuote,180,true),
      revealMessage:str(b.revealMessage,600,true),fulfillment:enumValue(b.fulfillment,['self','companion'])};
  }
  if(r.claimed!==null){
    shape(r.claimed,['kind','points','xp','at','day']);
    if(r.claimed.kind!=='achievement_gift'||r.claimed.points!==0||r.claimed.xp!==0)invalid();
    claimed={kind:'achievement_gift',points:0,xp:0,at:timestamp(r.claimed.at),day:date(r.claimed.day)};
  }
  if ((phase==='bound')!==(binding!==null)||binding&&!partner||claimed&&!binding) invalid();
  return {id:checkSlotId(r.id),cycleKey:safeKey(r.cycleKey),tier:enumValue(r.tier,WISH_TIERS),
    threshold:int(r.threshold,1,MAX),level:r.level===null?null:enumValue(r.level,[2,4,6,8,10]),
    partner,phase,attempt:int(r.attempt,0,MAX),binding,claimed,sample:domain(r.sample,sample)};
}
function normalizeBadge(r,sample) {
  shape(r,['cycleKey','level','at','sample']);
  return {cycleKey:safeKey(r.cycleKey),level:int(r.level,1,10),at:timestamp(r.at),sample:domain(r.sample,sample)};
}
function uniqueRows(rows,key) {
  const keys=new Set();
  for (const row of rows) {
    const k=domainKey(row.sample,key(row));
    if (keys.has(k)) invalid();
    keys.add(k);
  }
  return rows.sort((a,b)=>cmp(domainKey(a.sample,key(a)),domainKey(b.sample,key(b))));
}

export function normalizeAchievementSnapshot(value,{sample}={}) {
  shape(value,['version','wishes','cycles','slots','badges']);
  if(value.version!==1) invalid();
  const wishes=uniqueRows(list(value.wishes,10000).map(r=>normalizeWish(r,sample)),TABLES.wishes.key);
  const cycles=uniqueRows(list(value.cycles,16000).map(r=>normalizeCycle(r,sample)),TABLES.cycles.key);
  const slots=uniqueRows(list(value.slots,32000).map(r=>normalizeSlot(r,sample)),TABLES.slots.key);
  const badges=uniqueRows(list(value.badges,32000).map(r=>normalizeBadge(r,sample)),TABLES.badges.key);
  const cycleByKey=new Map(cycles.map(c=>[domainKey(c.sample,c.key),c]));
  const wishesByKey=new Set(wishes.map(w=>domainKey(w.sample,w.id)));
  const count=new Map();
  for (const slot of slots) {
    const key=domainKey(slot.sample,slot.cycleKey),cycle=cycleByKey.get(key);
    if(!cycle||slot.binding&&!wishesByKey.has(domainKey(slot.sample,slot.binding.wishId))) invalid();
    const isWeek=cycle.kind==='week';
    const index=isWeek?['weekly_small','weekly_big'].indexOf(slot.tier):[2,4,6,8,10].indexOf(slot.level);
    if(index<0||(isWeek?slot.level!==null:slot.tier!=='monthly_major')) invalid();
    const suffix=isWeek?(index===0?'-small':'-big'):'-lv'+slot.level;
    if(slot.id!==cycle.key+suffix || slot.threshold!==cycle.thresholds[isWeek?index:slot.level-1] ||
      JSON.stringify(slot.partner)!==JSON.stringify(cycle.partners[isWeek?0:index])) invalid();
    count.set(key,(count.get(key)??0)+1);
  }
  if(cycles.some(c=>count.get(domainKey(c.sample,c.key))!==(c.kind==='week'?2:5)))invalid();
  for(const b of badges)if(cycleByKey.get(domainKey(b.sample,b.cycleKey))?.kind!=='month')invalid();
  return {version:1,wishes,cycles,slots,badges};
}

export function achievementSnapshot(state,sample=state.plan?.sample??false) {
  const value=state.achievements??emptyAchievementState();
  const scoped=emptyAchievementState();
  for (const key of Object.keys(TABLES)) {
    // In-flight jobs are not resumed from backups, and carry no binding yet.
    scoped[key]=value[key].filter(r=>r.sample===sample).map(r=>key==='slots'&&r.phase==='running'?{...r,phase:'failed'}:r);
  }
  return normalizeAchievementSnapshot(scoped,{sample});
}
export function restoreAchievementSnapshot(state,value,sample=state.plan?.sample??false) {
  const restored=normalizeAchievementSnapshot(value,{sample});
  const current=state.achievements??emptyAchievementState();
  for (const key of Object.keys(TABLES)) current[key]=[...current[key].filter(r=>r.sample!==sample),...restored[key]];
  state.achievements=current;
}
