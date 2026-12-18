import { EMOTION_AXES, activeEmotions, moodBaseKey, moodSemanticKey, moodLabels, relationLabel } from './affect-semantics.mjs';
export { EMOTION_AXES };
import { createHash } from 'node:crypto';

/**
 * Unified D1-D4 Affective Persona Engine (pure, deterministic, side-effect-free).
 *
 * Narrowly adapts verified open-source mechanisms:
 * - FAtiMA-Toolkit (Apache-2.0): per-emotion thresholds, bidirectional mood bias
 *   (fixed: frozen pre-event state + single aggregated mood update).
 * - GAMYGDALA (MIT): nonlinear saturation math & independent mixed-emotion axes.
 * - Affectus OCC (MIT): compact appraisal cues & baseline exponential decay
 *   (fixed: no axis-wide cancellation, no clock-rollback timestamp overwrite).
 * - Become Human (Apache-2.0): 3-axis relationship (affection/intimacy/trust),
 *   per-turn & 24h caps, 6h positive cooldown, decoupled policy stances, and
 *   multi-root cross-day evidenced persona growth with target-value step replay
 *   (fixed: dedup by stable user source root rather than assistantMessageId,
 *   counterfactual proposed-delta replay on delete, monotonic revision).
 */

export const AFFECT_SCHEMA_VERSION = 1;
export const AFFECT_ALGORITHM_VERSION = 'v10.1';

export const RELATION_AXES = Object.freeze(['affection', 'intimacy', 'trust']);

export const RELATION_DEFAULTS = Object.freeze({
  affection: 40,
  intimacy: 20,
  trust: 50,
});

export const RELATION_LIMITS = Object.freeze({
  min: 0,
  max: 100,
  perEventMax: 2,
  dailyPosMax: 6,
  dailyNegMax: -8,
  windowMs: 24 * 60 * 60 * 1000,
  positiveCooldownMs: 6 * 60 * 60 * 1000,
});

export const GROWTH_LIMITS = Object.freeze({
  minDistinctRoots: 3,
  minSpanMs: 24 * 60 * 60 * 1000,
  minConfidence: 0.7,
  maxPerReview: 3,
  maxTraits: 24,
  step: 0.1,
  absCap: 0.6,
  projectedMax: 3,
});

export const DECAY_HALF_LIVES_MS = Object.freeze({
  emotion: 2 * 60 * 60 * 1000, // 2h default emotion half-life
  mood: 12 * 60 * 60 * 1000,   // 12h slow mood inertia
  pruneEpsilon: 0.01,
  clockJumpUncertainMs: 30 * 24 * 60 * 60 * 1000,
  clockRollbackToleranceMs: 60 * 1000,
});

export const ALLOWED_TRAIT_KEYS = new Set([
  'humorPreference',
  'directness',
  'warmthOpenness',
  'playfulness',
  'caution',
  'teasingComfort',
  'expressiveness',
  'patience',
]);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round4 = v => Math.round(v * 10000) / 10000;
const lexicalFingerprint = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 128);

export function emptyEmotions() {
  return { joy: 0, warmth: 0, sadness: 0, selfBlame: 0, irritation: 0, anxiety: 0, shyness: 0 };
}

export function inferBaseline(profile = null) {
  const templateId = profile?.templateId ?? profile?.id ?? '';
  const override = String(profile?.personalityOverride ?? profile?.personality?.zh ?? profile?.personality?.en ?? '').toLowerCase();
  let sensitivity = 0.5, assertiveness = 0.5, warmthBaseline = 0.5;
  if (templateId === 'kaka') { sensitivity = 0.45; assertiveness = 0.65; warmthBaseline = 0.55; }
  else if (templateId === 'maimai') { sensitivity = 0.6; assertiveness = 0.45; warmthBaseline = 0.65; }
  if (/敏感|自责|容易难过|sensitive|self-critical/.test(override)) sensitivity = clamp(sensitivity + 0.25, 0.15, 0.95);
  if (/直率|毒舌|脾气|嘴硬|blunt|direct|sharp/.test(override)) assertiveness = clamp(assertiveness + 0.25, 0.15, 0.95);
  if (/温柔|体贴|温和|gentle|warm/.test(override)) warmthBaseline = clamp(warmthBaseline + 0.2, 0.15, 0.95);
  return {
    moodValence: 0,
    moodArousal: 0.25,
    sensitivity: round4(sensitivity),
    assertiveness: round4(assertiveness),
    warmthBaseline: round4(warmthBaseline),
    recoveryRate: 1.0,
  };
}

