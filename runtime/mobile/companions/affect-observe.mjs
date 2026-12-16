import {
  AFFECT_SCHEMA_VERSION,
  EMOTION_AXES,
  RELATION_AXES,
  RELATION_LIMITS,
  GROWTH_LIMITS,
  decayState,
} from './affect-engine.mjs';

export const OBSERVATION_VERSION = 1;

const MOOD_LABELS = Object.freeze({
  zh: {
    calm_positive: '平和愉悦',
    warm_lively: '明朗轻快',
    neutral: '平静稳定',
    reflective_mixed: '思绪交织',
    low_quiet: '有些低落',
    tense_uneasy: '略显紧绷',
  },
  en: {
    calm_positive: 'Calm & Positive',
    warm_lively: 'Warm & Lively',
    neutral: 'Calm & Steady',
    reflective_mixed: 'Reflective & Mixed',
    low_quiet: 'Quiet & Low',
    tense_uneasy: 'Tense & Uneasy',
  },
});

const RELATION_SEMANTIC = Object.freeze({
  affection: [
    [25, 'distant'],
    [55, 'familiar'],
    [80, 'warm'],
    [101, 'deep'],
  ],
  intimacy: [
    [20, 'guarded'],
    [45, 'opening'],
    [75, 'close'],
    [101, 'trusted_close'],
  ],
  trust: [
    [30, 'cautious'],
    [60, 'steady'],
    [85, 'reliable'],
    [101, 'firm'],
  ],
});

const VIRTUAL_ACTIVITY_LABELS = Object.freeze({
  zh: {
    calm_positive: '在安静地待着，状态轻松',
    warm_lively: '兴致不错，随时能聊两句',
    neutral: '在安静地待着',
    reflective_mixed: '在慢慢消化刚才的想法',
    low_quiet: '在安静地歇一会儿',
    tense_uneasy: '在缓口气，整理思绪',
  },
  en: {
    calm_positive: 'Resting quietly, in a light mood',
    warm_lively: 'In good spirits and ready to chat',
    neutral: 'Taking a quiet moment',
    reflective_mixed: 'Quietly mulling things over',
    low_quiet: 'Taking a quiet breather',
    tense_uneasy: 'Catching a breath and settling down',
  },
});

const CHANGE_LABELS = Object.freeze({
  zh: {
    appraisal: '即时感受出现波动',
    direct: '即时感受出现波动',
    reappraisal: '重新理解后情绪有所缓和',
    growth_review: '基于长期互动形成了新的小变化',
  },
  en: {
    appraisal: 'Emotional response shifted',
    direct: 'Emotional response shifted',
    reappraisal: 'Feelings eased after reappraisal',
    growth_review: 'A small long-term trait shift formed',
  },
});

const PUBLIC_CHANGE_KIND = kind => {
  if (kind === 'growth_review' || kind === 'growth') return 'growth';
  if (kind === 'relation') return 'relation';
  if (kind === 'mood') return 'mood';
  return 'emotion';
};

export function moodSemanticKey(mood = { valence: 0, arousal: 0.25 }, emotions = {}) {
  const v = Number(mood?.valence ?? 0);
  const a = Number(mood?.arousal ?? 0.25);
  const pos = (emotions.joy ?? 0) + (emotions.warmth ?? 0);
  const neg = (emotions.sadness ?? 0) + (emotions.selfBlame ?? 0) + (emotions.irritation ?? 0) + (emotions.anxiety ?? 0);
  if (pos >= 0.22 && neg >= 0.22) return 'reflective_mixed';
  if (v >= 0.25 && a >= 0.45) return 'warm_lively';
  if (v >= 0.12) return 'calm_positive';
  if (v <= -0.18 && a >= 0.48) return 'tense_uneasy';
  if (v <= -0.15) return 'low_quiet';
  return 'neutral';
}

export function relationSemanticKey(axis, value) {
  const bands = RELATION_SEMANTIC[axis] ?? RELATION_SEMANTIC.trust;
  const numeric = Number(value ?? 50);
  for (const [upper, key] of bands) {
    if (numeric < upper) return key;
  }
  return bands.at(-1)[1];
}

