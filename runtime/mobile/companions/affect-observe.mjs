import {
  AFFECT_SCHEMA_VERSION,
  EMOTION_AXES,
  RELATION_AXES,
  RELATION_LIMITS,
  GROWTH_LIMITS,
  decayState,
} from './affect-engine.mjs';
import {
  lifeView,
  publicView,
  timelinePage,
  emojiFor,
} from './persona-life/index.mjs';
import {
  bindInitialLife,
  opaqueLifeId,
  buildIncarnation,
  buildLifeFence,
} from './affect-store.mjs';

export { buildIncarnation };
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

const VIRTUAL_ACT_LABELS = Object.freeze({
  zh: {
    rest: '在安静歇一会儿',
    sing: '在轻声哼着歌',
    music: '在听一会儿音乐',
    reading: '在安静翻书',
    shower: '在洗漱放松一下',
    tidy: '在随手收拾整理',
    sleep: '在安静休息睡觉',
  },
  en: {
    rest: 'Resting quietly',
    sing: 'Humming a quiet tune',
    music: 'Listening to music',
    reading: 'Reading quietly',
    shower: 'Freshening up',
    tidy: 'Tidying up',
    sleep: 'Sleeping quietly',
  },
});

const PUBLIC_FOCUS_LABELS = Object.freeze({
  zh: {
    conversation: '认真聊着天',
    schedule: '安排日程',
    care: '惦记着关心',
    learning: '学习整理',
    interest: '沉浸在兴趣里',
    reflection: '安静想想事情',
    work: '处理手头任务',
    other: '当下专注',
  },
  en: {
    conversation: 'In conversation',
    schedule: 'Planning schedule',
    care: 'Checking in with care',
    learning: 'Learning & notes',
    interest: 'Exploring interests',
    reflection: 'Quiet reflection',
    work: 'Focused on work',
    other: 'Current focus',
  },
});

const PUBLIC_KIND_LABELS = Object.freeze({
  zh: {
    signature: '更新了签名',
    dynamic: '发了一条动态',
    focus: '更新了公开专注状态',
  },
  en: {
    signature: 'Updated signature',
    dynamic: 'Posted an update',
    focus: 'Updated public focus',
  },
});

const REAL_RECEIPT_LABELS = Object.freeze({
  zh: {
    mood: '心情有了明显变化',
    chat: '完成了一次对话回复',
    maintenance: '完成了后台记忆维护',
    work: '完成了一次后台任务',
    reminder: '送达了一条定时提醒',
    learning: '整理了近期互动记忆',
    checkin: '送出了一次生活打卡问候',
    reward: '发送了生活完成反馈',
  },
  en: {
    mood: 'A noticeable shift in mood',
    chat: 'Completed a chat reply',
    maintenance: 'Completed background memory maintenance',
    work: 'Completed a background task',
    reminder: 'Delivered a scheduled reminder',
    learning: 'Consolidated recent memory',
    checkin: 'Sent a life check-in',
    reward: 'Sent a life reward follow-up',
  },
});