export function createBaselineState({
  companionId,
  personaRevision = 1,
  memoryRevision = 0,
  now = Date.now(),
  profile = null,
} = {}) {
  const baseline = inferBaseline(profile);
  return {
    schemaVersion: AFFECT_SCHEMA_VERSION,
    algorithmVersion: AFFECT_ALGORITHM_VERSION,
    companionId,
    personaRevision,
    memoryRevision,
    affectRevision: 0,
    growthRevision: 0,
    policyVersion: 1,
    asOf: Number.isFinite(now) ? now : Date.now(),
    lastEventAt: null,
    clockUncertain: false,
    dirty: false,
    baseline,
    emotions: emptyEmotions(),
    mood: { valence: baseline.moodValence, arousal: baseline.moodArousal },
    relation: { ...RELATION_DEFAULTS },
    traits: {},
    recentChanges: [],
    lastPublicIntention: null,
  };
}

/**
 * Pure read-only lazy decay from `state.asOf` to `now`.
 * Never mutates `state`, never writes `asOf`, and never amplifies on clock rollback.
 */
export function decayState(state, now = Date.now(), { halfLifeEmotionMs = DECAY_HALF_LIVES_MS.emotion, halfLifeMoodMs = DECAY_HALF_LIVES_MS.mood } = {}) {
  const base = state.baseline ?? inferBaseline();
  const asOf = Number.isFinite(state.asOf) ? state.asOf : now;
  const rawDt = now - asOf;
  const clockRollback = rawDt < -DECAY_HALF_LIVES_MS.clockRollbackToleranceMs;
  const extremeJump = rawDt > DECAY_HALF_LIVES_MS.clockJumpUncertainMs;
  const dt = Math.max(0, Math.min(rawDt, DECAY_HALF_LIVES_MS.clockJumpUncertainMs));
  const rate = Number.isFinite(base.recoveryRate) && base.recoveryRate > 0 ? base.recoveryRate : 1.0;

  const emotionFactor = dt === 0 ? 1 : Math.pow(0.5, (dt * rate) / halfLifeEmotionMs);
  const moodFactor = dt === 0 ? 1 : Math.pow(0.5, (dt * rate) / halfLifeMoodMs);

  const emotions = {};
  for (const axis of EMOTION_AXES) {
    const val = Number(state.emotions?.[axis] ?? 0) * emotionFactor;
    emotions[axis] = val < DECAY_HALF_LIVES_MS.pruneEpsilon ? 0 : round4(clamp(val, 0, 1));
  }
  const mVal = base.moodValence + (Number(state.mood?.valence ?? base.moodValence) - base.moodValence) * moodFactor;
  const mAro = base.moodArousal + (Number(state.mood?.arousal ?? base.moodArousal) - base.moodArousal) * moodFactor;

  return {
    ...state,
    emotions,
    mood: {
      valence: round4(clamp(mVal, -1, 1)),
      arousal: round4(clamp(mAro, 0, 1)),
    },
    clockUncertain: Boolean(state.clockUncertain || clockRollback || extremeJump),
  };
}

/**
 * Soft validator for optional Planner `appraisal` payload (Route D cues or Route C direct).
 * NEVER throws; invalid/malformed/irrelevant inputs gracefully degrade to `abstain`.
 */
