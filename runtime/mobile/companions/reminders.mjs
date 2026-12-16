import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

const APP_ID = 1146245189;
const MIN_DELAY_SEC = 5;
const MAX_DELAY_SEC = 86400;
const DEFAULT_LATE_GRACE_MS = 5 * 60_000;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/u.test(value);

const CN_DIGITS = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '兩': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };

function parseChineseNumber(raw) {
  const s = raw.trim();
  if (!s) return NaN;
  if (/^\d+(?:\.\d+)?$/u.test(s)) return Number(s);
  if (s === '半') return 0.5;
  if (s === '十') return 10;
  if (s.includes('十')) {
    const [tens, ones] = s.split('十');
    if (s.split('十').length > 2) return NaN;
    const t = tens === '' ? 1 : CN_DIGITS[tens];
    const o = ones === '' ? 0 : CN_DIGITS[ones];
    if (t === undefined || o === undefined) return NaN;
    return t * 10 + o;
  }
  if (s.length === 1 && CN_DIGITS[s] !== undefined) return CN_DIGITS[s];
  return NaN;
}

function parseEnglishNumber(raw) {
  const s = raw.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/u.test(s)) return Number(s);
  const words = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fifty: 50, sixty: 60, half: 0.5,
  };
  return words[s] ?? NaN;
}

function cleanTopic(raw) {
  return String(raw ?? '').trim()
    .replace(/^[，,：:、\s]+/u, '')
    .replace(/[。！!.~～\s]+$/u, '')
    .trim();
}

/**
 * Narrow deterministic parser for unambiguous single-shot relative reminders.
 * Deliberately rejects questions, negations, conditionals, quotations, and
 * complex multi-clause messages so uncertain phrasing falls back to Planner.
 */