const CHANGE_LABELS = Object.freeze({
  zh: {
    appraisal: '即时感受出现波动',
    eased: '紧绷的情绪渐渐缓和',
    growth: '在长期互动中有了细微变化',
    closer: '感觉彼此更亲近了',
    distant: '感觉彼此有些疏远',
    relation: '相处时的感受有了些变化',
    joy: '心情轻快了一些',
    warmth: '心里觉得暖暖的',
    sadness: '心情有些低落',
    selfBlame: '有些委屈，也有些自责',
    irritation: '心里有些烦躁',
    anxiety: '心里有些担心',
    shyness: '一下子有些害羞',
    mixed: '心里一时百感交集',
  },
  en: {
    appraisal: 'Emotional response shifted',
    eased: 'Some of the tension eased',
    growth: 'A small change took shape over time',
    closer: 'Felt a little closer',
    distant: 'Felt a little more distant',
    relation: 'Something shifted in how it felt to be together',
    joy: 'Felt a little brighter',
    warmth: 'Felt a warmth inside',
    sadness: 'Felt a little down',
    selfBlame: 'Felt hurt and a little self-critical',
    irritation: 'Felt a little irritated',
    anxiety: 'Felt a little worried',
    shyness: 'Felt a little shy',
    mixed: 'Felt several things at once',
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
  const eventKind = item?.eventKind ?? item?.kind;
  const relation = RELATION_AXES.map(axis => item?.relationDelta?.[axis]).filter(Number.isFinite);
  const relationDirection = relation.reduce((sum, value) => sum + value, 0);
  const ranked = EMOTION_AXES
    .map(axis => [axis, item?.pulses?.[axis]])
    .filter(([, value]) => Number.isFinite(value) && value >= 0.1)
    .sort((a, b) => b[1] - a[1]);
  const [dominant, strength] = ranked[0] ?? [];
  const positive = axis => axis === 'joy' || axis === 'warmth';
  // Keep a near-tied positive/negative pulse from being flattened to one feeling.
  const mixed = dominant && dominant !== 'shyness' && ranked.some(([axis, value]) =>
    axis !== 'shyness' && positive(axis) !== positive(dominant) && value >= strength * 0.8);

  let labelKey = 'appraisal';
  if (kind === 'growth') labelKey = 'growth';
  else if (kind === 'relation' || eventKind === 'relation_receipt') {
    labelKey = relationDirection > 0 ? 'closer' : relationDirection < 0 ? 'distant' : 'relation';
  } else if (eventKind === 'reappraisal' || eventKind === 'regulation') labelKey = 'eased';
  else if (dominant) labelKey = mixed ? 'mixed' : dominant;
  else if (relationDirection) labelKey = relationDirection > 0 ? 'closer' : 'distant';
  const publicLabel = labels[labelKey];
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
async function buildSourceUsable(store, companionId, savedState, candidateIds = []) {
  const forgotten = new Set(savedState?.forgottenMessageIds ?? []);
  const filtered = [...new Set(candidateIds.filter(x => typeof x === 'string' && x && !forgotten.has(x)))];
  if (!filtered.length) return x => !forgotten.has(x);
  if (typeof store?.filterUsableSourceIds === 'function') {
    const usable = await store.filterUsableSourceIds(companionId, filtered).catch(() => null);
    if (usable instanceof Set) return x => !forgotten.has(x) && usable.has(x);
  }
  if (typeof store?.getMessage === 'function') {
    const pairs = await Promise.all(filtered.map(async x => [x, Boolean(await store.getMessage(companionId, x).catch(() => null))]));
    const usable = new Set(pairs.filter(([, ok]) => ok).map(([x]) => x));
    return x => !forgotten.has(x) && usable.has(x);
  }
  return x => !forgotten.has(x);
}

function collectLifeSourceIds(lifeSnap, receipts = []) {
  const ids = [];
  const pub = lifeSnap?.publicState;
  if (pub) {
    if (Array.isArray(pub.signature?.sourceIds)) ids.push(...pub.signature.sourceIds);
    if (Array.isArray(pub.focus?.sourceIds)) ids.push(...pub.focus.sourceIds);
    for (const d of pub.dynamics ?? []) {
      if (Array.isArray(d?.sourceIds)) ids.push(...d.sourceIds);
    }
    for (const h of pub.history ?? []) {
      if (Array.isArray(h?.sourceIds)) ids.push(...h.sourceIds);
    }
  }
  for (const r of receipts ?? []) {
    if (Array.isArray(r?.sourceIds)) ids.push(...r.sourceIds);
  }
  return ids;
}

function collectVirtualEvents(lv) {
  if (!lv?.valid) return [];
  const past = Array.isArray(lv.events) ? lv.events : [];
  return lv.virtualActivity ? [...past, lv.virtualActivity] : past;
}

function hydrateReceipts(rows, fence) {
  return (rows ?? []).map(r => ({
    fence,
    root: r.root,
    phase: r.phase,
    receiptId: r.receiptId,
    kind: r.kind,
    at: r.at,
    status: r.status,
    sourceIds: r.sourceIds ?? [],
    committed: true,
    authorized: true,
    test: false,
    replayed: false,
  }));
}

function emptyTimeline() {
  return { items: [], nextCursor: null, hasMore: false, cursorInvalid: false };
}

function formatPublicItem(record, companionId, lang) {
  if (!record) return null;
  const isFocus = record.type === 'focus';
  return {
    id: opaqueLifeId(companionId, record.id),
    kind: record.type,
    type: record.type,
    body: record.body,
    createdAt: new Date(record.createdAt).toISOString(),
    expiresAt: new Date(record.expiresAt).toISOString(),
    emoji: isFocus ? (emojiFor('focus', record.kind) ?? emojiFor('public', 'focus')) : emojiFor('public', record.type),
    ...(isFocus && record.kind ? {
      focus: record.kind,
      focusLabel: PUBLIC_FOCUS_LABELS[lang]?.[record.kind] ?? record.kind,
    } : {}),
  };
}

function formatVirtualActivity(v, companionId, lang, now) {
  if (!v) return null;
  return {
    id: opaqueLifeId(companionId, v.eventId),
    kind: v.kind,
    label: VIRTUAL_ACT_LABELS[lang]?.[v.kind] ?? VIRTUAL_ACT_LABELS[lang].rest,
    emoji: v.emoji ?? emojiFor('activity', v.kind),
    source: 'virtual',
    status: v.status,
    startAt: new Date(v.startAt).toISOString(),
    endAt: new Date(v.endAt).toISOString(),
    asOf: new Date(v.observedAt ?? now).toISOString(),
    zone: v.zone,
    policyVersion: v.policyVersion,
  };
}

function buildPublicLookup(publicState, visibleEvents = []) {
  const allowedIds = new Set((visibleEvents ?? []).map(e => e.eventId));
  const map = new Map();
  if (!publicState || !allowedIds.size) return map;
  const add = r => {
    if (r && allowedIds.has(r.id) && !map.has(r.id)) map.set(r.id, r);
  };
  add(publicState.signature);
  add(publicState.focus);
  for (const r of publicState.dynamics ?? []) add(r);
  for (const r of publicState.history ?? []) add(r);
  return map;
}

function formatTimelineItem(item, companionId, lang, publicById) {
  const maskedId = opaqueLifeId(companionId, item.eventId);
  if (item.sourceType === 'virtual') {
    return {
      id: maskedId,
      kind: item.kind,
      source: 'virtual',
      status: item.status,
      label: VIRTUAL_ACT_LABELS[lang]?.[item.kind] ?? VIRTUAL_ACT_LABELS[lang].rest,
      emoji: item.emoji ?? emojiFor('activity', item.kind),
      at: new Date(item.occurredAt).toISOString(),
      startAt: Number.isFinite(item.startAt) ? new Date(item.startAt).toISOString() : null,
      endAt: Number.isFinite(item.endAt) ? new Date(item.endAt).toISOString() : null,
      body: null,
      focus: null,
    };
  }
  if (item.sourceType === 'public') {
    const pub = publicById?.get(item.eventId) ?? null;
    const focusKey = pub?.type === 'focus' ? pub.kind : null;
    return {
      id: maskedId,
      kind: item.kind,
      source: 'public',
      status: item.status,
      label: PUBLIC_KIND_LABELS[lang]?.[item.kind] ?? item.kind,
      emoji: focusKey ? (emojiFor('focus', focusKey) ?? item.emoji) : (item.emoji ?? emojiFor('public', item.kind)),
      at: new Date(item.occurredAt).toISOString(),
      startAt: null,
      endAt: Number.isFinite(pub?.expiresAt) ? new Date(pub.expiresAt).toISOString() : null,
      body: pub?.body ?? null,
      focus: focusKey,
    };
  }
  return {
    id: maskedId,
    kind: item.kind,
    source: item.sourceType,
    status: item.status,
    label: REAL_RECEIPT_LABELS[lang]?.[item.kind] ?? item.kind,
    emoji: item.emoji ?? emojiFor('real', item.kind),
    at: new Date(item.occurredAt).toISOString(),
    startAt: null,
    endAt: null,
    body: null,
    focus: null,
  };
}

function encodeTimelineCursor(rawCursor) {
  return rawCursor ? Buffer.from(rawCursor, 'utf8').toString('base64url') : null;
}

function decodeTimelineCursor(cursor, { companionId, incarnation, revision, filter, now }) {
  if (cursor === null || cursor === undefined || cursor === '') {
    return { valid: true, rawCursor: null, asOf: null };
  }
  try {
    if (typeof cursor !== 'string' || cursor.length > 3500) throw new Error('invalid');
    const rawCursor = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(rawCursor);
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 6 ||
      parsed[0] !== companionId ||
      parsed[1] !== incarnation ||
      parsed[2] !== revision ||
      parsed[3] !== filter ||
      !Number.isSafeInteger(parsed[4]) ||
      parsed[4] <= 0 ||
      parsed[4] > now ||
      typeof parsed[5] !== 'string'
    ) {
      return { valid: false, rawCursor: null, asOf: null };
    }
    return { valid: true, rawCursor, asOf: parsed[4] };
  } catch {
    return { valid: false, rawCursor: null, asOf: null };
  }
}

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
      signature: null,
      dynamic: null,
      dynamics: [],
      publicFocus: null,
      timeline: emptyTimeline(),
    };
  }

  const savedState = await store.getState(companionId).catch(() => ({}));
  const space = await runtime?.memorySpaces?.current?.(companionId,{inspectBinding:true}).catch(() => null);
  const affectEnabled = profile.settings?.affectEnabled !== false;
  const affectMode = !affectEnabled ? 'off' : (profile.settings?.affectMode ?? runtime?.options?.affectMode ?? 'appraisal');
  const lifeSnap = affectStore?.readPersonaLife?.(companionId) ?? null;
  const configEpoch = lifeSnap?.configEpoch ?? affectStore?.getConfigEpoch?.(companionId) ?? 0;
  const fence = buildLifeFence({
    companionId,
    memorySpaceId: space?.memorySpaceId ?? null,
    personaRevision: profile.personaRevision ?? 1,
    memoryRevision: savedState?.memoryRevision ?? 0,
    configEpoch,
    affectEnabled,
  });
  const incarnation = fence.incarnation;
  const virtualState=bindInitialLife(lifeSnap?.lifeState,fence,space);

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
      signature: null,
      dynamic: null,
      dynamics: [],
      publicFocus: null,
      timeline: emptyTimeline(),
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
      signature: null,
      dynamic: null,
      dynamics: [],
      publicFocus: null,
      timeline: emptyTimeline(),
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
      signature: null,
      dynamic: null,
      dynamics: [],
      publicFocus: null,
      timeline: emptyTimeline(),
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
      signature: null,
      dynamic: null,
      dynamics: [],
      publicFocus: null,
      timeline: emptyTimeline(),
    };
  }

  const read = affectStore.readState(companionId, {
    now,
    profile,
    memoryRevision: savedState?.memoryRevision ?? 0,
    personaRevision: profile.personaRevision ?? 1,
  });

  if (read.dirty || lifeSnap?.dirty) {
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
      signature: null,
      dynamic: null,
      dynamics: [],
      publicFocus: null,
      timeline: emptyTimeline(),
    };
  }

  const state = read.state;
  const unifiedRevision = (state.affectRevision ?? 0)
    + (lifeSnap?.lifeRevision ?? 0)
    + (lifeSnap?.publicRevision ?? 0)
    + (lifeSnap?.maxReceiptSeq ?? 0);

  const lv = virtualState ? lifeView(virtualState, { fence, now }) : null;
  const clockUncertain = Boolean(state.clockUncertain) || Boolean(lv && !lv.valid && lv.reason === 'clockUncertain');
  const receipts = !clockUncertain ? (affectStore.listLifeReceipts?.(companionId, { upToAt: now, limit: 512, curated: true }) ?? []) : [];
  const candidateIds = collectLifeSourceIds(lifeSnap, receipts);
  const sourceUsable = await buildSourceUsable(store, companionId, savedState, candidateIds);
  const pv = !clockUncertain && lifeSnap?.publicState
    ? publicView(lifeSnap.publicState, { fence, now, enabled: true, sourceUsable })
    : { signature: null, dynamic: null, dynamics: [], publicFocus: null, events: [] };

  const hasLifeRecords = Boolean(
    (lifeSnap?.lifeRevision ?? 0) > 0
    || (lifeSnap?.publicRevision ?? 0) > 0
    || (lifeSnap?.maxReceiptSeq ?? 0) > 0
    || (lv?.valid && lv.virtualActivity)
    || pv.events.length
    || receipts.length
  );
  const hasRecords = (state.affectRevision ?? 0) > 0 || (state.growthRevision ?? 0) > 0 || Boolean(state.lastEventAt) || hasLifeRecords;

  if (!hasRecords) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      enabled: true,
      affectMode,
      revision: unifiedRevision,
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
      signature: null,
      dynamic: null,
      dynamics: [],
      publicFocus: null,
      timeline: emptyTimeline(),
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

  const latestMs = Math.max(
    Number.isFinite(state.lastEventAt) ? state.lastEventAt : 0,
    receipts[0]?.at ?? 0,
    pv.events[0]?.occurredAt ?? 0,
    lv?.valid && lv.virtualActivity?.observedAt ? lv.virtualActivity.observedAt : 0,
  );
  const lastEventIso = latestMs > 0 ? new Date(latestMs).toISOString() : null;

  const publicById = buildPublicLookup(lifeSnap?.publicState, pv.events);
  const tlPage = !clockUncertain
    ? timelinePage({
      fence,
      revision: Math.max(1, unifiedRevision),
      now,
      virtual: collectVirtualEvents(lv),
      publicEvents: pv.events ?? [],
      moods: affectStore.moodTimeline?.(companionId)??[],
      receipts: hydrateReceipts(receipts, fence),
      sourceUsable,
      filter: 'all',
      cursor: null,
      limit: 10,
      moreBefore: false,
    })
    : { items: [], nextCursor: null, hasMore: false, cursorInvalid: false };

  return {
    version: OBSERVATION_VERSION,
    personaId: companionId,
    incarnation,
    enabled: true,
    affectMode,
    revision: unifiedRevision,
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
        label: MOOD_LABELS[lang]?.[moodKey] ?? MOOD_LABELS[lang].neutral,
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
    virtualActivity: (!clockUncertain && lv?.valid) ? formatVirtualActivity(lv.virtualActivity, companionId, lang, now) : null,
    signature: formatPublicItem(pv.signature, companionId, lang),
    dynamic: formatPublicItem(pv.dynamic, companionId, lang),
    dynamics: (pv.dynamics ?? []).map(item => formatPublicItem(item, companionId, lang)),
    publicFocus: formatPublicItem(pv.publicFocus, companionId, lang),
    timeline: {
      items: (tlPage.items ?? []).map(item => formatTimelineItem(item, companionId, lang, publicById)),
      nextCursor: encodeTimelineCursor(tlPage.nextCursor),
      hasMore: Boolean(tlPage.hasMore && tlPage.nextCursor),
      cursorInvalid: false,
    },
  };
}