export function narrowAppraisal(raw, { allowedSources = null, mode = 'appraisal' } = {}) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 'abstain', reason: 'missing_or_invalid_object' };
  }
  if (raw.abstain === true || raw.relevance === 0 || raw.addressedToPersona === false) {
    return { status: 'abstain', reason: 'model_abstained' };
  }
  if (raw.developmentOnly === true || raw.quoted === true || raw.quotedOrFictional === true || raw.hypothetical === true) {
    return { status: 'abstain', reason: 'non_real_stimulus' };
  }

  const resolveAllowed = candidate => {
    if (!candidate || typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    if (!allowedSources || allowedSources.size === 0) return trimmed;
    if (allowedSources instanceof Map) {
      if (allowedSources.has(trimmed)) return allowedSources.get(trimmed);
      if ([...allowedSources.values()].includes(trimmed)) return trimmed;
      return null;
    }
    if (allowedSources instanceof Set) {
      return allowedSources.has(trimmed) ? trimmed : null;
    }
    return null;
  };

  let sourceIds = [];
  if (Array.isArray(raw.sourceIds)) {
    for (const item of raw.sourceIds) {
      const resolved = resolveAllowed(item);
      if (resolved && !sourceIds.includes(resolved)) sourceIds.push(resolved);
    }
    if (!sourceIds.length) return { status: 'abstain', reason: 'unknown_source' };
  } else if (typeof raw.source === 'string' && raw.source.trim()) {
    const resolved = resolveAllowed(raw.source);
    if (!resolved) return { status: 'abstain', reason: 'unknown_source' };
    sourceIds = [resolved];
  } else if (allowedSources && allowedSources.size === 1) {
    const single = allowedSources instanceof Map ? [...allowedSources.values()][0] : [...allowedSources][0];
    if (single) sourceIds = [single];
  } else if (allowedSources && allowedSources.size > 0) {
    return { status: 'abstain', reason: 'unknown_source' };
  }
  const source = sourceIds[0] ?? null;

  const isReg = raw.kind === 'regulation' || raw.kind === 'reappraisal' || (raw.reappraisal && typeof raw.reappraisal === 'object');
  const kind = isReg ? 'regulation' : mode === 'direct' ? 'direct' : 'appraisal';
  const parseScale = v => {
    if (v === undefined || v === null) return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    if (n > 3) return clamp(n, 0, 3) / 3;
    if (n >= 0 && n <= 1 && !Number.isInteger(n)) return round4(n);
    return round4(clamp(n, 0, 3) / 3);
  };

  let relationDelta = null;
  const rawRel = raw.relation ?? raw.relationDelta;
  if (rawRel && typeof rawRel === 'object' && !Array.isArray(rawRel)) {
    const rel = {};
    let hasRel = false;
    for (const axis of RELATION_AXES) {
      if (rawRel[axis] !== undefined && Number.isFinite(Number(rawRel[axis]))) {
        const d = Math.trunc(clamp(Number(rawRel[axis]), -RELATION_LIMITS.perEventMax, RELATION_LIMITS.perEventMax));
        if (d !== 0) { rel[axis] = d; hasRel = true; }
      }
    }
    if (hasRel) relationDelta = rel;
  }

  const stance = ['agree', 'negotiate', 'decline'].includes(raw.stance) ? raw.stance : null;
  const publicIntention = typeof raw.publicIntention === 'string' && raw.publicIntention.trim()
    ? raw.publicIntention.trim().slice(0, 120) : null;

  if (kind === 'regulation') {
    const repairRaw = raw.reappraisal?.factor ?? raw.repairability ?? raw.repair ?? 2;
    const repair = parseScale(repairRaw) ?? 0.5;
    const rawTarget = raw.targetRoot ?? raw.targetSource;
    const targetRoot = typeof rawTarget === 'string' ? (resolveAllowed(rawTarget) ?? rawTarget.trim()) : null;
    return {
      status: 'validated',
      kind: 'regulation',
      source,
      sourceIds,
      targetRoot,
      repair: round4(clamp(repair, 0, 1)),
      publicIntention,
    };
  }

  if (kind === 'direct' || (raw.emotions && typeof raw.emotions === 'object' && !Array.isArray(raw.emotions))) {
    const emotions = {};
    let any = false;
    const srcObj = raw.emotions && typeof raw.emotions === 'object' ? raw.emotions : raw;
    for (const axis of EMOTION_AXES) {
      const scaled = parseScale(srcObj[axis]);
      if (scaled !== null && scaled > 0) { emotions[axis] = scaled; any = true; }
    }
    if (!any && !relationDelta && !publicIntention) return { status: 'abstain', reason: 'empty_direct_proposal' };
    return {
      status: 'validated',
      kind: 'direct',
      source,
      sourceIds,
      emotions,
      relationDelta,
      stance,
      publicIntention,
      lexicalKey: lexicalFingerprint(raw.topic ?? raw.cueText ?? ''),
    };
  }

  // Route D: multi-attribution situational appraisal cues (omitted = unknown, NOT 0)
  const cueSrc = raw.cues && typeof raw.cues === 'object' && !Array.isArray(raw.cues) ? raw.cues : raw;
  const cues = {
    selfFault: parseScale(cueSrc.selfFault ?? cueSrc.blameSelf ?? cueSrc.self),
    harshness: parseScale(cueSrc.harshness ?? cueSrc.unfairness ?? cueSrc.harsh),
    loss: parseScale(cueSrc.loss),
    warmth: parseScale(cueSrc.warmth ?? cueSrc.warm),
    uncertainty: parseScale(cueSrc.uncertainty ?? cueSrc.worry ?? cueSrc.uncertain),
    joy: parseScale(cueSrc.joy ?? cueSrc.praise),
    shyness: parseScale(cueSrc.shyness ?? cueSrc.bashful ?? cueSrc.affectionateTease),
  };
  const anyCue = Object.values(cues).some(v => v !== null && v > 0);
  if (!anyCue && !relationDelta && !publicIntention) return { status: 'abstain', reason: 'empty_appraisal' };
  return {
    status: 'validated',
    kind: 'appraisal',
    source,
    sourceIds,
    cues,
    relationDelta,
    stance,
    publicIntention,
    lexicalKey: lexicalFingerprint(raw.topic ?? raw.cueText ?? ''),
  };
}

