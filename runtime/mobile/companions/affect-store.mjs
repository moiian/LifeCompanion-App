import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  AFFECT_ALGORITHM_VERSION,
  AFFECT_SCHEMA_VERSION,
  createBaselineState,
  decayState,
  foldAffectEvent,
  replayAffectEvents,
  validateGrowthProposal,
} from './affect-engine.mjs';

const APP_ID = 1146245441;
const SCHEMA_VERSION = 1;
const MAX_STORED_EVENTS_PER_COMPANION = 500;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/u.test(value);

/**
 * Dedicated WAL SQLite store (`affect.sqlite`) for unified D1-D4 affective,
 * relationship, and long-term growth state + C2 local maintenance staging
 * journal. Isolated from `companions.sqlite` so `user_version=3` and
 * `maintenance-store.mjs` catalog audits stay 100% intact.
 */
export class CompanionAffectStore {
  #db;
  #closed = false;

  static open({ directory } = {}) {
    if (typeof directory !== 'string' || !directory) fail('COMPANION_INVALID_DIRECTORY');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(directory, 'affect.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;');
      const version = db.prepare('PRAGMA user_version').get().user_version;
      const appId = db.prepare('PRAGMA application_id').get().application_id;
      if (version === 0) {
        db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS affect_state (
            companion_id TEXT PRIMARY KEY,
            schema_version INTEGER NOT NULL,
            affect_revision INTEGER NOT NULL DEFAULT 0,
            growth_revision INTEGER NOT NULL DEFAULT 0,
            memory_revision INTEGER NOT NULL DEFAULT 0,
            persona_revision INTEGER NOT NULL DEFAULT 1,
            as_of INTEGER NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 0,
            data TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS affect_event (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            companion_id TEXT NOT NULL,
            stable_root TEXT NOT NULL,
            phase TEXT NOT NULL,
            observed_at INTEGER NOT NULL,
            kind TEXT NOT NULL,
            target_root TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            proposal TEXT NOT NULL,
            audit TEXT NOT NULL,
            source_deps TEXT NOT NULL,
            algorithm_version TEXT NOT NULL,
            UNIQUE(companion_id, stable_root, phase)
          );
          CREATE INDEX IF NOT EXISTS affect_event_companion_order ON affect_event(companion_id, status, observed_at, seq);
          CREATE INDEX IF NOT EXISTS affect_event_target ON affect_event(companion_id, target_root);
          CREATE TABLE IF NOT EXISTS affect_event_sources (
            companion_id TEXT NOT NULL,
            source_id TEXT NOT NULL,
            event_seq INTEGER NOT NULL,
            PRIMARY KEY(companion_id, source_id, event_seq)
          );
          CREATE TABLE IF NOT EXISTS affect_growth_changes (
            change_id TEXT PRIMARY KEY,
            companion_id TEXT NOT NULL,
            review_id TEXT NOT NULL,
            trait_key TEXT NOT NULL,
            target_value REAL NOT NULL,
            previous_value REAL NOT NULL,
            delta REAL NOT NULL,
            source_roots TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            created_at INTEGER NOT NULL,
            short_label TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS affect_growth_companion ON affect_growth_changes(companion_id, status, created_at);
          CREATE TABLE IF NOT EXISTS maintenance_journal (
            companion_id TEXT NOT NULL,
            scope TEXT NOT NULL,
            from_cursor TEXT NOT NULL,
            memory_revision INTEGER NOT NULL,
            data TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(companion_id, scope, from_cursor)
          );
          PRAGMA application_id=${APP_ID};
          PRAGMA user_version=${SCHEMA_VERSION};
          COMMIT;
        `);
      } else if (version !== SCHEMA_VERSION || appId !== APP_ID) {
        fail('AFFECT_STORE_FORMAT_UNSUPPORTED');
      }
      return new CompanionAffectStore(db);
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
      throw error;
    }
  }

  constructor(db) {
    this.#db = db;
  }

  #ready() {
    if (this.#closed) fail('AFFECT_STORE_CLOSED');
  }

  #tx(fn) {
    this.#ready();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #loadStateRow(companionId) {
    const row = this.#db.prepare('SELECT * FROM affect_state WHERE companion_id=?').get(companionId);
    if (!row) return null;
    const data = JSON.parse(row.data);
    return {
      ...data,
      companionId,
      schemaVersion: row.schema_version,
      affectRevision: row.affect_revision,
      growthRevision: row.growth_revision,
      memoryRevision: row.memory_revision,
      personaRevision: row.persona_revision,
      asOf: row.as_of,
      dirty: row.dirty === 1,
    };
  }

  #saveStateRow(companionId, state) {
    this.#db.prepare(`
      INSERT INTO affect_state(companion_id, schema_version, affect_revision, growth_revision, memory_revision, persona_revision, as_of, dirty, data)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(companion_id) DO UPDATE SET
        schema_version=excluded.schema_version,
        affect_revision=excluded.affect_revision,
        growth_revision=excluded.growth_revision,
        memory_revision=excluded.memory_revision,
        persona_revision=excluded.persona_revision,
        as_of=excluded.as_of,
        dirty=excluded.dirty,
        data=excluded.data
    `).run(
      companionId,
      state.schemaVersion ?? AFFECT_SCHEMA_VERSION,
      state.affectRevision ?? 0,
      state.growthRevision ?? 0,
      state.memoryRevision ?? 0,
      state.personaRevision ?? 1,
      state.asOf ?? Date.now(),
      state.dirty ? 1 : 0,
      JSON.stringify(state),
    );
  }

  #loadEvents(companionId, { activeOnly = true } = {}) {
    const sql = activeOnly
      ? "SELECT * FROM affect_event WHERE companion_id=? AND status='active' ORDER BY observed_at ASC, seq ASC"
      : 'SELECT * FROM affect_event WHERE companion_id=? ORDER BY observed_at ASC, seq ASC';
    return this.#db.prepare(sql).all(companionId).map(row => ({
      seq: row.seq,
      companionId: row.companion_id,
      stableRoot: row.stable_root,
      phase: row.phase,
      observedAt: row.observed_at,
      kind: row.kind,
      targetRoot: row.target_root,
      status: row.status,
      proposal: JSON.parse(row.proposal),
      audit: JSON.parse(row.audit),
      sourceDeps: JSON.parse(row.source_deps),
      algorithmVersion: row.algorithm_version,
    }));
  }

  #loadGrowthChanges(companionId, { activeOnly = true } = {}) {
    const sql = activeOnly
      ? "SELECT * FROM affect_growth_changes WHERE companion_id=? AND status='active' ORDER BY created_at ASC, rowid ASC"
      : 'SELECT * FROM affect_growth_changes WHERE companion_id=? ORDER BY created_at ASC, rowid ASC';
    return this.#db.prepare(sql).all(companionId).map(row => ({
      changeId: row.change_id,
      companionId: row.companion_id,
      reviewId: row.review_id,
      traitKey: row.trait_key,
      targetValue: row.target_value,
      previousValue: row.previous_value,
      delta: row.delta,
      sourceRoots: JSON.parse(row.source_roots),
      status: row.status,
      createdAt: row.created_at,
      shortLabel: row.short_label,
    }));
  }

  /**
   * 100% read-only state inspection. Zero DB writes, zero LLM calls.
   * Detects dirty flag or memoryRevision drift cleanly.
   */
  readState(companionId, { now = Date.now(), expectedMemoryRevision = null, expectedPersonaRevision = null, profile = null } = {}) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const saved = this.#loadStateRow(companionId);
    if (!saved) {
      const baseline = createBaselineState({
        companionId,
        memoryRevision: expectedMemoryRevision ?? 0,
        personaRevision: expectedPersonaRevision ?? profile?.personaRevision ?? 1,
        now,
        profile,
      });
      return { state: baseline, persisted: false, valid: 'valid', growthChanges: [] };
    }
    const revisionMismatch = expectedMemoryRevision !== null && saved.memoryRevision !== expectedMemoryRevision;
    const decayed = decayState(saved, now);
    const growthChanges = this.#loadGrowthChanges(companionId, { activeOnly: true });
    if (saved.dirty || revisionMismatch) {
      return { state: { ...decayed, dirty: true }, persisted: true, valid: 'dirty', growthChanges };
    }
    return { state: decayed, persisted: true, valid: 'valid', growthChanges };
  }

  /**
   * Atomically records and folds an affective/relation/regulation event.
   * Deduplicates strictly by (companionId, stableRoot, phase).
   */
  applyEvent(companionId, {
    stableRoot,
    phase = 'appraisal',
    now = null,
    observedAt = now ?? Date.now(),
    kind = 'appraisal',
    targetRoot = null,
    proposal,
    sourceDeps = [],
    expectedAffectRevision = null,
    expectedMemoryRevision = 0,
    expectedPersonaRevision = 1,
    profile = null,
    beforeStateCommit = null,
  } = {}) {
    if (!validId(companionId) || !validId(stableRoot) || !validId(phase)) fail('COMPANION_INVALID_INPUT');
    return this.#tx(() => {
      const existing = this.#db.prepare('SELECT seq, status FROM affect_event WHERE companion_id=? AND stable_root=? AND phase=?')
        .get(companionId, stableRoot, phase);
      const saved = this.#loadStateRow(companionId);
      let current = saved;
      if (!current) {
        current = createBaselineState({
          companionId,
          memoryRevision: expectedMemoryRevision,
          personaRevision: expectedPersonaRevision,
          now: observedAt,
          profile,
        });
      }
      if (existing) {
        return { status: 'existing', state: decayState(current, observedAt), eventSeq: existing.seq };
      }
      if (expectedAffectRevision !== null && current.affectRevision !== expectedAffectRevision) {
        return { status: 'stale', state: current };
      }
      if (saved && expectedMemoryRevision !== null && expectedMemoryRevision < current.memoryRevision) {
        return { status: 'stale', state: current };
      }
      if (current.dirty) {
        current = this.#rebuildInTx(companionId, {
          memoryRevision: expectedMemoryRevision,
          personaRevision: expectedPersonaRevision,
          profile,
          now: observedAt,
        });
      }
      const priorEvents = this.#loadEvents(companionId, { activeOnly: true }).map(ev => ({
        status: ev.status,
        observedAt: ev.observedAt,
        lexicalKey: ev.proposal?.lexicalKey ?? '',
        appliedRelationDelta: ev.audit?.appliedRelationDelta ?? null,
      }));
      const deps = [...new Set([stableRoot, ...(targetRoot ? [targetRoot] : []), ...(sourceDeps ?? [])].filter(validId))];
      const { state: nextState, audit } = foldAffectEvent(current, { observedAt, proposal }, { priorEvents });
      nextState.memoryRevision = expectedMemoryRevision;
      nextState.personaRevision = expectedPersonaRevision;

      const inserted = this.#db.prepare(`
        INSERT INTO affect_event(companion_id, stable_root, phase, observed_at, kind, target_root, status, proposal, audit, source_deps, algorithm_version)
        VALUES(?,?,?,?,?,?, 'active', ?,?,?,?)
      `).run(
        companionId, stableRoot, phase, observedAt, kind, targetRoot ?? null,
        JSON.stringify(proposal), JSON.stringify(audit), JSON.stringify(deps), AFFECT_ALGORITHM_VERSION,
      );
      const eventSeq = Number(inserted.lastInsertRowid);
      const insertSrc = this.#db.prepare('INSERT OR IGNORE INTO affect_event_sources(companion_id, source_id, event_seq) VALUES(?,?,?)');
      for (const dep of deps) insertSrc.run(companionId, dep, eventSeq);

      // Optional fault-injection hook for transactional rollback verification tests (X3/X6).
      if (typeof beforeStateCommit === 'function') beforeStateCommit({ eventSeq, nextState });

      this.#saveStateRow(companionId, nextState);
      this.#trimEventOverflowInTx(companionId);
      return { status: 'applied', state: nextState, audit, eventSeq };
    });
  }

  #trimEventOverflowInTx(companionId) {
    const countRow = this.#db.prepare('SELECT COUNT(*) n FROM affect_event WHERE companion_id=?').get(companionId);
    if ((countRow?.n ?? 0) <= MAX_STORED_EVENTS_PER_COMPANION) return;
    const dropCount = countRow.n - MAX_STORED_EVENTS_PER_COMPANION;
    const oldSeqs = this.#db.prepare('SELECT seq FROM affect_event WHERE companion_id=? ORDER BY observed_at ASC, seq ASC LIMIT ?')
      .all(companionId, dropCount).map(r => r.seq);
    const delEv = this.#db.prepare('DELETE FROM affect_event WHERE seq=?');
    const delSrc = this.#db.prepare('DELETE FROM affect_event_sources WHERE companion_id=? AND event_seq=?');
    for (const seq of oldSeqs) {
      delSrc.run(companionId, seq);
      delEv.run(seq);
    }
  }

  #rebuildInTx(companionId, { memoryRevision = 0, personaRevision = 1, profile = null, now = Date.now() } = {}) {
    const existing = this.#loadStateRow(companionId);
    const baseline = createBaselineState({
      companionId,
      memoryRevision,
      personaRevision,
      now: existing?.asOf ?? now,
      profile,
    });
    const activeEvents = this.#loadEvents(companionId, { activeOnly: true });
    const activeGrowth = this.#loadGrowthChanges(companionId, { activeOnly: true });
    const rebuilt = replayAffectEvents(baseline, activeEvents, activeGrowth);
    rebuilt.affectRevision = (existing?.affectRevision ?? 0) + 1;
    rebuilt.growthRevision = existing?.growthRevision ?? 0;
    rebuilt.memoryRevision = memoryRevision;
    rebuilt.personaRevision = personaRevision;
    rebuilt.dirty = false;
    this.#saveStateRow(companionId, rebuilt);
    return rebuilt;
  }

  /**
   * Atomically invalidates affected sources + target-dependent regulation events
   * + dependent growth changes, then runs deterministic counterfactual replay.
   */
  invalidateSources(companionId, sourceIds = [], { all = false, newMemoryRevision = null, memoryRevision = null, personaRevision = null, profile = null, rebuild = true, now = Date.now() } = {}) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    return this.#tx(() => {
      const current = this.#loadStateRow(companionId);
      const memRev = newMemoryRevision ?? memoryRevision ?? current?.memoryRevision ?? 0;
      const persRev = personaRevision ?? current?.personaRevision ?? profile?.personaRevision ?? 1;
      let invalidatedEvents = 0;
      let invalidatedGrowth = 0;

      if (all) {
        invalidatedEvents = this.#db.prepare("UPDATE affect_event SET status='invalid' WHERE companion_id=? AND status='active'").run(companionId).changes;
        invalidatedGrowth = this.#db.prepare("UPDATE affect_growth_changes SET status='invalid' WHERE companion_id=? AND status='active'").run(companionId).changes;
      } else {
        const sources = [...new Set((sourceIds ?? []).filter(validId))];
        if (sources.length) {
          const seqs = new Set();
          const findBySrc = this.#db.prepare('SELECT event_seq FROM affect_event_sources WHERE companion_id=? AND source_id=?');
          const findByTarget = this.#db.prepare("SELECT seq FROM affect_event WHERE companion_id=? AND target_root=? AND status='active'");
          for (const src of sources) {
            for (const r of findBySrc.all(companionId, src)) seqs.add(r.event_seq);
            for (const r of findByTarget.all(companionId, src)) seqs.add(r.seq);
          }
          const markEv = this.#db.prepare("UPDATE affect_event SET status='invalid' WHERE companion_id=? AND seq=? AND status='active'");
          for (const seq of seqs) invalidatedEvents += markEv.run(companionId, seq).changes;

          // Also invalidate any active growth changes relying on invalidated sources.
          const srcSet = new Set(sources);
          for (const g of this.#loadGrowthChanges(companionId, { activeOnly: true })) {
            if (g.sourceRoots.some(r => srcSet.has(r))) {
              invalidatedGrowth += this.#db.prepare("UPDATE affect_growth_changes SET status='invalid' WHERE change_id=?").run(g.changeId).changes;
            }
          }
        }
      }

      const invalidated = invalidatedEvents > 0 || invalidatedGrowth > 0;
      if (!current && !invalidated) {
        return { invalidated: false, invalidatedEvents: 0, invalidatedGrowth: 0, state: null };
      }

      if (rebuild) {
        const rebuilt = this.#rebuildInTx(companionId, { memoryRevision: memRev, personaRevision: persRev, profile, now });
        return { invalidated, invalidatedEvents, invalidatedGrowth, state: rebuilt };
      }

      const dirtyState = {
        ...(current ?? createBaselineState({ companionId, memoryRevision: memRev, personaRevision: persRev, now, profile })),
        memoryRevision: memRev,
        personaRevision: persRev,
        affectRevision: (current?.affectRevision ?? 0) + 1,
        dirty: true,
      };
      this.#saveStateRow(companionId, dirtyState);
      return { invalidated, invalidatedEvents, invalidatedGrowth, state: dirtyState };
    });
  }

  rebuild(companionId, { memoryRevision = 0, personaRevision = 1, profile = null, now = Date.now() } = {}) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    return this.#tx(() => this.#rebuildInTx(companionId, { memoryRevision, personaRevision, profile, now }));
  }

  /**
   * Commits evidenced long-term persona growth review (D4) with reviewId
   * idempotency, fresh-root enforcement (even against previously reverted roots),
   * and target-value bounded step replay.
   */
  applyGrowthReview(companionId, { reviewId, changes = [], expectedGrowthRevision = null, expectedMemoryRevision = 0, expectedPersonaRevision = 1, profile = null, now = Date.now() } = {}) {
    if (!validId(companionId) || !validId(reviewId)) fail('COMPANION_INVALID_INPUT');
    return this.#tx(() => {
      const priorReview = this.#db.prepare('SELECT change_id FROM affect_growth_changes WHERE companion_id=? AND review_id=? LIMIT 1').get(companionId, reviewId);
      if (priorReview) {
        return { status: 'existing', state: this.#loadStateRow(companionId) };
      }
      let current = this.#loadStateRow(companionId);
      if (!current) {
        current = createBaselineState({ companionId, memoryRevision: expectedMemoryRevision, personaRevision: expectedPersonaRevision, now, profile });
      }
      if (expectedGrowthRevision !== null && current.growthRevision !== expectedGrowthRevision) {
        return { status: 'stale', state: current };
      }
      // Track ALL historically applied roots (including reverted) so reverted roots cannot self-regrow.
      const allGrowth = this.#loadGrowthChanges(companionId, { activeOnly: false });
      const usedRoots = new Set(allGrowth.flatMap(g => g.sourceRoots));
      const activeEvents = this.#loadEvents(companionId, { activeOnly: true });
      const rootTimestamps = activeEvents.length ? new Map() : null;
      if (rootTimestamps) {
        for (const ev of activeEvents) {
          const prevAt = rootTimestamps.get(ev.stableRoot);
          if (prevAt === undefined || ev.observedAt < prevAt) rootTimestamps.set(ev.stableRoot, ev.observedAt);
        }
      }
      const check = validateGrowthProposal({ changes }, { existingUsedRoots: usedRoots, rootTimestamps, currentTraits: current.traits, now });
      if (!check.valid) return { status: 'rejected', reason: check.reason, state: current };

      const insert = this.#db.prepare(`
        INSERT INTO affect_growth_changes(change_id, companion_id, review_id, trait_key, target_value, previous_value, delta, source_roots, status, created_at, short_label)
        VALUES(?,?,?,?,?,?,?,?, 'active', ?,?)
      `);
      const appliedIds = [];
      for (const item of check.changes) {
        const changeId = 'growth:' + randomUUID();
        insert.run(changeId, companionId, reviewId, item.traitKey, item.targetValue, item.previousValue, item.delta, JSON.stringify(item.sourceRoots), item.createdAt, item.shortLabel);
        appliedIds.push(changeId);
      }
      const rebuilt = this.#rebuildInTx(companionId, { memoryRevision: expectedMemoryRevision, personaRevision: expectedPersonaRevision, profile, now });
      rebuilt.growthRevision = (current.growthRevision ?? 0) + 1;
      rebuilt.recentChanges = [
        ...(rebuilt.recentChanges ?? []),
        ...check.changes.map(c => ({ kind: 'growth_review', at: now, publicLabel: `growth:${c.traitKey}` })),
      ].slice(-10);
      this.#saveStateRow(companionId, rebuilt);
      return { status: 'applied', changeIds: appliedIds, state: rebuilt };
    });
  }

  revertGrowthChange(companionId, changeId, { memoryRevision = 0, personaRevision = 1, profile = null, now = Date.now() } = {}) {
    if (!validId(companionId) || !validId(changeId)) fail('COMPANION_INVALID_INPUT');
    return this.#tx(() => {
      const updated = this.#db.prepare("UPDATE affect_growth_changes SET status='reverted' WHERE companion_id=? AND change_id=? AND status='active'")
        .run(companionId, changeId).changes;
      if (!updated) return { reverted: false, state: this.#loadStateRow(companionId) };
      const current = this.#loadStateRow(companionId);
      const rebuilt = this.#rebuildInTx(companionId, { memoryRevision, personaRevision, profile, now });
      rebuilt.growthRevision = (current?.growthRevision ?? 0) + 1;
      this.#saveStateRow(companionId, rebuilt);
      return { reverted: true, state: rebuilt };
    });
  }

  /**
   * Read-only list of active long-term growth changes for D5 observation (0 writes).
   */
  listActiveGrowth(companionId, { limit = 8 } = {}) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const max = Math.max(1, Math.min(32, Number.isSafeInteger(limit) ? limit : 8));
    return this.#db.prepare(`
      SELECT change_id, trait_key, target_value, previous_value, delta, created_at, short_label
      FROM affect_growth_changes
      WHERE companion_id=? AND status='active'
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(companionId, max).map(r => ({
      changeId: r.change_id,
      traitKey: r.trait_key,
      targetValue: r.target_value,
      previousValue: r.previous_value,
      delta: r.delta,
      createdAt: r.created_at,
      shortLabel: r.short_label,
    }));
  }

  /**
   * Read-only reverse-chronological sanitized change feed for D5 pagination (0 writes).
   * Never returns raw appraisal JSON, chat text, or source message content.
   */
  listChanges(companionId, { kind = 'all', beforeSeq = null, limit = 10 } = {}) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const max = Math.max(1, Math.min(20, Number.isSafeInteger(limit) ? limit : 10));
    if (kind === 'growth') {
      const rows = this.#db.prepare(`
        SELECT rowid AS seq, change_id, trait_key, created_at, short_label
        FROM affect_growth_changes
        WHERE companion_id=? AND status='active' ${Number.isSafeInteger(beforeSeq) ? 'AND rowid < ?' : ''}
        ORDER BY rowid DESC
        LIMIT ?
      `).all(...(Number.isSafeInteger(beforeSeq) ? [companionId, beforeSeq, max + 1] : [companionId, max + 1]));
      const hasMore = rows.length > max;
      const slice = rows.slice(0, max);
      return {
        items: slice.map(r => ({
          id: r.change_id,
          kind: 'growth_review',
          at: r.created_at,
          publicLabel: r.short_label || `growth:${r.trait_key}`,
        })),
        nextBeforeSeq: slice.length ? Number(slice.at(-1).seq) : null,
        hasMore,
      };
    }
    const rows = this.#db.prepare(`
      SELECT seq, kind, observed_at, audit
      FROM affect_event
      WHERE companion_id=? AND status='active' ${Number.isSafeInteger(beforeSeq) ? 'AND seq < ?' : ''}
      ORDER BY seq DESC
      LIMIT ?
    `).all(...(Number.isSafeInteger(beforeSeq) ? [companionId, beforeSeq, max + 1] : [companionId, max + 1]));
    const mapped = [];
    for (const r of rows) {
      let audit = {};
      try { audit = JSON.parse(r.audit || '{}'); } catch { audit = {}; }
      const itemKind = kind === 'relation'
        ? (audit.relationChanged ? 'relation' : null)
        : kind === 'mood'
          ? (audit.moodChanged ? 'mood' : null)
          : r.kind;
      if (!itemKind) continue;
      mapped.push({
        seq: Number(r.seq),
        id: `ev:${r.seq}`,
        kind: itemKind,
        at: r.observed_at,
        publicLabel: typeof audit.publicLabel === 'string' ? audit.publicLabel : `${r.kind}`,
      });
    }
    const hasMore = mapped.length > max || (rows.length > max && mapped.length === max);
    const slice = mapped.slice(0, max);
    return {
      items: slice.map(({ seq: _seq, ...rest }) => rest),
      nextBeforeSeq: slice.length ? slice.at(-1).seq : (rows.length ? Number(rows.at(-1).seq) : null),
      hasMore,
    };
  }

  /**
   * Exports portable D1-D4 state using stable message IDs (never local SQLite seq).
   * Returns null when the companion has zero persisted events/growth so v1
   * portable snapshots remain 100% byte-identical.
   */
  exportPortable(companionId, { validMessageIds = null } = {}) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const saved = this.#loadStateRow(companionId);
    const events = this.#loadEvents(companionId, { activeOnly: true });
    const growth = this.#loadGrowthChanges(companionId, { activeOnly: true });
    if (!saved && !events.length && !growth.length) return null;
    if (!events.length && !growth.length && (saved?.affectRevision ?? 0) === 0 && (saved?.growthRevision ?? 0) === 0) return null;
    if (saved?.dirty) fail('SYNC_COMPANION_BUSY');

    const keepDep = id => !validMessageIds || validMessageIds.has(id);
    const portableEvents = events.slice(-200).map(ev => ({
      stableRoot: ev.stableRoot,
      phase: ev.phase,
      observedAt: ev.observedAt,
      kind: ev.kind,
      ...(ev.targetRoot ? { targetRoot: ev.targetRoot } : {}),
      proposal: ev.proposal,
      sourceDeps: ev.sourceDeps.filter(keepDep),
      algorithmVersion: ev.algorithmVersion,
    }));
    const portableGrowth = growth.slice(-64).map(g => ({
      changeId: g.changeId,
      reviewId: g.reviewId,
      traitKey: g.traitKey,
      targetValue: g.targetValue,
      previousValue: g.previousValue,
      delta: g.delta,
      sourceRoots: g.sourceRoots.filter(keepDep),
      createdAt: g.createdAt,
      shortLabel: g.shortLabel,
    }));
    return {
      schemaVersion: AFFECT_SCHEMA_VERSION,
      algorithmVersion: saved?.algorithmVersion ?? AFFECT_ALGORITHM_VERSION,
      affectRevision: saved?.affectRevision ?? 0,
      growthRevision: saved?.growthRevision ?? 0,
      asOf: saved?.asOf ?? Date.now(),
      baseline: saved?.baseline ?? null,
      events: portableEvents,
      growthChanges: portableGrowth,
    };
  }

  importPortable(companionId, portable, { memoryRevision = 0, personaRevision = 1, profile = null } = {}) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    if (!portable) return null;
    return this.#tx(() => {
      this.#purgeInTx(companionId);
      const insertEv = this.#db.prepare(`
        INSERT OR IGNORE INTO affect_event(companion_id, stable_root, phase, observed_at, kind, target_root, status, proposal, audit, source_deps, algorithm_version)
        VALUES(?,?,?,?,?,?, 'active', ?, '{}', ?,?)
      `);
      const insertSrc = this.#db.prepare('INSERT OR IGNORE INTO affect_event_sources(companion_id, source_id, event_seq) VALUES(?,?,?)');
      for (const ev of portable.events ?? []) {
        const res = insertEv.run(
          companionId, ev.stableRoot, ev.phase, ev.observedAt, ev.kind, ev.targetRoot ?? null,
          JSON.stringify(ev.proposal), JSON.stringify(ev.sourceDeps ?? []), ev.algorithmVersion ?? AFFECT_ALGORITHM_VERSION,
        );
        const seq = Number(res.lastInsertRowid);
        if (seq > 0) for (const dep of ev.sourceDeps ?? []) insertSrc.run(companionId, dep, seq);
      }
      const insertGrowth = this.#db.prepare(`
        INSERT OR IGNORE INTO affect_growth_changes(change_id, companion_id, review_id, trait_key, target_value, previous_value, delta, source_roots, status, created_at, short_label)
        VALUES(?,?,?,?,?,?,?,?, 'active', ?,?)
      `);
      for (const g of portable.growthChanges ?? []) {
        insertGrowth.run(
          g.changeId, companionId, g.reviewId, g.traitKey, g.targetValue, g.previousValue, g.delta,
          JSON.stringify(g.sourceRoots ?? []), g.createdAt, g.shortLabel,
        );
      }
      const rebuilt = this.#rebuildInTx(companionId, { memoryRevision, personaRevision, profile, now: portable.asOf ?? Date.now() });
      rebuilt.affectRevision = Math.max(rebuilt.affectRevision, portable.affectRevision ?? 0);
      rebuilt.growthRevision = Math.max(rebuilt.growthRevision, portable.growthRevision ?? 0);
      this.#saveStateRow(companionId, rebuilt);
      return rebuilt;
    });
  }

  #purgeInTx(companionId) {
    this.#db.prepare('DELETE FROM affect_event_sources WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM affect_event WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM affect_growth_changes WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM affect_state WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM maintenance_journal WHERE companion_id=?').run(companionId);
  }

  purgeCompanion(companionId) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    this.#tx(() => this.#purgeInTx(companionId));
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  // P0-b local durable maintenance staging journal (never exported to portable snapshots).
  journalAdapter() {
    return {
      get: (companionId, scope, fromCursor, memoryRevision) => {
        if (this.#closed) return null;
        const row = this.#db.prepare('SELECT memory_revision, data FROM maintenance_journal WHERE companion_id=? AND scope=? AND from_cursor=?')
          .get(companionId, scope, fromCursor);
        if (!row || row.memory_revision !== memoryRevision) return null;
        try { return JSON.parse(row.data); } catch { return null; }
      },
      save: (companionId, scope, fromCursor, memoryRevision, data) => {
        if (this.#closed) return;
        this.#db.prepare(`
          INSERT INTO maintenance_journal(companion_id, scope, from_cursor, memory_revision, data, updated_at)
          VALUES(?,?,?,?,?,?)
          ON CONFLICT(companion_id, scope, from_cursor) DO UPDATE SET
            memory_revision=excluded.memory_revision, data=excluded.data, updated_at=excluded.updated_at
        `).run(companionId, scope, fromCursor, memoryRevision, JSON.stringify(data), Date.now());
      },
      delete: (companionId, scope, fromCursor) => {
        if (this.#closed) return;
        this.#db.prepare('DELETE FROM maintenance_journal WHERE companion_id=? AND scope=? AND from_cursor=?').run(companionId, scope, fromCursor);
      },
      clear: companionId => {
        if (this.#closed) return;
        this.#db.prepare('DELETE FROM maintenance_journal WHERE companion_id=?').run(companionId);
      },
    };
  }

  close() {
    if (this.#closed) return;
    this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.#db.close();
    this.#closed = true;
  }
}