export function buildIncarnation({ memorySpaceId = null, personaRevision = 1, memoryRevision = 0, affectEnabled = true } = {}) {
  return `${memorySpaceId || 'local'}:p${personaRevision}:m${memoryRevision}:${affectEnabled ? 'on' : 'off'}`;
}

export function resolveModelActivity({ runtime, scheduler, companionId, now = Date.now() } = {}) {
  const observedAt = new Date(now).toISOString();
  const sched = scheduler?.inspectActivity?.(companionId) ?? null;
  if (sched && sched.state && sched.state !== 'idle') {
    return {
      kind: sched.kind ?? 'unknown',
      state: sched.state,
      observedAt,
      since: sched.since ? new Date(sched.since).toISOString() : null,
      lastCompleted: sched.lastCompleted
        ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
        : null,
      queuedCount: Number.isInteger(sched.queuedCount) ? sched.queuedCount : 0,
    };
  }
  const liveState = runtime?.states?.get?.(companionId);
  const agent = runtime?.live?.get?.(companionId);
  if (liveState?.stopPending || liveState?.chatCancelRequested) {
    return {
      kind: 'unknown',
      state: 'draining',
      observedAt,
      since: null,
      lastCompleted: sched?.lastCompleted
        ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
        : null,
      queuedCount: liveState?.pending?.length ?? 0,
    };
  }
  if (liveState?.workTasks?.size > 0) {
    return {
      kind: 'work',
      state: 'running',
      observedAt,
      since: null,
      lastCompleted: sched?.lastCompleted
        ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
        : null,
      queuedCount: liveState?.pending?.length ?? 0,
    };
  }
  if (liveState?.phase === 'typing') {
    return {
      kind: 'replyer',
      state: 'running',
      observedAt,
      since: null,
      lastCompleted: sched?.lastCompleted
        ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
        : null,
      queuedCount: liveState?.pending?.length ?? 0,
    };
  }
  if (liveState?.phase === 'thinking' || agent?.status === 'running') {
    return {
      kind: 'planner',
      state: 'running',
      observedAt,
      since: null,
      lastCompleted: sched?.lastCompleted
        ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
        : null,
      queuedCount: liveState?.pending?.length ?? 0,
    };
  }
  if ((liveState?.pending?.length ?? 0) > 0) {
    return {
      kind: 'planner',
      state: 'queued',
      observedAt,
      since: null,
      lastCompleted: sched?.lastCompleted
        ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
        : null,
      queuedCount: liveState.pending.length,
    };
  }
  if (runtime?.learningSignals?.has?.(companionId)) {
    return {
      kind: 'maintenance',
      state: 'running',
      observedAt,
      since: null,
      lastCompleted: sched?.lastCompleted
        ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
        : null,
      queuedCount: 0,
    };
  }
  return {
    kind: 'idle',
    state: runtime?.closed ? 'unknown' : 'idle',
    observedAt,
    since: null,
    lastCompleted: sched?.lastCompleted
      ? { kind: sched.lastCompleted.kind ?? 'unknown', at: new Date(sched.lastCompleted.at).toISOString() }
      : null,
    queuedCount: 0,
  };
}

function sanitizePublicIntention(savedState, { now, allowed }) {
  if (!allowed) return null;
  const candidate = savedState?.publicIntention;
  if (!candidate || typeof candidate !== 'object') return null;
  const summary = typeof candidate.summary === 'string' ? candidate.summary.trim().slice(0, 140) : '';
  const createdMs = Date.parse(candidate.createdAt ?? '');
  const expiresMs = Date.parse(candidate.expiresAt ?? '');
  if (!summary || !Number.isFinite(createdMs) || !Number.isFinite(expiresMs)) return null;
  if (expiresMs <= now) {
    // Only surface recently expired (within 24h) as status='expired', otherwise hide.
    if (now - expiresMs > 24 * 60 * 60 * 1000) return null;
    return {
      summary,
      createdAt: new Date(createdMs).toISOString(),
      expiresAt: new Date(expiresMs).toISOString(),
      status: 'expired',
      kind: 'role-intention',
    };
  }
  return {
    summary,
    createdAt: new Date(createdMs).toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
    status: 'recent',
    kind: 'role-intention',
  };
}