function computeAppraisalPulses(cues, state) {
  const base = state.baseline ?? inferBaseline();
  const traits = state.traits ?? {};
  const k = clamp(base.sensitivity + Number(traits.caution ?? 0) * 0.25, 0.05, 0.98);
  const a = clamp(base.assertiveness + Number(traits.directness ?? 0) * 0.25, 0.05, 0.98);
  const wBase = clamp(base.warmthBaseline + Number(traits.warmthOpenness ?? 0) * 0.25, 0.05, 0.98);
  const F = clamp((state.relation?.affection ?? RELATION_DEFAULTS.affection) / 100, 0, 1);
  const I = clamp((state.relation?.intimacy ?? RELATION_DEFAULTS.intimacy) / 100, 0, 1);
  const R = clamp((state.relation?.trust ?? RELATION_DEFAULTS.trust) / 100, 0, 1);
  const negMoodBias = Math.max(0, -(state.mood?.valence ?? 0));
  const posMoodBias = Math.max(0, state.mood?.valence ?? 0);

  const self = cues.selfFault ?? 0;
  const harsh = cues.harshness ?? 0;
  const loss = cues.loss ?? 0;
  const warm = cues.warmth ?? 0;
  const uncertain = cues.uncertainty ?? 0;
  const joyCue = cues.joy ?? 0;
  const shyCue = cues.shyness ?? 0;

  return {
    selfBlame: self > 0 ? round4(clamp(self * (0.35 + 0.45 * k + 0.20 * negMoodBias), 0, 1)) : 0,
    irritation: harsh > 0 ? round4(clamp(harsh * (0.30 + 0.50 * a + 0.20 * (1 - R)), 0, 1)) : 0,
    sadness: loss > 0 ? round4(clamp(loss * (0.35 + 0.35 * k + 0.30 * I) + 0.15 * negMoodBias * loss, 0, 1)) : 0,
    warmth: warm > 0 ? round4(clamp(warm * (0.45 + 0.25 * F + 0.15 * wBase + 0.15 * posMoodBias), 0, 1)) : 0,
    anxiety: uncertain > 0 ? round4(clamp(uncertain * (0.40 + 0.30 * k + 0.30 * (1 - R)), 0, 1)) : 0,
    joy: joyCue > 0 ? round4(clamp(joyCue * (0.50 + 0.25 * posMoodBias + 0.25 * F), 0, 1)) : 0,
    shyness: shyCue > 0 ? round4(clamp(shyCue * (0.45 + 0.35 * (1 - I) + 0.20 * k), 0, 1)) : 0,
  };
}

function applyRelationProposal(relation, proposedDelta, observedAt, lexicalKey, priorEvents = []) {
  if (!proposedDelta) return { relation: { ...relation }, appliedDelta: null };
  const windowStart = observedAt - RELATION_LIMITS.windowMs;
  const cooldownStart = observedAt - RELATION_LIMITS.positiveCooldownMs;
  const dailyPos = { affection: 0, intimacy: 0, trust: 0 };
  const dailyNeg = { affection: 0, intimacy: 0, trust: 0 };
  const recentPositiveLexical = new Set();

  for (const ev of priorEvents) {
    if (ev.status !== 'active') continue;
    const at = ev.observedAt ?? 0;
    const eff = ev.appliedRelationDelta;
    if (!eff) continue;
    if (at >= windowStart && at <= observedAt) {
      for (const axis of RELATION_AXES) {
        const v = Number(eff[axis] ?? 0);
        if (v > 0) dailyPos[axis] += v;
        else if (v < 0) dailyNeg[axis] += v;
      }
    }
    if (lexicalKey && at >= cooldownStart && at <= observedAt && ev.lexicalKey === lexicalKey) {
      for (const axis of RELATION_AXES) {
        if (Number(eff[axis] ?? 0) > 0) recentPositiveLexical.add(axis);
      }
    }
  }

  const next = { ...relation };
  const applied = { affection: 0, intimacy: 0, trust: 0 };
  for (const axis of RELATION_AXES) {
    let d = Math.trunc(clamp(Number(proposedDelta[axis] ?? 0), -RELATION_LIMITS.perEventMax, RELATION_LIMITS.perEventMax));
    if (d === 0) continue;
    if (d > 0) {
      if (recentPositiveLexical.has(axis)) d = 0;
      else d = Math.min(d, Math.max(0, RELATION_LIMITS.dailyPosMax - dailyPos[axis]));
    } else {
      d = Math.max(d, Math.min(0, RELATION_LIMITS.dailyNegMax - dailyNeg[axis]));
    }
    const clampedNext = clamp(next[axis] + d, RELATION_LIMITS.min, RELATION_LIMITS.max);
    applied[axis] = clampedNext - next[axis];
    next[axis] = clampedNext;
  }
  return { relation: next, appliedDelta: applied };
}