/**
 * Strictly read-only paginated V3.1 life/activity timeline query
 * (`GET /droy/companions/:id/affect/timeline`).
 * Enforces incarnation + revision + frozen-moment (`asOf`) cursor binding and live expiry check.
 */
export async function queryPersonaTimeline({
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
  const normalizedKind = ['all', 'virtual', 'interaction', 'digital', 'public', 'actual', 'life', 'status'].includes(kind)
    ? kind
    : 'all';
  const boundedLimit = Math.max(1, Math.min(25, Number.isSafeInteger(Number(limit)) ? Number(limit) : 10));

  const profile = await store.getProfile(companionId).catch(() => null);
  if (!profile) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation: buildIncarnation({ memorySpaceId: 'missing' }),
      revision: 0,
      valid: 'unavailable',
      reasonCode: 'persona_unavailable',
      kind: normalizedKind,
      items: [],
      nextCursor: null,
      hasMore: false,
      cursorInvalid: false,
      reset: false,
    };
  }

  const savedState = await store.getState(companionId).catch(() => ({}));
  const space = await runtime?.memorySpaces?.current?.(companionId,{inspectBinding:true}).catch(() => null);
  const affectEnabled = profile.settings?.affectEnabled !== false;
  const affectMode = !affectEnabled ? 'off' : (profile.settings?.affectMode ?? runtime?.options?.affectMode ?? 'appraisal');
  const lifeSnap = affectStore?.readPersonaLife?.(companionId) ?? null;
  const configEpoch = lifeSnap?.configEpoch ?? affectStore?.getConfigEpoch?.(companionId) ?? 0;
  const fence = buildLifeFence({
    companionId,
    memorySpaceId: space?.memorySpaceId ?? null,
    personaRevision: profile.personaRevision ?? 1,
    memoryRevision: savedState?.memoryRevision ?? 0,
    configEpoch,
    affectEnabled,
  });
  const incarnation = fence.incarnation;
  const virtualState=bindInitialLife(lifeSnap?.lifeState,fence,space);

  if (space?.cloudRestore || space?.state === 'purging' || space?.state === 'purged' || runtime?.memoryManagement?.has?.(companionId)) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      revision: 0,
      valid: 'restoring',
      reasonCode: space?.cloudRestore ? 'cloud_restore' : (runtime?.memoryManagement?.has?.(companionId) ? 'memory_management' : 'memory_purge'),
      kind: normalizedKind,
      items: [],
      nextCursor: null,
      hasMore: false,
      cursorInvalid: false,
      reset: false,
    };
  }
  if (!affectEnabled || affectMode === 'off') {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      revision: 0,
      valid: 'disabled',
      reasonCode: 'feature_disabled',
      kind: normalizedKind,
      items: [],
      nextCursor: null,
      hasMore: false,
      cursorInvalid: false,
      reset: false,
    };
  }
  if (!affectStore) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      revision: 0,
      valid: 'unavailable',
      reasonCode: 'affect_store_unavailable',
      kind: normalizedKind,
      items: [],
      nextCursor: null,
      hasMore: false,
      cursorInvalid: false,
      reset: false,
    };
  }

  const read = affectStore.readState(companionId, {
    now,
    profile,
    memoryRevision: savedState?.memoryRevision ?? 0,
    personaRevision: profile.personaRevision ?? 1,
  });
  if (read.dirty || lifeSnap?.dirty) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      revision: read.state?.affectRevision ?? 0,
      valid: 'dirty',
      reasonCode: 'rebuilding',
      kind: normalizedKind,
      items: [],
      nextCursor: null,
      hasMore: false,
      cursorInvalid: false,
      reset: false,
    };
  }

  const state = read.state;
  const unifiedRevision = (state.affectRevision ?? 0)
    + (lifeSnap?.lifeRevision ?? 0)
    + (lifeSnap?.publicRevision ?? 0)
    + (lifeSnap?.maxReceiptSeq ?? 0);
  const pageRevision = Math.max(1, unifiedRevision);

  const lvLive = virtualState ? lifeView(virtualState, { fence, now }) : null;
  const clockUncertain = Boolean(state.clockUncertain) || Boolean(lvLive && !lvLive.valid && lvLive.reason === 'clockUncertain');
  if (clockUncertain) {
    return {
      version: OBSERVATION_VERSION,
      personaId: companionId,
      incarnation,
      revision: unifiedRevision,
      valid: 'valid',
      reasonCode: 'clock_uncertain',
      kind: normalizedKind,
      items: [],
      nextCursor: null,
      hasMore: false,
      cursorInvalid: cursor !== null && cursor !== undefined && cursor !== '',
      reset: cursor !== null && cursor !== undefined && cursor !== '',
    };
  }

  const allReceipts = affectStore.listLifeReceipts?.(companionId, { upToAt: now, limit: 512, curated: normalizedKind==='all' }) ?? [];
  const sourceUsable = await buildSourceUsable(store, companionId, savedState, collectLifeSourceIds(lifeSnap, allReceipts));
  const pvLive = lifeSnap?.publicState
    ? publicView(lifeSnap.publicState, { fence, now, enabled: true, sourceUsable })
    : { signature: null, dynamic: null, dynamics: [], publicFocus: null, events: [] };

  const decoded = decodeTimelineCursor(cursor, {
    companionId,
    incarnation,
    revision: pageRevision,
    filter: normalizedKind,
    now,
  });
  let cursorInvalid = !decoded.valid;
  let pageNow = decoded.valid && decoded.asOf ? decoded.asOf : now;
  let activeCursor = decoded.valid ? decoded.rawCursor : null;

  if (activeCursor) {
    const pvFrozen = lifeSnap?.publicState
      ? publicView(lifeSnap.publicState, { fence, now: pageNow, enabled: true, sourceUsable })
      : { events: [] };
    if (
      pvFrozen.events.length !== pvLive.events.length ||
      pvFrozen.events.some((e, idx) => pvLive.events[idx]?.eventId !== e.eventId)
    ) {
      cursorInvalid = true;
      activeCursor = null;
      pageNow = now;
    }
  }

  const pageReceipts = pageNow === now ? allReceipts : allReceipts.filter(r => r.at <= pageNow);
  const lvPage = pageNow === now ? lvLive : (virtualState ? lifeView(virtualState, { fence, now: pageNow }) : null);
  let res = timelinePage({
    fence,
    revision: pageRevision,
    now: pageNow,
    virtual: collectVirtualEvents(lvPage),
    publicEvents: pvLive.events ?? [],
    moods: affectStore.moodTimeline?.(companionId)??[],
    receipts: hydrateReceipts(pageReceipts, fence),
    sourceUsable,
    filter: normalizedKind,
    cursor: activeCursor,
    limit: boundedLimit,
    moreBefore: false,
  });
  if (res.cursorInvalid) {
    cursorInvalid = true;
    pageNow = now;
    res = timelinePage({
      fence,
      revision: pageRevision,
      now: pageNow,
      virtual: collectVirtualEvents(lvLive),
      publicEvents: pvLive.events ?? [],
      moods: affectStore.moodTimeline?.(companionId)??[],
      receipts: hydrateReceipts(allReceipts, fence),
      sourceUsable,
      filter: normalizedKind,
      cursor: null,
      limit: boundedLimit,
      moreBefore: false,
    });
  }

  const publicById = buildPublicLookup(lifeSnap?.publicState, pvLive.events);
  const nextCursor = encodeTimelineCursor(res.nextCursor);
  return {
    version: OBSERVATION_VERSION,
    personaId: companionId,
    incarnation,
    revision: unifiedRevision,
    valid: (state.affectRevision ?? 0) > 0 || (state.growthRevision ?? 0) > 0 || Boolean(state.lastEventAt) || unifiedRevision > 0 || (res.items?.length ?? 0) > 0 ? 'valid' : 'not_recorded',
    reasonCode: 'ok',
    kind: normalizedKind,
    items: (res.items ?? []).map(item => formatTimelineItem(item, companionId, lang, publicById)),
    nextCursor,
    hasMore: Boolean(res.hasMore && nextCursor),
    cursorInvalid,
    reset: cursorInvalid,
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
