import { DECAY_HALF_LIVES_MS, RELATION_AXES, RELATION_DEFAULTS } from '../companions/affect-engine.mjs';
import { EMOTION_AXES, activeEmotions, moodLabels, moodSemanticKey, relationLabel, relationSemanticKey } from '../companions/affect-semantics.mjs';

// Circle relationships are directional and kept entirely apart from the private affect ledger.
const HOUR = 3600_000;
export const PEER_RELATION_LIMITS = Object.freeze({ perEvent: 10, plusDay: 24, minusDay: 28, cooldownMs: 20*60_000, recoveryMs: 30*HOUR });
const axes = RELATION_AXES;
const zero = Object.freeze(Object.fromEntries(axes.map(axis => [axis, 0])));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = value => Math.round(value * 10000) / 10000;
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const validPeer = value => validId(value) && value !== 'me';
const kinds = new Set(['like','comment','reply','mediation']);
const hints = {
  ordinary: { zh:'自然回应此刻的公开互动，无需刻意制造波动。', en:'Respond naturally to this public interaction without forcing drama.' },
  frank: { zh:'这次可以直率地吐槽或表达不同看法，不必为了客气掩饰真实感受。', en:'You may tease or disagree frankly instead of hiding how you feel just to be polite.' },
  repair: { zh:'上次有点别扭；可以嘴硬心软，找个台阶缓和，不用突然变得亲密。', en:'Things were awkward last time. You can soften or find a natural way to break the ice without abruptly becoming close.' },
};
const summaries = {
  steady:{zh:'最近相处平稳',en:'Steady lately'},
  warming:{zh:'最近渐有亲近',en:'Growing closer lately'},
  friction:{zh:'最近有些摩擦',en:'Some friction lately'},
  thawing:{zh:'最近有缓和迹象',en:'Starting to thaw'},
};
const dims = row => row ? Object.fromEntries(axes.map(axis => [axis,row[axis]])) : { ...RELATION_DEFAULTS };
const low = relation => relation.affection <= 28 || relation.trust <= 34 || axes.reduce((n,a)=>n+relation[a],0)/3 <= 29;
const tri = row => [row.da,row.di,row.dt];
const safeLocale = lang => String(lang).toLowerCase().startsWith('en') ? 'en' : 'zh';
function eventPulses(raw, applied, mode, kind) {
  const n = axes.reduce((sum, axis) => sum+(applied[axis] ?? 0),0);
  const defaults = n >= 3 ? {warmth:mode==='repair'?0.18:0.10,joy:0.06} : n <= -3 ? {irritation:0.12,sadness:0.07} : {};
  const result = {};
  for (const key of EMOTION_AXES) {
    const rawValue = raw?.[key];
    // A like carries less affect than dialogue. Untrusted model proposals cannot force a strong episode.
    const pulse = Math.max(defaults[key] ?? 0, typeof rawValue === 'number' && Number.isFinite(rawValue) ? clamp(rawValue,0,kind==='like'?0.08:0.22) : 0);
    if(pulse > 0) result[key] = round(pulse);
  }
  return result;
}