/**
 * Deterministically folds one validated event into `state`.
 * Pre-event state is decayed & frozen before computing all emotion pulses and
 * the single aggregated mood delta (eliminating sequential update bias).
 */
export function foldAffectEvent(state, event, { priorEvents = [] } = {}) {
  const observedAt = Number.isFinite(event.observedAt) ? event.observedAt : Date.now();
  const effectiveNow = Math.max(observedAt, state.asOf ?? observedAt);
  const pre = decayState(state, effectiveNow);
  const proposal = event.proposal ?? {};
  const nextEmotions = { ...pre.emotions };
  let nextMood = { ...pre.mood };
  let nextRelation = { ...pre.relation };
  let appliedRelationDelta = null;
  let pulses = null;
  let changeLabel = null;

  if (proposal.kind === 'regulation') {
    const factor = 1 - 0.25 * clamp(Number(proposal.repair ?? 0.5), 0, 1);
    for (const axis of ['irritation', 'sadness', 'anxiety', 'selfBlame']) {
      if (nextEmotions[axis] > 0) {
        nextEmotions[axis] = round4(Math.max(DECAY_HALF_LIVES_MS.pruneEpsilon, nextEmotions[axis] * factor));
      }
    }
    changeLabel = 'cognitive_reappraisal';
  } else if (proposal.kind === 'appraisal' || proposal.kind === 'direct') {
    pulses = proposal.kind === 'direct'
      ? Object.fromEntries(EMOTION_AXES.map(axis => [axis, round4(clamp(Number(proposal.emotions?.[axis] ?? 0), 0, 1))]))
      : computeAppraisalPulses(proposal.cues ?? {}, pre);

    // Independent bounded saturation per axis (mixed emotions never cancel each other).
    for (const axis of EMOTION_AXES) {
      const p = pulses[axis] ?? 0;
      if (p > 0) {
        nextEmotions[axis] = round4(clamp(pre.emotions[axis] + p * (1 - pre.emotions[axis]), 0, 1));
      }
    }

    // Single aggregated bounded mood delta computed once from this event's pulses.
    const posSum = (pulses.joy ?? 0) + (pulses.warmth ?? 0);
    const negSum = (pulses.selfBlame ?? 0) + (pulses.irritation ?? 0) + (pulses.sadness ?? 0) + (pulses.anxiety ?? 0);
    // Historical ledgers keep their recorded algorithm when replayed; new events
    // use equal valence gain, including a quieter arousal pulse for grief/remorse.
    const legacy = event.algorithmVersion === 'v9.1';
    const netSignal = clamp(posSum - (legacy ? 0.25 : 1) * negSum, -1, 1);
    const activePulse = 0.35 * (pulses.irritation + pulses.anxiety + pulses.joy + pulses.shyness);
    const quietPulse = legacy ? 0 : 0.16 * (pulses.sadness + pulses.selfBlame);
    const arousalPulse = clamp(activePulse + quietPulse, 0, 0.5);
    nextMood = {
      valence: round4(clamp(pre.mood.valence + (legacy ? 0.12 : 0.16) * netSignal, -1, 1)),
      arousal: round4(clamp(pre.mood.arousal + arousalPulse * (1 - pre.mood.arousal), 0, 1)),
    };

    if (proposal.relationDelta && !proposal.developmentOnly) {
      const rel = applyRelationProposal(pre.relation, proposal.relationDelta, observedAt, proposal.lexicalKey, priorEvents);
      nextRelation = rel.relation;
      appliedRelationDelta = rel.appliedDelta;
    }

    const dominant = EMOTION_AXES.map(axis => [axis, pulses[axis] ?? 0]).sort((a, b) => b[1] - a[1])[0];
    if (dominant && dominant[1] > 0) changeLabel = `emotion:${dominant[0]}`;
  } else if (proposal.kind === 'relation_receipt' && proposal.relationDelta && !proposal.developmentOnly) {
    const rel = applyRelationProposal(pre.relation, proposal.relationDelta, observedAt, proposal.lexicalKey, priorEvents);
    nextRelation = rel.relation;
    appliedRelationDelta = rel.appliedDelta;
    changeLabel = 'relation_update';
  }

  const recentChanges = [...(state.recentChanges ?? [])];
  if (changeLabel) {
    recentChanges.push({ kind: proposal.kind ?? 'appraisal', at: observedAt, publicLabel: changeLabel });
  }
  const lastPublicIntention = proposal.publicIntention
    ? { summary: proposal.publicIntention, createdAt: observedAt, expiresAt: observedAt + 30 * 60 * 1000, kind: 'role-intention' }
    : state.lastPublicIntention ?? null;

  const nextState = {
    ...pre,
    algorithmVersion: event.algorithmVersion ?? AFFECT_ALGORITHM_VERSION,
    asOf: effectiveNow,
    lastEventAt: Math.max(state.lastEventAt ?? 0, observedAt),
    affectRevision: (state.affectRevision ?? 0) + 1,
    dirty: false,
    emotions: nextEmotions,
    mood: nextMood,
    relation: nextRelation,
    recentChanges: recentChanges.slice(-10),
    lastPublicIntention,
  };

  return {
    state: nextState,
    audit: {
      pulses,
      appliedRelationDelta,
      moodBefore: pre.mood,
      moodAfter: nextMood,
    },
  };
}