export function parseExplicitReminder(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return null;
  if ([...trimmed].length > 100) return null;
  // Reject questions, quotes, conditionals, negations, or multi-sentence prose.
  if (/[?？"“”'‘’「」『』]/u.test(trimmed)) return null;
  if (/[。；;].+[。；;]/u.test(trimmed) || /[。；;][^。；;]{2,}$/u.test(trimmed)) return null;
  if (/(?:^|[\s，,])(?:如果|假如|要是|万一|假设|别|不要|不用|不必|取消|算了|不是|能不能|可以吗|好不好|吗|么|是否|他说|她说|别人说)/u.test(trimmed)) return null;
  if (/(?:吗|么|呢|好不好|行不行|可以吗)[！!。.\s]*$/u.test(trimmed)) return null;
  if (/\b(?:if|unless|suppose|don't|do not|never|cancel|can you|could you|would you|should i|he said|she said)\b/iu.test(trimmed)) return null;

  // Chinese pattern 1: [请在/请/帮我] <N><单位>(之|以)?后 [帮我/请]?(提醒|叫|喊)我[一下]? <事项>
  let m = trimmed.match(/^(?:请|帮我|麻烦)?\s*(?:在|过)?\s*(\d+(?:\.\d+)?|[零〇一二两兩三四五六七八九十半]{1,3})\s*(?:个)?(秒钟?|分钟?|小时)\s*(?:之?后|以后)?\s*(?:请|帮我)?(?:提醒|叫|喊)我(?:一下|一声)?(?:\s*去)?(.+?)[。！!~～]*$/u);
  if (m) {
    const [, numRaw, unitRaw, topicRaw] = m;
    const hasAfterOrIn = /(?:^|请|帮我|麻烦)\s*(?:在|过)|(?:秒钟?|分钟?|小时)\s*(?:之?后|以后)/u.test(trimmed);
    if (!hasAfterOrIn) return null;
    const count = parseChineseNumber(numRaw);
    const mult = unitRaw.startsWith('秒') ? 1 : unitRaw.startsWith('分') ? 60 : 3600;
    const delaySeconds = Math.round(count * mult);
    const topic = cleanTopic(topicRaw);
    if (!Number.isFinite(delaySeconds) || delaySeconds < MIN_DELAY_SEC || delaySeconds > MAX_DELAY_SEC) return null;
    if (!topic || [...topic].length > 60) return null;
    return { delaySeconds, topic, localeHint: 'zh' };
  }

  // Chinese pattern 2: (提醒|叫)我 <N><单位>(之|以)?后 <事项>
  m = trimmed.match(/^(?:请|帮我|麻烦)?(?:提醒|叫|喊)我\s*(\d+(?:\.\d+)?|[零〇一二两兩三四五六七八九十半]{1,3})\s*(?:个)?(秒钟?|分钟?|小时)\s*(?:之?后|以后)\s*(?:去)?(.+?)[。！!~～]*$/u);
  if (m) {
    const [, numRaw, unitRaw, topicRaw] = m;
    const count = parseChineseNumber(numRaw);
    const mult = unitRaw.startsWith('秒') ? 1 : unitRaw.startsWith('分') ? 60 : 3600;
    const delaySeconds = Math.round(count * mult);
    const topic = cleanTopic(topicRaw);
    if (!Number.isFinite(delaySeconds) || delaySeconds < MIN_DELAY_SEC || delaySeconds > MAX_DELAY_SEC) return null;
    if (!topic || [...topic].length > 60) return null;
    return { delaySeconds, topic, localeHint: 'zh' };
  }

  // English pattern 1: [please] remind me in/after <N> <unit> to <topic>
  m = trimmed.match(/^(?:please\s+)?remind\s+me\s+(?:in|after)\s+(\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|forty-five|fifty|sixty|half)\s+(seconds?|secs?|minutes?|mins?|hours?|hrs?)\s+(?:to\s+)?(.+?)[.!]*$/iu);
  if (!m) {
    // English pattern 2: in/after <N> <unit>[,] remind me [to] <topic>
    m = trimmed.match(/^(?:in|after)\s+(\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|forty-five|fifty|sixty|half)\s+(seconds?|secs?|minutes?|mins?|hours?|hrs?)[,\s]+(?:please\s+)?remind\s+me\s+(?:to\s+)?(.+?)[.!]*$/iu);
  }
  if (!m) {
    // English pattern 3: set a reminder (in|for) <N> <unit> to <topic>
    m = trimmed.match(/^(?:please\s+)?set\s+(?:a\s+)?reminder\s+(?:in|for|after)\s+(\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|forty-five|fifty|sixty|half)\s+(seconds?|secs?|minutes?|mins?|hours?|hrs?)\s+(?:to\s+|for\s+)?(.+?)[.!]*$/iu);
  }
  if (m) {
    const [, numRaw, unitRaw, topicRaw] = m;
    const count = parseEnglishNumber(numRaw);
    const u = unitRaw.toLowerCase();
    const mult = u.startsWith('sec') ? 1 : u.startsWith('min') ? 60 : 3600;
    const delaySeconds = Math.round(count * mult);
    const topic = cleanTopic(topicRaw);
    if (!Number.isFinite(delaySeconds) || delaySeconds < MIN_DELAY_SEC || delaySeconds > MAX_DELAY_SEC) return null;
    if (!topic || [...topic].length > 80) return null;
    return { delaySeconds, topic, localeHint: 'en' };
  }

  return null;
}

export function formatDurationLabel(delaySeconds, locale = 'zh') {
  const s = Math.max(1, Math.round(delaySeconds));
  if (locale === 'en') {
    if (s % 3600 === 0) { const h = s / 3600; return h === 1 ? '1 hour' : `${h} hours`; }
    if (s % 60 === 0) { const m = s / 60; return m === 1 ? '1 minute' : `${m} minutes`; }
    return s === 1 ? '1 second' : `${s} seconds`;
  }
  if (s % 3600 === 0) return `${s / 3600}小时`;
  if (s % 60 === 0) return `${s / 60}分钟`;
  return `${s}秒`;
}

export function formatReminderConfirmation({ delaySeconds, topic, alarmMode, locale = 'zh' }) {
  const duration = formatDurationLabel(delaySeconds, locale);
  if (locale === 'en') {
    const base = `Got it, I'll remind you to ${topic} in ${duration}.`;
    return alarmMode === 'inexact'
      ? `${base} (Exact alarm permission is not enabled, so lock-screen delivery may be delayed.)`
      : base;
  }
  const base = `好，${duration}后提醒你${topic}。`;
  return alarmMode === 'inexact'
    ? `${base}（当前未开启精确闹钟权限，锁屏时可能略有延迟。）`
    : base;
}

export function formatReminderBody({ topic, locale = 'zh' }) {
  return locale === 'en' ? `Time's up — reminder: ${topic}` : `时间到了，提醒你：${topic}`;
}

export function formatMissedReminderBody({ topic, locale = 'zh' }) {
  return locale === 'en'
    ? `A scheduled reminder was missed while the device or app was inactive: ${topic}`
    : `刚才有一条定时提醒错过了触发时间：${topic}`;
}

export class CompanionReminders {
  constructor(db, now = () => Date.now()) {
    this.db = db;
    this.now = now;
  }

  static open({ directory, now = () => Date.now() }) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(directory, 'reminders.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL;');
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version === 0) {
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE reminders(
            reminder_id TEXT PRIMARY KEY,
            companion_id TEXT NOT NULL,
            source_message_id TEXT,
            generation INTEGER NOT NULL,
            state TEXT NOT NULL,
            due_at_utc INTEGER NOT NULL,
            data TEXT NOT NULL
          );
          CREATE INDEX idx_reminders_companion ON reminders(companion_id, state, due_at_utc);
          CREATE INDEX idx_reminders_source ON reminders(companion_id, source_message_id);
          PRAGMA application_id=${APP_ID};
          PRAGMA user_version=1;
          COMMIT;`);
      } else if (version !== 1 || db.prepare('PRAGMA application_id').get().application_id !== APP_ID) {
        fail('COMPANION_REMINDER_STORE_CORRUPT');
      }
      return new CompanionReminders(db, now);
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
      throw error;
    }
  }

  #row(raw) {
    return raw ? JSON.parse(raw.data) : null;
  }

  #save(record) {
    this.db.prepare(
      'INSERT OR REPLACE INTO reminders(reminder_id,companion_id,source_message_id,generation,state,due_at_utc,data) VALUES(?,?,?,?,?,?,?)'
    ).run(record.reminderId, record.companionId, record.sourceMessageId ?? null, record.generation, record.state, record.dueAtUtc, JSON.stringify(record));
    return structuredClone(record);
  }

  get(reminderId) {
    if (!validId(reminderId)) return null;
    return this.#row(this.db.prepare('SELECT data FROM reminders WHERE reminder_id=?').get(reminderId));
  }

  findBySource(companionId, sourceMessageId) {
    if (!validId(companionId) || !validId(sourceMessageId)) return null;
    return this.#row(
      this.db.prepare('SELECT data FROM reminders WHERE companion_id=? AND source_message_id=? ORDER BY generation DESC LIMIT 1')
        .get(companionId, sourceMessageId)
    );
  }

  list(companionId, { activeOnly = false } = {}) {
    const sql = activeOnly
      ? "SELECT data FROM reminders WHERE companion_id=? AND state IN ('armed','claimed','due_committed') ORDER BY due_at_utc ASC"
      : 'SELECT data FROM reminders WHERE companion_id=? ORDER BY due_at_utc ASC';
    return this.db.prepare(sql).all(companionId).map(r => this.#row(r));
  }

  listAllPendingReconcile() {
    return this.db.prepare("SELECT data FROM reminders WHERE state IN ('due_committed','expired') ORDER BY due_at_utc ASC")
      .all().map(r => this.#row(r)).filter(r => !r.chatCommittedAtUtc);
  }

  nextArmed() {
    return this.#row(this.db.prepare("SELECT data FROM reminders WHERE state='armed' ORDER BY due_at_utc ASC LIMIT 1").get());
  }

  upsert(input) {
    const companionId = input?.companionId;
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const sourceMessageId = input.sourceMessageId ?? null;
    if (sourceMessageId !== null && !validId(sourceMessageId)) fail('COMPANION_INVALID_ID');
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!text || [...text].length > 500) fail('COMPANION_INVALID_INPUT');
    const requestedAtUtc = Number(input.requestedAtUtc);
    const dueAtUtc = Number(input.dueAtUtc);
    if (!Number.isSafeInteger(requestedAtUtc) || !Number.isSafeInteger(dueAtUtc)) fail('COMPANION_INVALID_INPUT');
    const expiresAtUtc = Number.isSafeInteger(input.expiresAtUtc) ? input.expiresAtUtc : dueAtUtc + DEFAULT_LATE_GRACE_MS;

    // Idempotent retry on identical source message when no explicit reminderId reschedule was requested.
    if (sourceMessageId && (!input.reminderId || input.personaPending === true)) {
      const existing = this.findBySource(companionId, sourceMessageId);
      if (existing) {
        return { record: existing, created: false, idempotent: true };
      }
    }

    const existing = input.reminderId ? this.get(input.reminderId) : null;
    if (existing && existing.companionId !== companionId) fail('COMPANION_REMINDER_SCOPE');
    const personaPending = input.personaPending === true;
    // A v9 reschedule has a new appointment identity; keep the old row/receipt
    // intact if its alarm wins the race. Native atomically fences the replaced
    // armed generation when registering the new row.
    const replacement = personaPending && existing ? existing : null;
    const reminderId = replacement ? randomUUID() : existing ? existing.reminderId
      : (input.reminderId && validId(input.reminderId) ? input.reminderId : randomUUID());
    const generation = existing && !replacement ? existing.generation + 1 : 1;
    // A real retry of the same reschedule source must not advance generation.
    if (existing && sourceMessageId && existing.sourceMessageId === sourceMessageId)
      return { record: existing, created: false, idempotent: true };
    const record = {
      reminderId,
      companionId,
      companionName: typeof input.companionName === 'string' ? input.companionName.slice(0, 160) : companionId,
      sourceMessageId,
      generation,
      requestedAtUtc,
      dueAtUtc,
      elapsedDue: Number.isSafeInteger(input.elapsedDue) ? input.elapsedDue : null,
      bootCount: Number.isSafeInteger(input.bootCount) ? input.bootCount : null,
      mode: input.mode === 'explicit_contextual' ? 'explicit_contextual' : 'explicit_simple',
      // Each accepted generation has a distinct chat/notification identity.
      messageId: randomUUID(),
      confirmationMessageId: personaPending ? randomUUID() : (input.confirmationMessageId ?? null),
      appointmentKind: input.appointmentKind === 'contact' ? 'contact' : 'reminder',
      contentState: personaPending ? 'pending' : 'legacy',
      completeSourceOnConfirmation: input.completeSourceOnConfirmation !== false,
      confirmationText: null,
      confirmationCommittedAtUtc: null,
      nativeRegistered: personaPending ? false : undefined,
      ...(replacement ? { replacesReminderId: replacement.reminderId, replacesGeneration: replacement.generation } : {}),
      timeZone: typeof input.timeZone === 'string' ? input.timeZone : null,
      topic: typeof input.topic === 'string' ? input.topic.slice(0, 120) : '',
      text,
      expiresAtUtc,
      state: 'armed',
      alarmMode: input.alarmMode ?? 'process',
      exactAllowed: typeof input.exactAllowed === 'boolean' ? input.exactAllowed : null,
      quietHours: input.quietHours ?? null,
      firedAtUtc: null,
      chatCommittedAtUtc: null,
      noticeOutcome: null,
      missed: false,
    };
    return { record: this.#save(record), created: !existing || !!replacement, idempotent: false };
  }

  updateAlarmMeta(reminderId, { alarmMode, exactAllowed, confirmationMessageId, nativeRegistered, generation } = {}) {
    const existing = this.get(reminderId);
    if (!existing || (generation !== undefined && existing.generation !== generation)) return null;
    if (nativeRegistered !== undefined) existing.nativeRegistered = nativeRegistered;
    if (alarmMode !== undefined) existing.alarmMode = alarmMode;
    if (exactAllowed !== undefined) existing.exactAllowed = exactAllowed;
    if (confirmationMessageId !== undefined) existing.confirmationMessageId = confirmationMessageId;
    return this.#save(existing);
  }

  // Native is authoritative when present. This is the local CAS for the
  // process-only fallback, or a mirror of an accepted native CAS.
  personalize({ reminderId, companionId, generation, confirmation, due, kind = 'persona' }, nowMs = this.now()) {
    const row = this.get(reminderId);
    if (!row || row.companionId !== companionId || row.generation !== generation ||
        row.state !== 'armed' || row.dueAtUtc <= nowMs || row.contentState !== 'pending') return null;
    if (!['persona', 'fallback'].includes(kind)) return null;
    const safe = value => typeof value === 'string' && value.trim() && [...value.trim()].length <= 500 &&
      !/[\u0000-\u001f\u007f]/u.test(value);
    if (!safe(confirmation) || !safe(due)) return null;
    row.text = due.trim();
    row.confirmationText = confirmation.trim();
    row.contentState = kind;
    return this.#save(row);
  }

  pendingConfirmations() {
    return this.db.prepare("SELECT data FROM reminders WHERE state IN ('armed','due_committed','expired','chat_reconciled') ORDER BY due_at_utc ASC")
      .all().map(r => this.#row(r)).filter(r => r.confirmationMessageId && r.contentState &&
        r.contentState !== 'legacy' && !r.confirmationCommittedAtUtc);
  }

  markConfirmationCommitted(reminderId, generation, atUtc = this.now()) {
    const row = this.get(reminderId);
    if (!row || row.generation !== generation || ['cancelled','blocked','failed'].includes(row.state)) return null;
    row.confirmationCommittedAtUtc = row.confirmationCommittedAtUtc ?? atUtc;
    return this.#save(row);
  }

  cancel({ companionId, reminderId, sourceMessageId, reason = 'cancelled' } = {}) {
    const cancelled = [];
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      let rows = [];
      if (reminderId) {
        const row = this.get(reminderId);
        if (row && (!companionId || row.companionId === companionId)) rows = [row];
      } else if (companionId && sourceMessageId) {
        rows = this.db.prepare("SELECT data FROM reminders WHERE companion_id=? AND source_message_id=? AND state IN ('armed','claimed')")
          .all(companionId, sourceMessageId).map(r => this.#row(r));
      } else if (companionId) {
        rows = this.db.prepare("SELECT data FROM reminders WHERE companion_id=? AND state IN ('armed','claimed')")
          .all(companionId).map(r => this.#row(r));
      }
      for (const row of rows) {
        if (['armed', 'claimed'].includes(row.state) || (reason === 'blocked' && ['due_committed','expired'].includes(row.state) && !row.chatCommittedAtUtc)) {
          row.state = reason === 'blocked' ? 'blocked' : 'cancelled';
          row.generation += 1;
          this.#save(row);
          cancelled.push(row);
        }
      }
      this.db.exec('COMMIT;');
      return cancelled;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  claimDue(nowMs = this.now(), { lateGraceMs = DEFAULT_LATE_GRACE_MS } = {}) {
    const claimed = [];
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const rows = this.db.prepare("SELECT data FROM reminders WHERE state='armed' AND due_at_utc<=? ORDER BY due_at_utc ASC")
        .all(nowMs).map(r => this.#row(r));
      for (const row of rows) {
        const lateMs = Math.max(0, nowMs - row.dueAtUtc);
        const withinGrace = lateMs <= lateGraceMs || nowMs <= row.expiresAtUtc;
        row.firedAtUtc = nowMs;
        row.state = withinGrace ? 'due_committed' : 'expired';
        row.missed = !withinGrace;
        this.#save(row);
        claimed.push(row);
      }
      this.db.exec('COMMIT;');
      return claimed;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  applyNativeRecords(records = []) {
    const updated = [];
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const native of records) {
        if (!native || !validId(native.reminderId)) continue;
        const local = this.get(native.reminderId);
        if (!local) continue;
        if (local.state === 'chat_reconciled' || local.state === 'cancelled' || local.state === 'blocked') continue;
        if (native.companionId !== local.companionId || native.messageId !== local.messageId) continue;
        // A native cancellation bumps its generation. Never import a stale
        // receipt or adopt a newer armed generation from an unrelated request.
        if (native.generation !== local.generation) {
          if (native.generation === local.generation + 1 && ['cancelled','blocked'].includes(native.state)) {
            local.generation = native.generation; local.state = native.state;
            this.#save(local); updated.push(local);
          }
          continue;
        }
        if (local.state === 'armed' && ['armed','due_committed','expired'].includes(native.state)) {
          if (['persona','fallback'].includes(native.contentState) && typeof native.text === 'string' &&
              typeof native.confirmationText === 'string') {
            local.text = native.text; local.confirmationText = native.confirmationText; local.contentState = native.contentState;
          }
          local.nativeRegistered = true;
          local.alarmMode = native.alarmMode ?? local.alarmMode;
          if (typeof native.exactAllowed === 'boolean') local.exactAllowed = native.exactAllowed;
          this.#save(local);
        }
        if (['due_committed', 'expired', 'cancelled', 'blocked'].includes(native.state)) {
          local.state = native.state;
          local.firedAtUtc = native.firedAtUtc ?? local.firedAtUtc ?? this.now();
          local.noticeOutcome = native.noticeOutcome ?? local.noticeOutcome;
          local.alarmMode = native.alarmMode ?? local.alarmMode;
          local.missed = native.missed === true || native.state === 'expired';
          this.#save(local);
          updated.push(local);
        }
      }
      this.db.exec('COMMIT;');
      return updated;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  markChatReconciled(reminderId, { chatCommittedAtUtc = this.now(), noticeOutcome, generation } = {}) {
    const row = this.get(reminderId);
    if (!row || (generation !== undefined && row.generation !== generation) ||
        !['due_committed','expired','chat_reconciled'].includes(row.state)) return null;
    row.chatCommittedAtUtc = chatCommittedAtUtc;
    if (row.state === 'due_committed') row.state = 'chat_reconciled';
    if (noticeOutcome !== undefined) row.noticeOutcome = noticeOutcome;
    return this.#save(row);
  }

  close() {
    this.db?.close();
  }
}