export function openPeerRelations({ db, now = Date.now, members = () => [] }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS peer_relations (
      self_id TEXT NOT NULL, target_id TEXT NOT NULL, affection INTEGER NOT NULL CHECK(affection BETWEEN 0 AND 100),
      intimacy INTEGER NOT NULL CHECK(intimacy BETWEEN 0 AND 100), trust INTEGER NOT NULL CHECK(trust BETWEEN 0 AND 100),
      conflict_since INTEGER, repaired_at INTEGER, updated_at INTEGER NOT NULL,
      PRIMARY KEY(self_id,target_id), CHECK(self_id <> target_id)
    );
    CREATE TABLE IF NOT EXISTS peer_relation_events (
      self_id TEXT NOT NULL, target_id TEXT NOT NULL, source_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('like','comment','reply','mediation')),
      created_at INTEGER NOT NULL, da INTEGER NOT NULL CHECK(da BETWEEN -10 AND 10), di INTEGER NOT NULL CHECK(di BETWEEN -10 AND 10),
      dt INTEGER NOT NULL CHECK(dt BETWEEN -10 AND 10), emotion_json TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('repair','frank','ordinary')),
      PRIMARY KEY(self_id,target_id,source_id), CHECK(self_id <> target_id)
    );
    CREATE INDEX IF NOT EXISTS peer_events_by_pair_time ON peer_relation_events(self_id,target_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS peer_events_by_self_time ON peer_relation_events(self_id,created_at DESC);
  `);
  const get = db.prepare('SELECT * FROM peer_relations WHERE self_id=? AND target_id=?');
  const has = db.prepare('SELECT 1 FROM peer_relation_events WHERE self_id=? AND target_id=? AND source_id=?');
  const recent = db.prepare('SELECT * FROM peer_relation_events WHERE self_id=? AND target_id=? AND created_at>=? AND created_at<=? ORDER BY created_at DESC,source_id');
  const pulseRows = db.prepare('SELECT target_id,source_id,kind,created_at,emotion_json,mode,da,di,dt FROM peer_relation_events WHERE self_id=? AND created_at>=? AND created_at<=? ORDER BY created_at DESC,source_id LIMIT 72');
  const latestChange = db.prepare('SELECT created_at,mode,da,di,dt FROM peer_relation_events WHERE self_id=? AND target_id=? AND created_at>=? AND created_at<=? AND (da<>0 OR di<>0 OR dt<>0) ORDER BY created_at DESC,source_id LIMIT 1');
  const saveEvent = db.prepare('INSERT INTO peer_relation_events VALUES (?,?,?,?,?,?,?,?,?,?)');
  const saveState = db.prepare(`INSERT INTO peer_relations VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(self_id,target_id) DO UPDATE SET
    affection=excluded.affection,intimacy=excluded.intimacy,trust=excluded.trust,conflict_since=excluded.conflict_since,
    repaired_at=excluded.repaired_at,updated_at=excluded.updated_at`);
  const forgetEvents = db.prepare('DELETE FROM peer_relation_events WHERE self_id=? OR target_id=?');
  const forgetState = db.prepare('DELETE FROM peer_relations WHERE self_id=? OR target_id=?');

  function memberList(input = members()) {
    return (Array.isArray(input) ? input : []).filter(x => x && validPeer(x.id) && !x.hidden && x.active !== false && !x.deleted);
  }
  const allowedIds = () => new Set(memberList().map(p=>p.id));
  const clock = value => Number.isSafeInteger(value) && value >= 0 ? value : now();

  function assess(selfId,targetId,ownAffect, at=now(), mediation=false) {
    const row = get.get(selfId,targetId), relation = dims(row);
    // Repair is available only after a real persistent conflict or an explicit intervention.
    const unresolved = row?.conflict_since != null && (row.repaired_at == null || row.repaired_at < row.conflict_since);
    const repair = unresolved && (mediation || at-row.conflict_since >= PEER_RELATION_LIMITS.recoveryMs);
    const bored = row && at-row.updated_at >= 48*HOUR;
    const active = activeEmotions(ownAffect?.emotions);
    const mood = moodSemanticKey(ownAffect?.mood,ownAffect?.emotions);
    const prickly = (ownAffect?.mood?.valence ?? 0) <= -.15 || (ownAffect?.emotions?.irritation ?? 0) >= .3;
    const mode = repair ? 'repair' : (prickly || bored || unresolved ? 'frank' : 'ordinary');
    return {mode,hint:{...hints[mode]},relation,mood:{key:mood,labels:moodLabels(mood)},activeEmotions:active};
  }

  function record({selfId,targetId,sourceId,kind,delta,emotion,at,ownAffect} = {}) {
    const eligible = allowedIds();
    if(!validPeer(selfId)||!validPeer(targetId)||selfId===targetId||!validId(sourceId)||!kinds.has(kind)||!eligible.has(selfId)||!eligible.has(targetId)) return {applied:false, reason:'ineligible'};
    const stamp = clock(at);
    // Synchronous and transaction-bound: re-check source/caps under the writer lock.
    db.exec('SAVEPOINT circle_peer_record');
    try {
      if(has.get(selfId,targetId,sourceId)) {
        db.exec('RELEASE circle_peer_record');
        return {applied:false,reason:'duplicate'};
      }
      const row = get.get(selfId,targetId), t = Math.max(stamp,row?.updated_at??stamp);
      const state = dims(row);
      const {mode} = assess(selfId,targetId,ownAffect,t,kind==='mediation');
      const days = recent.all(selfId,targetId,t-24*HOUR,t);
      const appliedDelta = {...zero};
      for(let i=0;i<axes.length;i++) {
        const axis=axes[i], candidate=delta?.[axis];
        let d=typeof candidate==='number'&&Number.isFinite(candidate)? Math.trunc(clamp(candidate,-10,10)):0;
        if(kind==='mediation' && mode!=='repair') d=0;
        else if(mode==='repair') d=Math.max(d,kind==='mediation'?4:3);
        const sign=Math.sign(d);
        if(sign && days.some(ev => ev.kind===kind && Math.sign(tri(ev)[i])===sign && t-ev.created_at<PEER_RELATION_LIMITS.cooldownMs)) d=0;
        const totals=days.reduce(([positive,negative],ev)=>{ const v=tri(ev)[i]; return [positive+Math.max(v,0),negative+Math.max(-v,0)]; },[0,0]);
        d=clamp(d,-Math.max(0,PEER_RELATION_LIMITS.minusDay-totals[1]),Math.max(0,PEER_RELATION_LIMITS.plusDay-totals[0]));
        const next=clamp(state[axis]+d,0,100);
        appliedDelta[axis]=next-state[axis];
        state[axis]=next;
      }
      const moved=axes.some(axis=>appliedDelta[axis]!==0);
      // On an actual cooldown/limit suppression, a repeated proposal also cannot spam emotions.
      const pulses = moved || (kind!=='mediation'&&!days.some(e=>e.kind===kind&&t-e.created_at<PEER_RELATION_LIMITS.cooldownMs)) ? eventPulses(emotion,appliedDelta,mode,kind) : {};
      let conflictSince=row?.conflict_since??null, repairedAt=row?.repaired_at??null;
      if(kind!=='mediation' && axes.some(axis=>appliedDelta[axis]<0) && low(state) && (conflictSince===null || (repairedAt!==null && repairedAt>=conflictSince))) {
        conflictSince=t; repairedAt=null;
      }
      if(mode==='repair' && axes.some(axis=>appliedDelta[axis]>0)) repairedAt=t;
      if(!low(state)) conflictSince=null;
      saveEvent.run(selfId,targetId,sourceId,kind,t,...axes.map(axis=>appliedDelta[axis]),JSON.stringify(pulses),mode);
      saveState.run(selfId,targetId,...axes.map(axis=>state[axis]),conflictSince,repairedAt,t);
      db.exec('RELEASE circle_peer_record');
      return {applied:moved,delta:appliedDelta,mode,emotion:pulses,relation:state};
    } catch(error) { db.exec('ROLLBACK TO circle_peer_record; RELEASE circle_peer_record'); throw error; }
  }

  function observe(selfId, participants, { lang='zh',at=now() }={}) {
    const list=memberList(participants);
    if(!list.some(p=>p.id===selfId)) return [];
    const locale=safeLocale(lang);
    return list.filter(p=>p.id!==selfId).map(p=>{
      const row=get.get(selfId,p.id), relation=dims(row);
      const important=latestChange.get(selfId,p.id,at-72*HOUR,at);
      const trendKey=important?.mode==='repair'?'thawing':row?.conflict_since!=null && (row.repaired_at==null||row.repaired_at<row.conflict_since)?'friction':important&&tri(important).reduce((a,b)=>a+b,0)>0?'warming':important&&tri(important).reduce((a,b)=>a+b,0)<0?'friction':'steady';
      const label=axis=>({zh:relationLabel(axis,relation[axis],'zh'),en:relationLabel(axis,relation[axis],'en')});
      return {
        targetId:p.id, nickname:String(p.nickname??p.displayName??p.name??'').slice(0,100),
        avatar:p.avatar??p.avatarUrl??null,
        ...relation, axes:Object.fromEntries(axes.map(axis=>[axis,{value:relation[axis],key:relationSemanticKey(axis,relation[axis]),label:label(axis)[locale],labels:label(axis)}])),
        trend:{key:trendKey,label:summaries[trendKey][locale],labels:{...summaries[trendKey]},at:important?.created_at??null},
      };
    });
  }

  function overlay(selfId, base, at=now()) {
    if(!base||typeof base!=='object'||!validPeer(selfId)) return base;
    const permitted=allowedIds();
    if(!permitted.has(selfId)) return base;
    const emotions={...base.emotions}; let changed=false;
    const byAxis={};
    for(const event of pulseRows.all(selfId,at-24*HOUR,at)) {
      if(!permitted.has(event.target_id)) continue;
      let raw; try {raw=JSON.parse(event.emotion_json);} catch {continue;}
      const weight=2**(-(at-event.created_at)/DECAY_HALF_LIVES_MS.emotion);
      for(const axis of EMOTION_AXES) {
        const x=raw?.[axis]; if(typeof x!=='number'||!Number.isFinite(x)) continue;
        const contribution=clamp(x,0,.22)*weight;
        if(contribution>=.005) byAxis[axis]=(byAxis[axis]??0)+contribution;
      }
    }
    for(const axis of EMOTION_AXES) if(byAxis[axis]>0) {
      emotions[axis]=round(clamp((emotions[axis]??0)+Math.min(.32,byAxis[axis]),0,1)); changed=true;
    }
    return changed?{...base,emotions}:base;
  }

  function experiences(selfId,{lang='zh',at=now(),limit=3}={}) {
    const eligible=allowedIds(), locale=safeLocale(lang);
    if(!eligible.has(selfId)) return [];
    const cap=clamp(Number.isSafeInteger(limit)?limit:3,1,6);
    return pulseRows.all(selfId,at-7*24*HOUR,at).filter(row=>eligible.has(row.target_id) && (row.da||row.di||row.dt||row.emotion_json!=='{}'))
      .slice(0,cap).map(row=>{
        const score=tri(row).reduce((a,b)=>a+b,0);
        const key=row.mode==='repair'&&score>0?'thawing':score>0?'warming':score<0?'friction':'steady';
        return {targetId:row.target_id,sourceId:row.source_id,kind:row.kind,at:row.created_at,label:summaries[key][locale]};
      });
  }
  function clear(id) {
    if(!validPeer(id)) return;
    db.exec('SAVEPOINT circle_peer_clear');
    try {forgetEvents.run(id,id);forgetState.run(id,id);db.exec('RELEASE circle_peer_clear');}
    catch(error){db.exec('ROLLBACK TO circle_peer_clear; RELEASE circle_peer_clear');throw error;}
  }
  return {observe,assess,record,overlay,experiences,clear};
}