/**
 * Validates and replays long-term evidenced persona growth changes (D4).
 * Replays target values with bounded step (0.1) and abs cap (0.6) so reverting
 * a single change keeps all other independent tendencies consistent.
 */
export function validateGrowthProposal(proposal, { existingUsedRoots = new Set(), rootTimestamps = null, currentTraits = {}, now = Date.now() } = {}) {
  if (!proposal || typeof proposal !== 'object') return { valid: false, reason: 'invalid_object' };
  const items = Array.isArray(proposal.changes) ? proposal.changes : [];
  if (!items.length || items.length > GROWTH_LIMITS.maxPerReview) return { valid: false, reason: 'invalid_count' };
  const validated = [];
  for (const item of items) {
    if (!item || !ALLOWED_TRAIT_KEYS.has(item.traitKey)) continue;
    const confidence = Number(item.confidence ?? 0);
    if (!Number.isFinite(confidence) || confidence < GROWTH_LIMITS.minConfidence) continue;
    const rawRoots = Array.isArray(item.sourceRoots) ? item.sourceRoots : [];
    const rawTimes = Array.isArray(item.sourceTimes) ? item.sourceTimes : [];
    const seen = new Set();
    const freshRoots = [];
    const freshTimes = [];
    for (let i = 0; i < rawRoots.length; i++) {
      const r = rawRoots[i];
      if (typeof r !== 'string' || !r.trim() || seen.has(r)) continue;
      seen.add(r);
      if (existingUsedRoots.has(r)) continue;
      const authoritativeAt = rootTimestamps instanceof Map ? rootTimestamps.get(r) : undefined;
      if (rootTimestamps instanceof Map && !Number.isFinite(authoritativeAt)) continue;
      const t = Number.isFinite(authoritativeAt) ? authoritativeAt : Number(rawTimes[i]);
      freshRoots.push(r);
      if (Number.isFinite(t)) freshTimes.push(t);
    }
    if (freshRoots.length < GROWTH_LIMITS.minDistinctRoots) continue;
    if (freshTimes.length < GROWTH_LIMITS.minDistinctRoots) continue;
    freshTimes.sort((a, b) => a - b);
    const spanMs = freshTimes.at(-1) - freshTimes[0];
    if (!Number.isFinite(spanMs) || spanMs < GROWTH_LIMITS.minSpanMs) continue;
    const targetRaw = Number(item.targetValue);
    if (!Number.isFinite(targetRaw)) continue;
    const prev = Number(currentTraits[item.traitKey] ?? 0);
    const desired = clamp(targetRaw, -GROWTH_LIMITS.absCap, GROWTH_LIMITS.absCap);
    const stepDelta = clamp(desired - prev, -GROWTH_LIMITS.step, GROWTH_LIMITS.step);
    if (Math.abs(stepDelta) < 0.01) continue;
    const nextValue = round4(clamp(prev + stepDelta, -GROWTH_LIMITS.absCap, GROWTH_LIMITS.absCap));
    const latestEvidenceAt = freshTimes.at(-1);
    validated.push({
      traitKey: item.traitKey,
      previousValue: round4(prev),
      targetValue: nextValue,
      delta: round4(nextValue - prev),
      sourceRoots: freshRoots.slice(0, 12),
      shortLabel: typeof item.shortLabel === 'string' && item.shortLabel.trim() ? item.shortLabel.trim().slice(0, 64) : item.traitKey,
      createdAt: now,
      effectiveAt: Math.max(now, latestEvidenceAt),
    });
  }
  if (!validated.length) return { valid: false, reason: 'no_qualified_changes' };
  return { valid: true, changes: validated };
}

