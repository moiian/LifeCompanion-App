import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  AFFECT_ALGORITHM_VERSION,
  AFFECT_SCHEMA_VERSION,
  EMOTION_AXES,
  RELATION_AXES,
  createBaselineState,
  decayState,
  foldAffectEvent,
  replayAffectEvents,
  validateGrowthProposal,
} from './affect-engine.mjs';
import {
  LIFE_POLICY,
  advanceLife,
  checkpointLife,
  createLifeState,
  createPublicState,
  invalidatePublic,
  normalizeReceipt,
  reanchorLife,
  reducePublic,
  validFence,
} from './persona-life/index.mjs';

const APP_ID = 1146245441;
const SCHEMA_VERSION = 2;
const MAX_STORED_EVENTS_PER_COMPANION = 500;
const MAX_STORED_RECEIPTS_PER_COMPANION = 500;
const MAX_STORED_PUBLIC_OPS = 2000;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/u.test(value);

/**
 * Deterministic domain-separated opaque public event ID.
 * Prevents leaking internal personaId, message root, or life seed to UI or models.
 */
export function opaqueLifeId(companionId, internalId) {
  return 'evt_' + createHash('sha256')
    .update(`droy:v9:persona-life:id|${String(companionId ?? '')}|${String(internalId ?? '')}`)
    .digest('hex')
    .slice(0, 24);
}

export function buildIncarnation({
  memorySpaceId = null,
  personaRevision = 1,
  memoryRevision = 0,
  configEpoch = 0,
  affectEnabled = true,
} = {}) {
  const space = memorySpaceId || 'local';
  const persRev = Number.isSafeInteger(personaRevision) && personaRevision >= 0 ? personaRevision : 1;
  const memRev = Number.isSafeInteger(memoryRevision) && memoryRevision >= 0 ? memoryRevision : 0;
  const cfg = Number.isSafeInteger(configEpoch) && configEpoch >= 0 ? configEpoch : 0;
  const suffix = cfg > 0 ? `:c${cfg}` : '';
  return `${space}:p${persRev}:m${memRev}:${affectEnabled ? 'on' : 'off'}${suffix}`;
}

export function buildLifeFence({
  companionId,
  memorySpaceId = 'local',
  personaRevision = 1,
  memoryRevision = 0,
  configEpoch = 0,
  affectEnabled = true,
} = {}) {
  const space = typeof memorySpaceId === 'string' && memorySpaceId ? memorySpaceId : 'local';
  const persRev = Number.isSafeInteger(personaRevision) && personaRevision >= 0 ? personaRevision : 1;
  const memRev = Number.isSafeInteger(memoryRevision) && memoryRevision >= 0 ? memoryRevision : 0;
  const cfg = Number.isSafeInteger(configEpoch) && configEpoch >= 0 ? configEpoch : 0;
  return {
    personaId: String(companionId ?? ''),
    memorySpaceId: space,
    incarnation: buildIncarnation({
      memorySpaceId: space,
      personaRevision: persRev,
      memoryRevision: memRev,
      configEpoch: cfg,
      affectEnabled,
    }),
    personaRevision: persRev,
    memoryRevision: memRev,
    configEpoch: cfg,
  };
}

// Only virtual activity may follow the initial local -> active binding.
// Never migrate public text, receipts or memory evidence through this path.
export function bindInitialLife(state,fence,space) {
  const old=state?.fence;
  if(!validFence(old)||old.memorySpaceId!=='local'||!validFence(fence)||
    !space?.initialBinding||space.state!=='active'||space.epoch!==1||space.migration!=='complete'||
    space.cloudRestore||space.restoreOperation||space.sourceCaptureBoundary||
    space.companionId!==fence.personaId||space.memorySpaceId!==fence.memorySpaceId||
    old.personaId!==fence.personaId||old.memoryRevision!==0||fence.memoryRevision!==0||
    old.configEpoch!==fence.configEpoch||old.personaRevision!==fence.personaRevision||
    old.incarnation.replace(/^local:/,fence.memorySpaceId+':')!==fence.incarnation)return state;
  return {...state,fence:{...fence}};
}

function significantMood(audit){
  return Math.abs(audit.moodAfter?.valence-audit.moodBefore?.valence)>=0.05 ||
    Math.abs(audit.moodAfter?.arousal-audit.moodBefore?.arousal)>=0.1 ||
    Object.values(audit.pulses??{}).some(v=>Math.abs(v)>=0.3);
}

function personaLifeBaselinePrefs(profile = null) {
  const tid = profile?.templateId ?? profile?.id ?? '';
  if (tid === 'kaka') {
    return { bedMinute: 1410, wakeMinute: 465, weights: { reading: 1.35, music: 1.35, tidy: 1.25 } };
  }
  if (tid === 'maimai') {
    return { bedMinute: 1365, wakeMinute: 435, weights: { music: 1.45, sing: 1.3, rest: 1.25 } };
  }
  return {};
}

const V2_PERSONA_LIFE_DDL = `
  CREATE TABLE IF NOT EXISTS persona_life_state (
    companion_id TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL DEFAULT 1,
    life_revision INTEGER NOT NULL DEFAULT 0,
    public_revision INTEGER NOT NULL DEFAULT 0,
    last_public_order INTEGER NOT NULL DEFAULT 0,
    config_epoch INTEGER NOT NULL DEFAULT 0,
    dirty INTEGER NOT NULL DEFAULT 0,
    life_data TEXT,
    public_data TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS persona_public_ops (
    companion_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(companion_id, operation_id)
  );
  CREATE TABLE IF NOT EXISTS persona_life_receipts (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    companion_id TEXT NOT NULL,
    root TEXT NOT NULL,
    phase TEXT NOT NULL,
    receipt_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    source_ids TEXT NOT NULL,
    valid INTEGER NOT NULL DEFAULT 1,
    UNIQUE(companion_id, root, phase)
  );
  CREATE INDEX IF NOT EXISTS persona_life_receipts_order
    ON persona_life_receipts(companion_id, valid, occurred_at DESC, seq DESC);
`;