function formatRecentChange(item, index, lang) {
  const atMs = Number.isFinite(item?.at) ? item.at : Date.parse(item?.at ?? '');
  const kind = PUBLIC_CHANGE_KIND(item?.kind);
  const labels = CHANGE_LABELS[lang] ?? CHANGE_LABELS.zh;
  const rawLabel = typeof item?.publicLabel === 'string' ? item.publicLabel.trim().slice(0, 100) : '';
  const publicLabel = rawLabel && !rawLabel.includes(':') ? rawLabel : (labels[item?.kind] ?? labels.appraisal);
  return {
    id: item?.id ? String(item.id) : `chg:${Number.isFinite(atMs) ? atMs : 0}:${index}`,
    kind,
    at: Number.isFinite(atMs) ? new Date(atMs).toISOString() : null,
    publicLabel,
    reasonCode: String(item?.kind ?? 'appraisal'),
  };
}

/**
 * Pure, strictly read-only D5 Persona Observation projection.
 * Guarantees: 0 DB writes, 0 clock-high-water mutations, 0 LLM dispatches,
 * 0 profileForUse(requireModel=true) calls, 0 maintenance observer revisions.
 */
export async function buildPersonaObservation({
  runtime,
  store,
  affectStore,
  scheduler,
  companionId,
  locale = 'zh',
  now = Date.now(),
} = {}) {
  const lang = /^en(?:-|$)/i.test(locale ?? '') ? 'en' : 'zh';
  const computedAt = new Date(now).toISOString();
  const modelActivity = resolveModelActivity({ runtime, scheduler, companionId, now });

  const profile = await store.getProfile(companionId).catch(() => null);
  if (!profile) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation: buildIncarnation({ memorySpaceId: 'missing' }),
      enabled: false,
      affectMode: 'off',
      revision: 0,
      growthRevision: 0,
      valid: 'unavailable',
      reasonCode: 'persona_unavailable',
      freshness: 'stale',
      computedAt,
      lastEventAt: null,
      clockUncertain: false,
      modelAvailable: null,
      modelActivity,
      simulated: null,
      lastPublicIntention: null,
      virtualActivity: null,
    };
  }

  const savedState = await store.getState(companionId).catch(() => ({}));
  const space = await runtime?.memorySpaces?.current?.(companionId).catch(() => null);
  const affectEnabled = profile.settings?.affectEnabled !== false;
  const affectMode = !affectEnabled ? 'off' : (profile.settings?.affectMode ?? runtime?.options?.affectMode ?? 'appraisal');
  const incarnation = buildIncarnation({
    memorySpaceId: space?.memorySpaceId ?? null,
    personaRevision: profile.personaRevision ?? 1,
    memoryRevision: savedState?.memoryRevision ?? 0,
    affectEnabled,
  });

  // Check model availability purely from saved profile/default selection — never triggers resolveCallConfig/LLM.
  const configuredModel = profile.model ?? runtime?.ctx?.agentDefaultModel?.currentSelection?.() ?? null;
  const modelAvailable = Boolean(configuredModel?.provider?.trim() && configuredModel?.model?.trim());

  // Enforce restore / memoryManagement / purge fences first.
  if (space?.cloudRestore || space?.state === 'purging' || space?.state === 'purged') {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      enabled: affectEnabled,
      affectMode,
      revision: 0,
      growthRevision: 0,
      valid: 'restoring',
      reasonCode: space?.cloudRestore ? 'cloud_restore' : 'memory_purge',
      freshness: 'stale',
      computedAt,
      lastEventAt: null,
      clockUncertain: false,
      modelAvailable,
      modelActivity,
      simulated: null,
      lastPublicIntention: null,
      virtualActivity: null,
    };
  }
  if (runtime?.memoryManagement?.has?.(companionId)) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      enabled: affectEnabled,
      affectMode,
      revision: 0,
      growthRevision: 0,
      valid: 'restoring',
      reasonCode: 'memory_management',
      freshness: 'stale',
      computedAt,
      lastEventAt: null,
      clockUncertain: false,
      modelAvailable,
      modelActivity,
      simulated: null,
      lastPublicIntention: null,
      virtualActivity: null,
    };
  }
  if (!affectEnabled || affectMode === 'off') {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      enabled: false,
      affectMode: 'off',
      revision: 0,
      growthRevision: 0,
      valid: 'disabled',
      reasonCode: 'feature_disabled',
      freshness: 'live',
      computedAt,
      lastEventAt: null,
      clockUncertain: false,
      modelAvailable,
      modelActivity,
      simulated: null,
      lastPublicIntention: null,
      virtualActivity: null,
    };
  }
  if (!affectStore) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      enabled: true,
      affectMode,
      revision: 0,
      growthRevision: 0,
      valid: 'unavailable',
      reasonCode: 'affect_store_unavailable',
      freshness: 'stale',
      computedAt,
      lastEventAt: null,
      clockUncertain: false,
      modelAvailable,
      modelActivity,
      simulated: null,
      lastPublicIntention: null,
      virtualActivity: null,
    };
  }

  const read = affectStore.readState(companionId, {
    now,
    profile,
    memoryRevision: savedState?.memoryRevision ?? 0,
    personaRevision: profile.personaRevision ?? 1,
  });

  if (read.dirty) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      enabled: true,
      affectMode,
      revision: read.state?.affectRevision ?? 0,
      growthRevision: read.state?.growthRevision ?? 0,
      valid: 'dirty',
      reasonCode: 'rebuilding',
      freshness: 'stale',
      computedAt,
      lastEventAt: null,
      clockUncertain: false,
      modelAvailable,
      modelActivity,
      simulated: null,
      lastPublicIntention: null,
      virtualActivity: null,
    };
  }

  const state = read.state;
  const hasRecords = (state.affectRevision ?? 0) > 0 || (state.growthRevision ?? 0) > 0 || Boolean(state.lastEventAt);
  const clockUncertain = Boolean(state.clockUncertain);

  if (!hasRecords) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      enabled: true,
      affectMode,
      revision: state.affectRevision ?? 0,
      growthRevision: state.growthRevision ?? 0,
      valid: 'not_recorded',
      reasonCode: 'no_records',
      freshness: 'live',
      computedAt,
      lastEventAt: null,
      clockUncertain,
      modelAvailable,
      modelActivity,
      simulated: {
        mood: {
          key: 'neutral',
          label: MOOD_LABELS[lang].neutral,
          valence: state.mood?.valence ?? 0,
          arousal: state.mood?.arousal ?? 0.25,
        },
        emotions: [],
        relation: RELATION_AXES.map(axis => ({
          key: axis,
          value: state.relation?.[axis] ?? null,
          min: RELATION_LIMITS.min,
          max: RELATION_LIMITS.max,
          semanticKey: relationSemanticKey(axis, state.relation?.[axis]),
        })),
        growth: [],
        recentChanges: [],
        changesHasMore: false,
      },
      lastPublicIntention: null,
      virtualActivity: null,
    };
  }

  // Pure CPU decay projection (already computed by readState via decayState, 0 DB writes).
  const emotions = EMOTION_AXES
    .map(key => ({ key, strength: Number(state.emotions?.[key] ?? 0) }))
    .filter(item => item.strength >= 0.05)
    .sort((a, b) => b.strength - a.strength)
    .slice(0, 3);

  const moodKey = moodSemanticKey(state.mood, state.emotions);
  const growthItems = affectStore.listActiveGrowth?.(companionId, { limit: 8 }) ?? [];
  const changesPage = affectStore.listChanges?.(companionId, { kind: 'all', limit: 10 }) ?? { items: [], hasMore: false };
  const recentChanges = (changesPage.items.length ? changesPage.items : (state.recentChanges ?? []).slice(-10).reverse())
    .slice(0, 10)
    .map((item, idx) => formatRecentChange(item, idx, lang));

  const lastEventIso = Number.isFinite(state.lastEventAt) ? new Date(state.lastEventAt).toISOString() : null;

  return {
    version: OBSERVATION_VERSION,
    personaId: companionId,
    incarnation,
    enabled: true,
    affectMode,
    revision: state.affectRevision ?? 0,
    growthRevision: state.growthRevision ?? 0,
    valid: 'valid',
    reasonCode: clockUncertain ? 'clock_uncertain' : 'ok',
    freshness: clockUncertain ? 'stale' : 'live',
    computedAt,
    lastEventAt: lastEventIso,
    clockUncertain,
    modelAvailable,
    modelActivity,
    simulated: {
      mood: {
        key: moodKey,
        label: MOOD_LABELS[lang][moodKey] ?? MOOD_LABELS[lang].neutral,
        valence: Number(state.mood?.valence ?? 0),
        arousal: Number(state.mood?.arousal ?? 0.25),
      },
      emotions,
      relation: RELATION_AXES.map(axis => ({
        key: axis,
        value: Number(state.relation?.[axis] ?? 50),
        min: RELATION_LIMITS.min,
        max: RELATION_LIMITS.max,
        semanticKey: relationSemanticKey(axis, state.relation?.[axis]),
      })),
      growth: growthItems.map(item => ({
        changeId: item.changeId,
        key: item.traitKey,
        value: Number(item.targetValue),
        min: -GROWTH_LIMITS.absCap,
        max: GROWTH_LIMITS.absCap,
        shortLabel: String(item.shortLabel ?? item.traitKey).slice(0, 80),
        updatedAt: Number.isFinite(item.createdAt) ? new Date(item.createdAt).toISOString() : null,
      })),
      recentChanges,
      changesHasMore: Boolean(changesPage.hasMore),
    },
    lastPublicIntention: sanitizePublicIntention(savedState, { now, allowed: !clockUncertain }),
    virtualActivity: clockUncertain ? null : {
      label: VIRTUAL_ACTIVITY_LABELS[lang][moodKey] ?? VIRTUAL_ACTIVITY_LABELS[lang].neutral,
      asOf: lastEventIso ?? computedAt,
      kind: 'simulated',
    },
  };
}