export function replayGrowthTraits(activeGrowthChanges = []) {
  const traits = {};
  for (const change of activeGrowthChanges) {
    if (change.status !== 'active' || !ALLOWED_TRAIT_KEYS.has(change.traitKey)) continue;
    const prev = Number(traits[change.traitKey] ?? 0);
    const desired = clamp(Number(change.targetValue ?? 0), -GROWTH_LIMITS.absCap, GROWTH_LIMITS.absCap);
    const stepDelta = clamp(desired - prev, -GROWTH_LIMITS.step, GROWTH_LIMITS.step);
    const next = round4(clamp(prev + stepDelta, -GROWTH_LIMITS.absCap, GROWTH_LIMITS.absCap));
    if (Math.abs(next) < 0.005) delete traits[change.traitKey];
    else traits[change.traitKey] = next;
  }
  return traits;
}

/**
 * Full counterfactual replay from baseline over ordered active events and
 * active growth changes. Applies each growth change chronologically at its
 * effectiveAt/createdAt so later growth never retroactively alters earlier
 * emotional reactions, while re-evaluating saturation, caps, and cooldowns.
 */
export function replayAffectEvents(baselineState, orderedEvents = [], activeGrowthChanges = []) {
  const sortedGrowth = (activeGrowthChanges ?? [])
    .filter(g => g && g.status === 'active' && ALLOWED_TRAIT_KEYS.has(g.traitKey))
    .slice()
    .sort((a, b) => {
      const ta = Number(a.effectiveAt ?? a.createdAt ?? 0);
      const tb = Number(b.effectiveAt ?? b.createdAt ?? 0);
      if (ta !== tb) return ta - tb;
      const ida = String(a.changeId ?? '');
      const idb = String(b.changeId ?? '');
      return ida < idb ? -1 : ida > idb ? 1 : 0;
    });

  let state = {
    ...structuredClone(baselineState),
    emotions: emptyEmotions(),
    mood: { valence: baselineState.baseline.moodValence, arousal: baselineState.baseline.moodArousal },
    relation: { ...RELATION_DEFAULTS },
    traits: {},
    recentChanges: [],
    lastPublicIntention: null,
    lastEventAt: null,
    asOf: orderedEvents[0]?.observedAt ?? baselineState.asOf ?? Date.now(),
    dirty: false,
  };
  let gIdx = 0;
  const appliedGrowth = [];
  const appliedHistory = [];
  for (const ev of orderedEvents) {
    if (ev.status !== 'active') continue;
    while (gIdx < sortedGrowth.length && Number(sortedGrowth[gIdx].effectiveAt ?? sortedGrowth[gIdx].createdAt ?? 0) <= ev.observedAt) {
      appliedGrowth.push(sortedGrowth[gIdx++]);
      state.traits = replayGrowthTraits(appliedGrowth);
    }
    const { state: next, audit } = foldAffectEvent(state, ev, { priorEvents: appliedHistory });
    state = next;
    appliedHistory.push({
      status: 'active',
      observedAt: ev.observedAt,
      lexicalKey: ev.proposal?.lexicalKey ?? '',
      appliedRelationDelta: audit.appliedRelationDelta,
    });
  }
  state.traits = replayGrowthTraits(sortedGrowth);
  return state;
}