/**
 * Dedicated WAL SQLite store (`affect.sqlite`) for unified D1-D4 affective,
 * relationship, long-term growth, V3.1 persona-life/public/receipt state,
 * and C2 local maintenance staging journal. Isolated from `companions.sqlite`
 * so `user_version=3` and `maintenance-store.mjs` catalog audits stay 100% intact.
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
            config_epoch INTEGER NOT NULL DEFAULT 0,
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
            effective_at INTEGER,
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
          ${V2_PERSONA_LIFE_DDL}
          PRAGMA application_id=${APP_ID};
          PRAGMA user_version=${SCHEMA_VERSION};
          COMMIT;
        `);
      } else if (version === 1 && appId === APP_ID) {
        db.exec(`
          BEGIN IMMEDIATE;
          ALTER TABLE affect_state ADD COLUMN config_epoch INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE affect_growth_changes ADD COLUMN effective_at INTEGER;
          ${V2_PERSONA_LIFE_DDL}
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

  #loadConfigEpochInTx(companionId) {
    const a = this.#db.prepare('SELECT config_epoch FROM affect_state WHERE companion_id=?').get(companionId);
    if (a && Number.isSafeInteger(a.config_epoch)) return a.config_epoch;
    const p = this.#db.prepare('SELECT config_epoch FROM persona_life_state WHERE companion_id=?').get(companionId);
    if (p && Number.isSafeInteger(p.config_epoch)) return p.config_epoch;
    return 0;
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
      configEpoch: row.config_epoch ?? data.configEpoch ?? 0,
      asOf: row.as_of,
      dirty: row.dirty === 1,
    };
  }

  #saveStateRow(companionId, state) {
    const configEpoch = state.configEpoch ?? 0;
    this.#db.prepare(`
      INSERT INTO affect_state(companion_id, schema_version, affect_revision, growth_revision, memory_revision, persona_revision, config_epoch, as_of, dirty, data)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(companion_id) DO UPDATE SET
        schema_version=excluded.schema_version,
        affect_revision=excluded.affect_revision,
        growth_revision=excluded.growth_revision,
        memory_revision=excluded.memory_revision,
        persona_revision=excluded.persona_revision,
        config_epoch=excluded.config_epoch,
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
      configEpoch,
      state.asOf ?? Date.now(),
      state.dirty ? 1 : 0,
      JSON.stringify({ ...state, configEpoch }),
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
      effectiveAt: row.effective_at ?? row.created_at,
      shortLabel: row.short_label,
    }));
  }

  getConfigEpoch(companionId) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    return this.#loadConfigEpochInTx(companionId);
  }

  bumpConfigEpoch(companionId, { memoryRevision = 0, personaRevision = 1, profile = null, now = Date.now() } = {}) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    return this.#tx(() => {
      let current = this.#loadStateRow(companionId);
      const nextEpoch = Math.max(this.#loadConfigEpochInTx(companionId), current?.configEpoch ?? 0) + 1;
      if (!current) {
        current = createBaselineState({ companionId, memoryRevision, personaRevision, now, profile });
      }
      current.configEpoch = nextEpoch;
      this.#saveStateRow(companionId, current);
      this.#db.prepare('UPDATE persona_life_state SET config_epoch=? WHERE companion_id=?').run(nextEpoch, companionId);
      return nextEpoch;
    });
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
      baseline.configEpoch = this.#loadConfigEpochInTx(companionId);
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
      const cfgEpoch = saved?.configEpoch ?? this.#loadConfigEpochInTx(companionId);
      let current = saved;
      if (!current) {
        current = createBaselineState({
          companionId,
          memoryRevision: expectedMemoryRevision,
          personaRevision: expectedPersonaRevision,
          now: observedAt,
          profile,
        });
        current.configEpoch = cfgEpoch;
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
      nextState.configEpoch = cfgEpoch;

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

  #rebuildInTx(companionId, { memoryRevision = 0, personaRevision = 1, profile = null, importedMoodBaseline = null, now = Date.now() } = {}) {
    const existing = this.#loadStateRow(companionId);
    const baseline = createBaselineState({
      companionId,
      memoryRevision,
      personaRevision,
      now: existing?.asOf ?? now,
      profile,
    });
    // Preserve the slow-mood baseline of a saved/imported persona (v9 was
    // slightly positive). A rebuild must not reinterpret its recorded history.
    const valence = existing?.baseline?.moodValence ?? importedMoodBaseline;
    if (Number.isFinite(valence) && Math.abs(valence) <= 1) baseline.baseline.moodValence = valence;
    const activeEvents = this.#loadEvents(companionId, { activeOnly: true });
    const activeGrowth = this.#loadGrowthChanges(companionId, { activeOnly: true });
    const rebuilt = replayAffectEvents(baseline, activeEvents, activeGrowth);
    rebuilt.affectRevision = (existing?.affectRevision ?? 0) + 1;
    rebuilt.growthRevision = existing?.growthRevision ?? 0;
    rebuilt.memoryRevision = memoryRevision;
    rebuilt.personaRevision = personaRevision;
    rebuilt.configEpoch = existing?.configEpoch ?? this.#loadConfigEpochInTx(companionId);
    rebuilt.dirty = false;
    this.#saveStateRow(companionId, rebuilt);
    return rebuilt;
  }

  #invalidateLifeInTx(companionId, {
    sources = [],
    all = false,
    nextFence,
    sourceUsable = null,
    rebuild = true,
    now = Date.now(),
  }) {
    const srcSet = new Set(sources);
    let invalidatedReceipts = 0;
    if (all) {
      invalidatedReceipts = this.#db.prepare('UPDATE persona_life_receipts SET valid=0 WHERE companion_id=? AND valid=1').run(companionId).changes;
    } else if (srcSet.size > 0 || typeof sourceUsable === 'function') {
      const rows = this.#db.prepare('SELECT seq, source_ids FROM persona_life_receipts WHERE companion_id=? AND valid=1').all(companionId);
      const markInvalid = this.#db.prepare('UPDATE persona_life_receipts SET valid=0 WHERE seq=?');
      for (const r of rows) {
        let deps = [];
        try { deps = JSON.parse(r.source_ids || '[]'); } catch { deps = []; }
        const affected = deps.some(s => srcSet.has(s) || (typeof sourceUsable === 'function' && sourceUsable(s) !== true));
        if (affected) invalidatedReceipts += markInvalid.run(r.seq).changes;
      }
    }

    const row = this.#db.prepare('SELECT * FROM persona_life_state WHERE companion_id=?').get(companionId);
    let invalidatedPublic = false;
    let lifeChanged = false;
    if (row) {
      let lifeState = row.life_data ? JSON.parse(row.life_data) : null;
      let publicState = row.public_data ? JSON.parse(row.public_data) : null;
      let lifeRev = row.life_revision ?? 0;
      let publicRev = row.public_revision ?? 0;

      if (lifeState) {
        const sameCore = !all
          && lifeState.fence?.personaId === nextFence.personaId
          && lifeState.fence?.memorySpaceId === nextFence.memorySpaceId
          && lifeState.fence?.personaRevision === nextFence.personaRevision
          && lifeState.fence?.configEpoch === nextFence.configEpoch
          && nextFence.memoryRevision >= lifeState.fence.memoryRevision;
        if (sameCore) {
          if (lifeState.fence.memoryRevision !== nextFence.memoryRevision || lifeState.fence.incarnation !== nextFence.incarnation) {
            lifeState = { ...lifeState, fence: { ...nextFence }, revision: lifeState.revision + 1 };
            lifeChanged = true;
            lifeRev += 1;
          }
        } else {
          lifeState = reanchorLife(lifeState, { fence: nextFence, now, enabled: lifeState.enabled });
          lifeChanged = true;
          lifeRev += 1;
        }
      }

      if (publicState) {
        const usable = typeof sourceUsable === 'function'
          ? (id => !srcSet.has(id) && sourceUsable(id) === true)
          : (id => !srcSet.has(id));
        const res = invalidatePublic(publicState, {
          fence: publicState.fence,
          nextFence,
          affectedIds: all ? [] : sources,
          all,
          sourceUsable: usable,
        });
        if (res.applied) {
          invalidatedPublic = (
            Boolean(publicState.signature) !== Boolean(res.state.signature)
            || Boolean(publicState.focus) !== Boolean(res.state.focus)
            || (publicState.dynamics?.length ?? 0) !== (res.state.dynamics?.length ?? 0)
            || (publicState.history?.length ?? 0) !== (res.state.history?.length ?? 0)
          );
          publicState = res.state;
          publicRev += 1;
        } else {
          // Scope or revision drifted beyond ordinary invalidation -> fail closed with fresh empty public state at nextFence.
          invalidatedPublic = Boolean(publicState.signature || publicState.focus || publicState.dynamics?.length || publicState.history?.length);
          publicState = createPublicState(nextFence);
          publicRev += 1;
        }
      }

      this.#db.prepare(`
        UPDATE persona_life_state
        SET life_revision=?, public_revision=?, config_epoch=?, dirty=?, life_data=?, public_data=?, updated_at=?
        WHERE companion_id=?
      `).run(
        lifeRev,
        publicRev,
        nextFence.configEpoch,
        rebuild ? 0 : 1,
        lifeState ? JSON.stringify(lifeState) : null,
        publicState ? JSON.stringify(publicState) : null,
        now,
        companionId,
      );
    }

    return { invalidatedReceipts, invalidatedPublic, lifeChanged };
  }

  /**
   * Atomically invalidates affected sources + target-dependent regulation events
   * + dependent growth changes + V3.1 receipts/public expressions (with safe
   * fence migration for virtual life on ordinary deletions), then runs
   * deterministic counterfactual replay.
   */
  invalidateSources(companionId, sourceIds = [], {
    all = false,
    newMemoryRevision = null,
    memoryRevision = null,
    personaRevision = null,
    memorySpaceId = 'local',
    configEpoch = null,
    affectEnabled = true,
    sourceUsable = null,
    profile = null,
    rebuild = true,
    now = Date.now(),
  } = {}) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    return this.#tx(() => {
      const current = this.#loadStateRow(companionId);
      const memRev = newMemoryRevision ?? memoryRevision ?? current?.memoryRevision ?? 0;
      const persRev = personaRevision ?? current?.personaRevision ?? profile?.personaRevision ?? 1;
      const cfgEpoch = configEpoch ?? current?.configEpoch ?? this.#loadConfigEpochInTx(companionId);
      let invalidatedEvents = 0;
      let invalidatedGrowth = 0;
      const sources = all ? [] : [...new Set((sourceIds ?? []).filter(validId))];

      if (all) {
        invalidatedEvents = this.#db.prepare("UPDATE affect_event SET status='invalid' WHERE companion_id=? AND status='active'").run(companionId).changes;
        invalidatedGrowth = this.#db.prepare("UPDATE affect_growth_changes SET status='invalid' WHERE companion_id=? AND status='active'").run(companionId).changes;
      } else if (sources.length) {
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

      const nextFence = buildLifeFence({
        companionId,
        memorySpaceId,
        personaRevision: persRev,
        memoryRevision: memRev,
        configEpoch: cfgEpoch,
        affectEnabled,
      });
      const lifeOutcome = this.#invalidateLifeInTx(companionId, {
        sources,
        all,
        nextFence,
        sourceUsable,
        rebuild,
        now,
      });

      const invalidated = invalidatedEvents > 0 || invalidatedGrowth > 0 || lifeOutcome.invalidatedReceipts > 0 || lifeOutcome.invalidatedPublic;
      if (!current && !invalidated && !lifeOutcome.lifeChanged) {
        return {
          invalidated: false,
          invalidatedEvents: 0,
          invalidatedGrowth: 0,
          invalidatedReceipts: 0,
          invalidatedPublic: false,
          state: null,
        };
      }

      if (rebuild) {
        const rebuilt = current || invalidatedEvents > 0 || invalidatedGrowth > 0
          ? this.#rebuildInTx(companionId, { memoryRevision: memRev, personaRevision: persRev, profile, now })
          : null;
        return {
          invalidated,
          invalidatedEvents,
          invalidatedGrowth,
          invalidatedReceipts: lifeOutcome.invalidatedReceipts,
          invalidatedPublic: lifeOutcome.invalidatedPublic,
          state: rebuilt,
        };
      }

      const dirtyState = {
        ...(current ?? createBaselineState({ companionId, memoryRevision: memRev, personaRevision: persRev, now, profile })),
        memoryRevision: memRev,
        personaRevision: persRev,
        configEpoch: cfgEpoch,
        affectRevision: (current?.affectRevision ?? 0) + 1,
        dirty: true,
      };
      this.#saveStateRow(companionId, dirtyState);
      return {
        invalidated,
        invalidatedEvents,
        invalidatedGrowth,
        invalidatedReceipts: lifeOutcome.invalidatedReceipts,
        invalidatedPublic: lifeOutcome.invalidatedPublic,
        state: dirtyState,
      };
    });
  }

  rebuild(companionId, { memoryRevision = 0, personaRevision = 1, profile = null, now = Date.now() } = {}) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    return this.#tx(() => this.#rebuildInTx(companionId, { memoryRevision, personaRevision, profile, now }));
  }

  /**
   * Commits evidenced long-term persona growth review (D4) with reviewId
   * idempotency, fresh-root enforcement (even against previously reverted roots),
   * multi-dimension CAS fences (growthRevision/memoryRevision/personaRevision/configEpoch/dirty),
   * and target-value bounded chronological replay.
   */
  applyGrowthReview(companionId, {
    reviewId,
    changes = [],
    allowedRoots = null,
    expectedGrowthRevision = null,
    expectedMemoryRevision = 0,
    expectedPersonaRevision = 1,
    expectedConfigEpoch = null,
    profile = null,
    now = Date.now(),
  } = {}) {
    if (!validId(companionId) || !validId(reviewId)) fail('COMPANION_INVALID_INPUT');
    return this.#tx(() => {
      const priorReview = this.#db.prepare('SELECT change_id FROM affect_growth_changes WHERE companion_id=? AND review_id=? LIMIT 1').get(companionId, reviewId);
      if (priorReview) {
        return { status: 'existing', state: this.#loadStateRow(companionId) };
      }
      const saved = this.#loadStateRow(companionId);
      let current = saved;
      if (!current) {
        current = createBaselineState({ companionId, memoryRevision: expectedMemoryRevision, personaRevision: expectedPersonaRevision, now, profile });
        current.configEpoch = this.#loadConfigEpochInTx(companionId);
      }
      if (current.dirty) {
        return { status: 'stale', state: current };
      }
      if (expectedGrowthRevision !== null && current.growthRevision !== expectedGrowthRevision) {
        return { status: 'stale', state: current };
      }
      if (saved && expectedMemoryRevision !== null && expectedMemoryRevision !== current.memoryRevision) {
        return { status: 'stale', state: current };
      }
      if (saved && expectedPersonaRevision !== null && expectedPersonaRevision !== current.personaRevision) {
        return { status: 'stale', state: current };
      }
      if (expectedConfigEpoch !== null && expectedConfigEpoch !== (current.configEpoch ?? 0)) {
        return { status: 'stale', state: current };
      }

      // Track ALL historically applied roots (including reverted) so reverted roots cannot self-regrow.
      const allGrowth = this.#loadGrowthChanges(companionId, { activeOnly: false });
      const usedRoots = new Set(allGrowth.flatMap(g => g.sourceRoots));
      const allowedSet = allowedRoots !== null
        ? new Set((Array.isArray(allowedRoots) ? allowedRoots : []).filter(validId))
        : null;
      const activeEvents = this.#loadEvents(companionId, { activeOnly: true });
      const rootTimestamps = activeEvents.length ? new Map() : null;
      if (rootTimestamps) {
        for (const ev of activeEvents) {
          if (allowedSet !== null && !allowedSet.has(ev.stableRoot)) continue;
          const prevAt = rootTimestamps.get(ev.stableRoot);
          if (prevAt === undefined || ev.observedAt < prevAt) rootTimestamps.set(ev.stableRoot, ev.observedAt);
        }
      }
      let filteredChanges = Array.isArray(changes) ? changes : [];
      if (allowedSet !== null) {
        filteredChanges = filteredChanges.filter(item => {
          const roots = Array.isArray(item?.sourceRoots) ? item.sourceRoots : [];
          return roots.length > 0
            && roots.every(r => typeof r === 'string' && allowedSet.has(r) && !usedRoots.has(r) && Boolean(rootTimestamps?.has(r)));
        });
        if (!filteredChanges.length) {
          return { status: 'rejected', reason: 'unverified_roots', state: current };
        }
      }
      const check = validateGrowthProposal({ changes: filteredChanges }, { existingUsedRoots: usedRoots, rootTimestamps, currentTraits: current.traits, now });
      if (!check.valid) return { status: 'rejected', reason: check.reason, state: current };

      const insert = this.#db.prepare(`
        INSERT INTO affect_growth_changes(change_id, companion_id, review_id, trait_key, target_value, previous_value, delta, source_roots, status, created_at, effective_at, short_label)
        VALUES(?,?,?,?,?,?,?,?, 'active', ?,?,?)
      `);
      const appliedIds = [];
      for (const item of check.changes) {
        const changeId = 'growth:' + randomUUID();
        insert.run(
          changeId,
          companionId,
          reviewId,
          item.traitKey,
          item.targetValue,
          item.previousValue,
          item.delta,
          JSON.stringify(item.sourceRoots),
          item.createdAt,
          item.effectiveAt ?? item.createdAt,
          item.shortLabel,
        );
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
      SELECT change_id, trait_key, target_value, previous_value, delta, created_at, effective_at, short_label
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
      effectiveAt: r.effective_at ?? r.created_at,
      shortLabel: r.short_label,
    }));
  }

  /**
   * Read-only reverse-chronological sanitized change feed for D5 pagination (0 writes).
   * Never returns raw appraisal JSON, chat text, or source message content.
   */
  moodTimeline(companionId) {
    this.#ready();
    const rows=this.#db.prepare(`SELECT seq,observed_at,audit FROM affect_event
      WHERE companion_id=? AND status='active' ORDER BY seq DESC LIMIT 500`).all(companionId);
    return rows.filter(r=>significantMood(JSON.parse(r.audit))).map(r=>({
      eventId:'mood:'+r.seq,occurredAt:r.observed_at
    }));
  }

  listChanges(companionId, { kind = 'all', beforeSeq = null, limit = 10 } = {}) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const max = Math.max(1, Math.min(20, Number.isSafeInteger(limit) ? limit : 10));
    if (kind === 'growth') {
      const rows = this.#db.prepare(`
        SELECT rowid AS seq, change_id, created_at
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
      try { audit = JSON.parse(r.audit || '{}') ?? {}; } catch { audit = {}; }
      const itemKind = kind === 'relation'
        ? (Object.values(audit.appliedRelationDelta??{}).some(Boolean) ? 'relation' : null)
        : kind === 'mood'
          ? (significantMood(audit) ? 'mood' : null)
          : r.kind;
      if (!itemKind) continue;
      // Project only approved numeric axes; never expose proposal, sources or freeform audit text.
      const numericAxes = (axes, values) => Object.fromEntries(axes
        .filter(axis => Number.isFinite(values?.[axis]))
        .map(axis => [axis, values[axis]]));
      mapped.push({
        seq: Number(r.seq),
        id: `ev:${r.seq}`,
        kind: itemKind,
        at: r.observed_at,
        eventKind: r.kind,
        pulses: numericAxes(EMOTION_AXES, audit.pulses),
        relationDelta: numericAxes(RELATION_AXES, audit.appliedRelationDelta),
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
   * 100% read-only accessor for V3.1 persona-life / public expressions / receipt watermark.
   * Zero SQLite writes, zero state advancement.
   */
  readPersonaLife(companionId) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const row = this.#db.prepare('SELECT * FROM persona_life_state WHERE companion_id=?').get(companionId);
    const receiptAgg = this.#db.prepare('SELECT MAX(seq) AS maxSeq FROM persona_life_receipts WHERE companion_id=? AND valid=1').get(companionId);
    const configEpoch = row?.config_epoch ?? this.#loadConfigEpochInTx(companionId);
    let lifeState = null;
    let publicState = null;
    let corrupt = false;
    if (row?.life_data) {
      try { lifeState = JSON.parse(row.life_data); } catch { corrupt = true; }
    }
    if (row?.public_data) {
      try { publicState = JSON.parse(row.public_data); } catch { corrupt = true; }
    }
    return {
      persisted: Boolean(row),
      lifeRevision: row?.life_revision ?? 0,
      publicRevision: row?.public_revision ?? 0,
      lastPublicOrder: row?.last_public_order ?? 0,
      configEpoch,
      dirty: Boolean(row?.dirty) || corrupt,
      lifeState,
      publicState,
      maxReceiptSeq: Number(receiptAgg?.maxSeq ?? 0),
    };
  }

  /**
   * 100% read-only query of valid real settled receipts up to frozen timestamp `upToAt`.
   */
  listLifeReceipts(companionId, { upToAt = null, limit = 512, curated = false } = {}) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const max = Math.max(1, Math.min(512, Number.isSafeInteger(limit) ? limit : 512));
    const hasCap = Number.isSafeInteger(upToAt);
    const statement=this.#db.prepare(`SELECT seq, root, phase, receipt_id, kind, occurred_at, status, source_ids
      FROM persona_life_receipts WHERE companion_id=? AND valid=1
      ${curated?"AND kind IN ('reminder','checkin','reward')":''}
      ${hasCap?'AND occurred_at<=?':''} ORDER BY occurred_at DESC, seq DESC LIMIT ?`);
    const rows=hasCap?statement.all(companionId,upToAt,max):statement.all(companionId,max);
    return rows.map(r => {
      let sourceIds = [];
      try { sourceIds = JSON.parse(r.source_ids || '[]'); } catch { sourceIds = []; }
      return {
        seq: Number(r.seq),
        root: r.root,
        phase: r.phase,
        receiptId: r.receipt_id,
        kind: r.kind,
        at: r.occurred_at,
        status: r.status,
        sourceIds,
      };
    });
  }

  /**
   * Host-authorized virtual life checkpoint on real cognitive events or config toggles.
   * Never invoked by read-only GET endpoints.
   */
  checkpointPersonaLife(companionId, {
    fence, space=null,
    now = Date.now(),
    zone = 'UTC',
    profile = null,
    mood = 0,
    arousal = 0.25,
    enabled = true,
    paused = false,
    coreConfigChanged = false,
  } = {}) {
    if (!validId(companionId) || !validFence(fence) || fence.personaId !== companionId) fail('COMPANION_INVALID_INPUT');
    return this.#tx(() => {
      const row = this.#db.prepare('SELECT * FROM persona_life_state WHERE companion_id=?').get(companionId);
      const prefs = { ...personaLifeBaselinePrefs(profile), mood, arousal };
      let lifeState = row?.life_data ? JSON.parse(row.life_data) : null;
      const publicData = row?.public_data ?? null;
      let lifeRev = row?.life_revision ?? 0;
      const publicRev = row?.public_revision ?? 0;
      const lastOrder = row?.last_public_order ?? 0;

      const bound=row?.dirty?lifeState:bindInitialLife(lifeState,fence,space);
      if(bound!==lifeState){lifeState=bound;lifeRev++;}
      if(lifeState&&lifeState.fence?.memorySpaceId!==fence.memorySpaceId)return {ok:false,reason:'stale'};
      if (!lifeState) {
        const seed = 'life-' + createHash('sha256').update(`${companionId}|${fence.memorySpaceId}|${now}`).digest('hex').slice(0, 16);
        lifeState = createLifeState({ fence, now, zone, seed, enabled, preferences: prefs });
        const initRes = checkpointLife(lifeState, { fence, now, preferences: prefs, paused, enabled });
        if (!initRes.ok) return { ok: false, reason: initRes.reason };
        lifeState = initRes.state;
        lifeRev += 1;
      } else {
        const scopeChanged = (
          coreConfigChanged
          || lifeState.fence?.personaId !== fence.personaId
          || lifeState.fence?.memorySpaceId !== fence.memorySpaceId
          || lifeState.fence?.personaRevision !== fence.personaRevision
          || lifeState.zone !== zone
        );
        if (scopeChanged) {
          lifeState = reanchorLife(lifeState, { fence, now, zone, preferences: prefs, enabled });
          if (enabled && !paused) {
            const stepped = checkpointLife(lifeState, { fence, now, preferences: prefs, paused: false, enabled: true });
            if (stepped.ok) lifeState = stepped.state;
          }
          lifeRev += 1;
        } else {
          if (
            lifeState.fence.memoryRevision !== fence.memoryRevision
            || lifeState.fence.configEpoch !== fence.configEpoch
            || lifeState.fence.incarnation !== fence.incarnation
          ) {
            if (fence.memoryRevision < lifeState.fence.memoryRevision) {
              return { ok: false, reason: 'stale' };
            }
            lifeState = { ...lifeState, fence: { ...fence } };
          }
          const res = checkpointLife(lifeState, { fence, now, preferences: prefs, paused, enabled });
          if (!res.ok) return { ok: false, reason: res.reason };
          lifeState = res.state;
          if (res.changed || !row || row.config_epoch !== fence.configEpoch) lifeRev += 1;
        }
      }

      this.#db.prepare(`
        INSERT INTO persona_life_state(companion_id, schema_version, life_revision, public_revision, last_public_order, config_epoch, dirty, life_data, public_data, updated_at)
        VALUES(?, 1, ?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(companion_id) DO UPDATE SET
          life_revision=excluded.life_revision,
          config_epoch=excluded.config_epoch,
          dirty=0,
          life_data=excluded.life_data,
          updated_at=excluded.updated_at
      `).run(companionId, lifeRev, publicRev, lastOrder, fence.configEpoch, JSON.stringify(lifeState), publicData, now);

      return { ok: true, changed: true, lifeRevision: lifeRev, state: lifeState };
    });
  }

  /**
   * Soft-validates and atomically persists 1-2 explicit public expression proposals
   * (publish or withdraw) bound to a settled host root and source allowlist.
   */
  // Receipts survive individual source invalidations, so deleting a post cannot reset the daily cap.
  dynamicReceipts(companionId, day) {
    const rows=this.#db.prepare("SELECT operation_id,created_at FROM persona_public_ops WHERE companion_id=? AND status='applied'").all(companionId);
    const prefix='dynamic:'+day+':';
    return rows.flatMap(row=>{
      let operation;
      try { operation=JSON.parse(row.operation_id); } catch { return []; }
      const root=operation?.[2];
      if(operation?.[3]!=='dynamic'||typeof root!=='string'||!root.startsWith(prefix))return [];
      return [{trigger:root.slice(prefix.length).split(':')[0],at:row.created_at}];
    });
  }

  applyPublicExpressions(companionId, {
    proposals,
    fence,
    root,
    at = Date.now(),
    expectedMemoryRevision = 0,
    expectedPersonaRevision = 1,
    expectedConfigEpoch = null,
    allowedSourceIds = [],
    requiredSourceIds = null,
    uncertainSources = false,
    sourceUsable = () => true,
  } = {}) {
    if (!validId(companionId) || !validFence(fence) || fence.personaId !== companionId) fail('COMPANION_INVALID_INPUT');
    const list = Array.isArray(proposals) ? proposals.slice(0, 2) : (proposals ? [proposals] : []);
    if (!list.length) return { appliedCount: 0, results: [], revision: 0 };

    return this.#tx(() => {
      const affectRow = this.#db.prepare('SELECT memory_revision, persona_revision, config_epoch, dirty FROM affect_state WHERE companion_id=?').get(companionId);
      if (affectRow) {
        if (affectRow.dirty === 1) return { appliedCount: 0, results: [{ applied: false, reason: 'dirty' }], revision: 0 };
        if (affectRow.memory_revision !== expectedMemoryRevision || affectRow.persona_revision !== expectedPersonaRevision) {
          return { appliedCount: 0, results: [{ applied: false, reason: 'stale' }], revision: 0 };
        }
        if (expectedConfigEpoch !== null && (affectRow.config_epoch ?? 0) !== expectedConfigEpoch) {
          return { appliedCount: 0, results: [{ applied: false, reason: 'stale' }], revision: 0 };
        }
      }

      const row = this.#db.prepare('SELECT * FROM persona_life_state WHERE companion_id=?').get(companionId);
      if (row?.dirty === 1) return { appliedCount: 0, results: [{ applied: false, reason: 'dirty' }], revision: row.public_revision ?? 0 };
      let publicState = row?.public_data ? JSON.parse(row.public_data) : createPublicState(fence);
      if (
        publicState.fence?.personaId !== fence.personaId
        || publicState.fence?.memorySpaceId !== fence.memorySpaceId
        || publicState.fence?.personaRevision !== fence.personaRevision
        || publicState.fence?.configEpoch !== fence.configEpoch
      ) {
        return { appliedCount: 0, results: [{ applied: false, reason: 'stale' }], revision: row?.public_revision ?? 0 };
      }
      if (publicState.fence.memoryRevision !== fence.memoryRevision || publicState.fence.incarnation !== fence.incarnation) {
        if (fence.memoryRevision < publicState.fence.memoryRevision) {
          return { appliedCount: 0, results: [{ applied: false, reason: 'stale' }], revision: row?.public_revision ?? 0 };
        }
        const migrated = invalidatePublic(publicState, {
          fence: publicState.fence,
          nextFence: fence,
          affectedIds: [],
          all: false,
          sourceUsable,
        });
        publicState = migrated.applied ? migrated.state : createPublicState(fence);
      }

      let lastOrder = row?.last_public_order ?? 0;
      let publicRev = row?.public_revision ?? 0;
      const lifeData = row?.life_data ?? null;
      const lifeRev = row?.life_revision ?? 0;

      const checkOp = this.#db.prepare('SELECT 1 FROM persona_public_ops WHERE companion_id=? AND operation_id=?');
      const saveOp = this.#db.prepare('INSERT OR IGNORE INTO persona_public_ops(companion_id, operation_id, status, created_at) VALUES(?,?,?,?)');
      const operationSeen = opId => Boolean(checkOp.get(companionId, opId));

      const results = [];
      let appliedCount = 0;

      const rawAllowedList = Array.isArray(allowedSourceIds) ? allowedSourceIds : [];
      const uniqueAllowed = [...new Set(rawAllowedList.filter(validId))];
      const rawRequiredList = Array.isArray(requiredSourceIds) ? requiredSourceIds : null;
      const uniqueRequired = rawRequiredList !== null ? [...new Set(rawRequiredList.filter(validId))] : null;
      const publishContextBlocked = Boolean(uncertainSources)
        || uniqueAllowed.length > 12
        || rawAllowedList.some(v => !validId(v))
        || (uniqueRequired !== null && (uniqueRequired.length > 12 || rawRequiredList.some(v => !validId(v))));

      for (const rawItem of list) {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
          results.push({ applied: false, reason: 'invalid' });
          continue;
        }
        const candidate = { ...rawItem };
        if (candidate.action === 'withdraw' && typeof candidate.targetId === 'string') {
          const pool = [
            ...(publicState.history ?? []),
            ...(publicState.signature ? [publicState.signature] : []),
            ...(publicState.focus ? [publicState.focus] : []),
            ...(publicState.dynamics ?? []),
          ];
          const matched = pool.find(r => r && (r.id === candidate.targetId || opaqueLifeId(companionId, r.id) === candidate.targetId));
          if (matched) candidate.targetId = matched.id;
        }

        if (candidate.action === 'publish') {
          const candSources = Array.isArray(candidate.sourceIds) ? candidate.sourceIds : null;
          if (
            publishContextBlocked
            || !candSources
            || candSources.length > 12
            || (uniqueRequired !== null && !uniqueRequired.every(r => candSources.includes(r)))
          ) {
            results.push({ applied: false, reason: 'unverified_sources' });
            continue;
          }
        }

        const cleanAllowed = candidate.action === 'withdraw' ? [] : uniqueAllowed;
        const nextOrder = Math.max(lastOrder, publicState.lastOrder ?? 0) + 1;
        const res = reducePublic(publicState, candidate, {
          fence,
          enabled: true,
          authorized: true,
          settled: true,
          test: false,
          replayed: false,
          root,
          order: nextOrder,
          at,
          expectedRevision: publicState.revision,
          allowedSourceIds: cleanAllowed,
          sourceUsable,
          operationSeen,
        });
        if (res.applied) {
          publicState = res.state;
          lastOrder = nextOrder;
          publicRev += 1;
          appliedCount += 1;
          saveOp.run(companionId, res.operationId, res.withdrawnId ? 'withdrawn' : 'applied', at);
          results.push({
            applied: true,
            type: rawItem.type,
            action: rawItem.action,
            eventId: res.event ? opaqueLifeId(companionId, res.event.eventId) : null,
            withdrawnId: res.withdrawnId ? opaqueLifeId(companionId, res.withdrawnId) : null,
          });
        } else {
          results.push({ applied: false, reason: res.reason });
        }
      }

      if (appliedCount > 0) {
        this.#db.prepare(`
          INSERT INTO persona_life_state(companion_id, schema_version, life_revision, public_revision, last_public_order, config_epoch, dirty, life_data, public_data, updated_at)
          VALUES(?, 1, ?, ?, ?, ?, 0, ?, ?, ?)
          ON CONFLICT(companion_id) DO UPDATE SET
            public_revision=excluded.public_revision,
            last_public_order=excluded.last_public_order,
            config_epoch=excluded.config_epoch,
            dirty=0,
            public_data=excluded.public_data,
            updated_at=excluded.updated_at
        `).run(companionId, lifeRev, publicRev, lastOrder, fence.configEpoch, lifeData, JSON.stringify(publicState), at);

        const opCount = this.#db.prepare('SELECT COUNT(*) n FROM persona_public_ops WHERE companion_id=?').get(companionId)?.n ?? 0;
        if (opCount > MAX_STORED_PUBLIC_OPS) {
          const drop = opCount - MAX_STORED_PUBLIC_OPS;
          this.#db.prepare(`
            DELETE FROM persona_public_ops
            WHERE rowid IN (SELECT rowid FROM persona_public_ops WHERE companion_id=? ORDER BY created_at ASC, rowid ASC LIMIT ?)
          `).run(companionId, drop);
        }
      }

      return { appliedCount, results, revision: publicRev };
    });
  }

  /**
   * Validates and stores a real settled business receipt inside SQLite,
   * deduplicating strictly by (companionId, root, phase).
   */
  recordLifeReceipt(companionId, receipt, { fence, now = Date.now(), sourceUsable = () => true } = {}) {
    if (!validId(companionId) || !validFence(fence)) return { recorded: false };
    const normalized = normalizeReceipt(receipt, { fence, now, sourceUsable });
    if (!normalized) return { recorded: false };
    return this.#tx(() => {
      const info = this.#db.prepare(`
        INSERT OR IGNORE INTO persona_life_receipts(companion_id, root, phase, receipt_id, kind, occurred_at, status, source_ids, valid)
        VALUES(?,?,?,?,?,?,?,?, 1)
      `).run(
        companionId,
        receipt.root,
        receipt.phase,
        receipt.receiptId,
        receipt.kind,
        receipt.at,
        receipt.status,
        JSON.stringify(receipt.sourceIds ?? []),
      );
      if (info.changes > 0) {
        const count = this.#db.prepare('SELECT COUNT(*) n FROM persona_life_receipts WHERE companion_id=?').get(companionId)?.n ?? 0;
        if (count > MAX_STORED_RECEIPTS_PER_COMPANION) {
          this.#db.prepare(`
            DELETE FROM persona_life_receipts
            WHERE seq IN (SELECT seq FROM persona_life_receipts WHERE companion_id=? ORDER BY occurred_at ASC, seq ASC LIMIT ?)
          `).run(companionId, count - MAX_STORED_RECEIPTS_PER_COMPANION);
        }
      }
      return { recorded: info.changes > 0, event: normalized };
    });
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
      ...(g.effectiveAt && g.effectiveAt !== g.createdAt ? { effectiveAt: g.effectiveAt } : {}),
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

  /**
   * Exports portable V3.1 persona-life / public expression / receipt ledger state.
   * Returns null when no V3.1 records exist so v1/v2 snapshots stay byte-identical.
   */
  exportPortableLife(companionId, { validMessageIds = null } = {}) {
    this.#ready();
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    const snap = this.readPersonaLife(companionId);
    const receipts = this.listLifeReceipts(companionId, { limit: 200 });
    const ops = this.#db.prepare(
      'SELECT operation_id, status, created_at FROM persona_public_ops WHERE companion_id=? ORDER BY created_at DESC, rowid DESC LIMIT 128',
    ).all(companionId);

    const hasLife = Boolean(snap.lifeState || snap.publicState || receipts.length || ops.length);
    if (!hasLife) return null;
    if (snap.dirty) fail('SYNC_COMPANION_BUSY');

    const usable = sourceId => !validMessageIds || validMessageIds.has(sourceId);
    let cleanPublic = snap.publicState;
    if (cleanPublic && validMessageIds) {
      const keepRec = r => r && (r.sourceIds ?? []).every(usable);
      cleanPublic = {
        ...cleanPublic,
        signature: keepRec(cleanPublic.signature) ? cleanPublic.signature : null,
        focus: keepRec(cleanPublic.focus) ? cleanPublic.focus : null,
        dynamics: (cleanPublic.dynamics ?? []).filter(keepRec).slice(0, LIFE_POLICY.maxDynamic),
        history: (cleanPublic.history ?? []).filter(keepRec).slice(0, LIFE_POLICY.maxPublicHistory),
      };
    }

    const filteredReceipts = receipts
      .filter(r => (r.sourceIds ?? []).every(usable))
      .slice(0, 200)
      .map(r => ({
        root: r.root,
        phase: r.phase,
        receiptId: r.receiptId,
        kind: r.kind,
        at: r.at,
        status: r.status,
        sourceIds: r.sourceIds,
      }));

    return {
      schemaVersion: 1,
      configEpoch: snap.configEpoch ?? 0,
      lifeRevision: snap.lifeRevision ?? 0,
      publicRevision: snap.publicRevision ?? 0,
      lastPublicOrder: snap.lastPublicOrder ?? 0,
      lifeState: snap.lifeState ?? null,
      publicState: cleanPublic ?? null,
      publicOps: ops.map(o => ({ operationId: o.operation_id, status: o.status, createdAt: o.created_at })),
      receipts: filteredReceipts,
    };
  }

  importPortable(companionId, portable, { memoryRevision = 0, personaRevision = 1, configEpoch = null, profile = null } = {}) {
    if (!validId(companionId)) fail('COMPANION_INVALID_ID');
    if (!portable) return null;
    return this.#tx(() => {
      this.#purgeAffectInTx(companionId);
      const insertEv = this.#db.prepare(`
        INSERT OR IGNORE INTO affect_event(companion_id, stable_root, phase, observed_at, kind, target_root, status, proposal, audit, source_deps, algorithm_version)
        VALUES(?,?,?,?,?,?, 'active', ?, '{}', ?,?)
      `);
      const insertSrc = this.#db.prepare('INSERT OR IGNORE INTO affect_event_sources(companion_id, source_id, event_seq) VALUES(?,?,?)');
      for (const ev of portable.events ?? []) {
        const res = insertEv.run(
          companionId, ev.stableRoot, ev.phase, ev.observedAt, ev.kind, ev.targetRoot ?? null,
          JSON.stringify(ev.proposal), JSON.stringify(ev.sourceDeps ?? []), ev.algorithmVersion ?? portable.algorithmVersion ?? AFFECT_ALGORITHM_VERSION,
        );
        const seq = Number(res.lastInsertRowid);
        if (seq > 0) for (const dep of ev.sourceDeps ?? []) insertSrc.run(companionId, dep, seq);
      }
      const insertGrowth = this.#db.prepare(`
        INSERT OR IGNORE INTO affect_growth_changes(change_id, companion_id, review_id, trait_key, target_value, previous_value, delta, source_roots, status, created_at, effective_at, short_label)
        VALUES(?,?,?,?,?,?,?,?, 'active', ?,?,?)
      `);
      for (const g of portable.growthChanges ?? []) {
        insertGrowth.run(
          g.changeId, companionId, g.reviewId, g.traitKey, g.targetValue, g.previousValue, g.delta,
          JSON.stringify(g.sourceRoots ?? []), g.createdAt, g.effectiveAt ?? g.createdAt, g.shortLabel,
        );
      }
      const rebuilt = this.#rebuildInTx(companionId, { memoryRevision, personaRevision, profile, importedMoodBaseline: portable.baseline?.moodValence, now: portable.asOf ?? Date.now() });
      rebuilt.affectRevision = Math.max(rebuilt.affectRevision, portable.affectRevision ?? 0);
      rebuilt.growthRevision = Math.max(rebuilt.growthRevision, portable.growthRevision ?? 0);
      if (Number.isSafeInteger(configEpoch) && configEpoch >= 0) rebuilt.configEpoch = configEpoch;
      this.#saveStateRow(companionId, rebuilt);
      return rebuilt;
    });
  }

  importPortableLife(companionId, portableLife, { fence, now = Date.now() } = {}) {
    if (!validId(companionId) || !validFence(fence) || fence.personaId !== companionId) fail('COMPANION_INVALID_INPUT');
    return this.#tx(() => {
      this.#purgeLifeInTx(companionId);
      if (!portableLife) return null;
      const remapActivity = act => (act && typeof act === 'object' ? { ...act } : act);
      let lifeState = portableLife.lifeState ? {
        ...portableLife.lifeState,
        fence: { ...fence },
        current: remapActivity(portableLife.lifeState.current),
        history: (portableLife.lifeState.history ?? []).map(remapActivity),
      } : null;
      let publicState = portableLife.publicState ? {
        ...portableLife.publicState,
        fence: { ...fence },
      } : null;

      this.#db.prepare(`
        INSERT INTO persona_life_state(companion_id, schema_version, life_revision, public_revision, last_public_order, config_epoch, dirty, life_data, public_data, updated_at)
        VALUES(?, 1, ?, ?, ?, ?, 0, ?, ?, ?)
      `).run(
        companionId,
        portableLife.lifeRevision ?? 0,
        portableLife.publicRevision ?? 0,
        portableLife.lastPublicOrder ?? 0,
        fence.configEpoch,
        lifeState ? JSON.stringify(lifeState) : null,
        publicState ? JSON.stringify(publicState) : null,
        now,
      );

      const insOp = this.#db.prepare('INSERT OR IGNORE INTO persona_public_ops(companion_id, operation_id, status, created_at) VALUES(?,?,?,?)');
      for (const op of portableLife.publicOps ?? []) {
        insOp.run(companionId, op.operationId, op.status, op.createdAt);
      }

      const insRec = this.#db.prepare(`
        INSERT OR IGNORE INTO persona_life_receipts(companion_id, root, phase, receipt_id, kind, occurred_at, status, source_ids, valid)
        VALUES(?,?,?,?,?,?,?,?, 1)
      `);
      for (const r of [...(portableLife.receipts ?? [])].reverse()) {
        insRec.run(companionId, r.root, r.phase, r.receiptId, r.kind, r.at, r.status, JSON.stringify(r.sourceIds ?? []));
      }

      this.#db.prepare('UPDATE affect_state SET config_epoch=? WHERE companion_id=?').run(fence.configEpoch, companionId);
      return { lifeState, publicState };
    });
  }

  #purgeAffectInTx(companionId) {
    this.#db.prepare('DELETE FROM affect_event_sources WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM affect_event WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM affect_growth_changes WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM affect_state WHERE companion_id=?').run(companionId);
  }

  #purgeLifeInTx(companionId) {
    this.#db.prepare('DELETE FROM persona_public_ops WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM persona_life_receipts WHERE companion_id=?').run(companionId);
    this.#db.prepare('DELETE FROM persona_life_state WHERE companion_id=?').run(companionId);
  }

  #purgeInTx(companionId) {
    this.#purgeAffectInTx(companionId);
    this.#purgeLifeInTx(companionId);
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