/**
 * Strictly read-only paginated changes query for D5 (`GET /droy/companions/:id/affect/changes`).
 * Opaque cursor is bound to (personaId, incarnation, revision, kind); mismatch resets cleanly
 * with `cursorInvalid: true` rather than returning cross-epoch duplicates.
 */
export async function queryPersonaChanges({
  runtime,
  store,
  affectStore,
  companionId,
  kind = 'all',
  cursor = null,
  limit = 10,
  locale = 'zh',
  now = Date.now(),
} = {}) {
  const lang = /^en(?:-|$)/i.test(locale ?? '') ? 'en' : 'zh';
  const normalizedKind = ['all', 'emotion', 'mood', 'relation', 'growth'].includes(kind) ? kind : 'all';
  const boundedLimit = Math.max(1, Math.min(20, Number.isSafeInteger(Number(limit)) ? Number(limit) : 10));

  const obs = await buildPersonaObservation({ runtime, store, affectStore, scheduler: runtime?.scheduler, companionId, locale, now });
  if (obs.valid !== 'valid' && obs.valid !== 'not_recorded') {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation: obs.incarnation,
      revision: obs.revision,
      valid: obs.valid,
      reasonCode: obs.reasonCode,
      kind: normalizedKind,
      items: [],
      nextCursor: null,
      hasMore: false,
      cursorInvalid: false,
    };
  }

  let beforeSeq = null;
  let cursorInvalid = false;
  if (cursor) {
    try {
      const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
      if (
        parsed?.p === companionId &&
        parsed?.i === obs.incarnation &&
        parsed?.r === obs.revision &&
        parsed?.k === normalizedKind &&
        Number.isSafeInteger(parsed?.b) &&
        parsed.b > 0
      ) {
        beforeSeq = parsed.b;
      } else {
        cursorInvalid = true;
      }
    } catch {
      cursorInvalid = true;
    }
  }

  const page = affectStore?.listChanges?.(companionId, {
    kind: normalizedKind,
    beforeSeq: cursorInvalid ? null : beforeSeq,
    limit: boundedLimit,
  }) ?? { items: [], nextBeforeSeq: null, hasMore: false };

  const nextCursor = page.hasMore && Number.isSafeInteger(page.nextBeforeSeq)
    ? Buffer.from(JSON.stringify({
      p: companionId,
      i: obs.incarnation,
      r: obs.revision,
      k: normalizedKind,
      b: page.nextBeforeSeq,
    })).toString('base64url')
    : null;

  return {
    version: OBSERVATION_VERSION,
    personaId: companionId,
    incarnation: obs.incarnation,
    revision: obs.revision,
    valid: obs.valid,
    reasonCode: obs.reasonCode,
    kind: normalizedKind,
    items: page.items.map((item, idx) => formatRecentChange(item, idx, lang)),
    nextCursor,
    hasMore: Boolean(page.hasMore && nextCursor),
    cursorInvalid,
  };
}