const TRAIT_LABELS = Object.freeze({
  zh: { humorPreference: '幽默倾向', directness: '直率程度', warmthOpenness: '亲近坦然度', playfulness: '调侃玩心', caution: '谨慎程度', teasingComfort: '玩笑接受度', expressiveness: '表达活跃度', patience: '耐心程度' },
  en: { humorPreference: 'humor preference', directness: 'directness', warmthOpenness: 'warmth openness', playfulness: 'playfulness', caution: 'caution', teasingComfort: 'teasing comfort', expressiveness: 'expressiveness', patience: 'patience' },
});

export function topActiveEmotions(emotions = {}, limit = 3) {
  return activeEmotions(emotions).slice(0, limit).map(({ key, strength }) => ({ key, strength }));
}

/**
 * Compact, bounded prompt projection for Planner / Replyer (~100-200 tokens).
 */
export function formatAffectPrompt(decayedState, { locale = 'zh', role = 'replyer', includeBaseline = false } = {}) {
  if (!decayedState || decayedState.dirty) return '';
  const hasRecordedActivity = (decayedState.affectRevision ?? 0) > 0
    || (decayedState.growthRevision ?? 0) > 0
    || Boolean(decayedState.lastEventAt);
  if (!includeBaseline && !hasRecordedActivity) return '';
  const lang = /^en(?:-|$)/i.test(locale) ? 'en' : 'zh';
  const en = lang === 'en';
  const { mood, emotions, relation = RELATION_DEFAULTS, traits = {} } = decayedState;
  const active = activeEmotions(emotions, lang).slice(0, 3);
  const baseKey = moodBaseKey(mood), tone = moodLabels(baseKey)[lang];
  const mixed = moodSemanticKey(mood, emotions) === 'reflective_mixed';
  const sign = key => key === 'joy' || key === 'warmth' ? 1 : key === 'shyness' ? 0 : -1;
  const valence = baseKey === 'neutral' ? 0 : Math.sign(mood.valence);
  const directional = active.find(e => sign(e.key) !== 0);
  const contrast = directional && valence * sign(directional.key) < 0;
  const feeling = active.map(e => e.label).join(en ? ', ' : '、');
  const current = !active.length ? '' : en ? (contrast ? ', but right now you feel ' : ', and right now you feel ') + feeling
    : (contrast ? '，但眼下这轮互动让你' : '，此刻你也感到') + feeling;
  const mixedText = !mixed ? '' : en ? '; these mixed feelings coexist' : '，几种感受并存，思绪交织';
  const r = RELATION_AXES.map(axis => relationLabel(axis, relation[axis], lang));
  const habits = Object.entries(traits)
    .filter(([key,v]) => ALLOWED_TRAIT_KEYS.has(key) && Number.isFinite(v) && Math.abs(v) >= 0.05)
    .sort((a,b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0,GROWTH_LIMITS.projectedMax)
    .map(([key,v]) => {
      const marked = Math.abs(v) >= 0.3;
      return en ? TRAIT_LABELS.en[key] + (marked ? ' noticeably ' : ' slightly ') + (v > 0 ? 'stronger' : 'weaker')
        : TRAIT_LABELS.zh[key] + (marked ? '明显' : '略有') + (v > 0 ? '增强' : '减弱');
    });
  const lines = [en
    ? '[Current Persona State] Your recent mood has been ' + tone + current + mixedText + '. Affection: ' + r[0] + '; closeness: ' + r[1] + '; trust: ' + r[2] + '.'
    : '【当前人格状态】近期整体心境' + tone + current + mixedText + '。对用户的好感：' + r[0] + '；亲密：' + r[1] + '；信任：' + r[2] + '。'];
  if (habits.length) lines.push(en ? 'Habits: ' + habits.join('; ') + '.' : '长期习惯：' + habits.join('、') + '。');
  if (role === 'replyer') lines.push(en
    ? 'Mild emotions color your inner feelings; moderate ones shape your words and expression. Strong emotions may change what you do: you might set aside your usual reserve to open up, push back, or express attachment. Never claim a tool succeeded when it did not. Preserve confirmed tasks, reminders and life receipts, and respect do-not-disturb and stop controls.'
    : '轻度情绪影响内心感受；中度情绪影响语言与神态；强烈情绪可能主动改变行为，例如放下平时的克制，主动袒露心声、反驳或表达依恋。不得假称已完成工具操作，不得损害已确认的任务、提醒或生活回执，遵守免打扰与停止控制。');
  return lines.join('\n');
}

export function eventFingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
}
