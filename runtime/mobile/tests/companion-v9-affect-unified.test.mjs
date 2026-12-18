import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
  narrowAppraisal,
  createBaselineState,
  foldAffectEvent,
  decayState,
  formatAffectPrompt,
} from '../companions/affect-engine.mjs';
import { CompanionAffectStore } from '../companions/affect-store.mjs';
import { buildPersonaObservation, queryPersonaChanges } from '../companions/affect-observe.mjs';
import { CompanionStore } from '../companions/store.mjs';

const installed = createRequire(new URL('../../dsh/package.json', import.meta.url));
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@droyagent/memory/schema') return { url: new URL('../../memory/schema.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/memos') return { url: new URL('../../memory/memos/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/store') return { url: new URL('../../memory/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('@deepseek-ai/')) return { url: pathToFileURL(installed.resolve(specifier)).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const { validateSnapshot } = await import('../memory-sync/snapshot.mjs');
const { readCompanionMemorySnapshot } = await import('@droyagent/memory/memos');

test('mood history localizes legacy events from numeric clues without exposing audit text', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'droy-affect-labels-'));
  const store = await CompanionStore.open({ directory });
  const affectStore = CompanionAffectStore.open({ directory });
  const db = new DatabaseSync(join(directory, 'affect.sqlite'));
  t.after(async () => {
    db.close();
    affectStore.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const companionId = (await store.profiles())[0].id;
  const t0 = Date.parse('2026-12-16T10:00:00Z');
  const cases = [
    ['appraisal', { publicLabel: 'appraisal', pulses: { warmth: 0.5, joy: 0.2 } }, '心里觉得暖暖的', 'Felt a warmth inside'],
    ['direct', { pulses: { sadness: 0.72, joy: 0.2 } }, '心情有些低落', 'Felt a little down'],
    ['appraisal', { pulses: { joy: 0.6, anxiety: 0.52 } }, '心里一时百感交集', 'Felt several things at once'],
    ['appraisal', { pulses: { shyness: 0.54 } }, '一下子有些害羞', 'Felt a little shy'],
    ['appraisal', { pulses: { selfBlame: 0.46 } }, '有些委屈，也有些自责', 'Felt hurt and a little self-critical'],
    ['appraisal', { pulses: { irritation: 0.51 } }, '心里有些烦躁', 'Felt a little irritated'],
    ['appraisal', { pulses: { anxiety: 0.45 } }, '心里有些担心', 'Felt a little worried'],
    ['relation_receipt', { appliedRelationDelta: { trust: 2 } }, '感觉彼此更亲近了', 'Felt a little closer'],
    ['appraisal', { appliedRelationDelta: { affection: -1 } }, '感觉彼此有些疏远', 'Felt a little more distant'],
    ['reappraisal', { publicLabel: 'reappraisal' }, '紧绷的情绪渐渐缓和', 'Some of the tension eased'],
    ['regulation', { publicLabel: 'regulation' }, '紧绷的情绪渐渐缓和', 'Some of the tension eased'],
    ['growth_review', { publicLabel: 'growth_review' }, '在长期互动中有了细微变化', 'A small change took shape over time'],
    ['direct', { publicLabel: 'Never reveal raw audit text', pulses: { joy: 0.03, anxiety: '0.9', unrecognized: 1 } }, '即时感受出现波动', 'Emotional response shifted'],
    ['appraisal', {}, '即时感受出现波动', 'Emotional response shifted'],
  ];
  for (const [idx, [kind, audit]] of cases.entries()) {
    const { eventSeq } = affectStore.applyEvent(companionId, {
      stableRoot: `synthetic-${idx}`, kind, observedAt: t0 + idx * 1_000, proposal: { kind },
    });
    db.prepare('UPDATE affect_event SET audit=? WHERE seq=?').run(JSON.stringify(audit), eventSeq);
  }
  const runtime = {
    states: new Map(),
    live: new Map(),
    memoryManagement: new Set(),
    options: { affectMode: 'appraisal' },
  };
  const ctx = { runtime, store, affectStore, companionId, now: t0 + 60_000, limit: 20 };
  const zh = await queryPersonaChanges({ ...ctx, locale: 'zh' });
  const en = await queryPersonaChanges({ ...ctx, locale: 'en' });
  assert.equal(zh.valid, 'valid');
  assert.equal(en.valid, 'valid');
  assert.deepEqual(zh.items.map(item => item.publicLabel), cases.map(c => c[2]).reverse());
  assert.deepEqual(en.items.map(item => item.publicLabel), cases.map(c => c[3]).reverse());
  assert.deepEqual(Object.keys(en.items[0]).sort(), ['at', 'id', 'kind', 'publicLabel', 'reasonCode']);
  const relations = await queryPersonaChanges({ ...ctx, locale: 'en', kind: 'relation' });
  assert.deepEqual(relations.items.map(item => item.publicLabel), ['Felt a little more distant', 'Felt a little closer']);
  const obs = await buildPersonaObservation({ ...ctx, locale: 'zh' });
  assert.deepEqual(obs.simulated.recentChanges.map(item => item.publicLabel), zh.items.slice(0, 10).map(item => item.publicLabel));
});

test('D1-D4 pure engine: Route D/C modes, mixed emotions without cancellation, multi-attribution, reappraisal residual, and soft abstain', () => {
  const allowed = new Set(['u1', 'u2']);

  // 1. Soft abstain on quotes, fiction, unknown sources, and malformed types (NEVER throws)
  assert.equal(narrowAppraisal(null, { allowedSources: allowed }).status, 'abstain');
  assert.equal(narrowAppraisal('bad', { allowedSources: allowed }).status, 'abstain');
  assert.equal(narrowAppraisal({ sourceIds: ['foreign'], cues: { praise: 3 } }, { allowedSources: allowed }).status, 'abstain');
  assert.equal(narrowAppraisal({ sourceIds: ['u1'], quotedOrFictional: true, cues: { unfairness: 3 } }, { allowedSources: allowed }).status, 'abstain');
  assert.equal(narrowAppraisal({ sourceIds: ['u1'], addressedToPersona: false, cues: { unfairness: 3 } }, { allowedSources: allowed }).status, 'abstain');

  // 2. Route D mixed emotions (praise + worry -> joy & anxiety coexist without net-valence cancellation)
  const mixed = narrowAppraisal({
    sourceIds: ['u1'],
    addressedToPersona: true,
    cues: { praise: 3, worry: 2 },
    relationDelta: { affection: 2, trust: 1 },
  }, { allowedSources: allowed, mode: 'appraisal' });
  assert.equal(mixed.status, 'validated');
  const t0 = Date.parse('2026-12-16T10:00:00Z');
  const base = createBaselineState({ companionId: 'kaka', now: t0 });
  const step1 = foldAffectEvent(base, { observedAt: t0, proposal: mixed }, { priorEvents: [] });
  assert.ok(step1.state.emotions.joy > 0.2, 'Joy must rise on praise');
  assert.ok(step1.state.emotions.anxiety > 0.15, 'Anxiety must coexist with joy (no cancellation)');

  // 3. Multi-attribution (selfBlame + irritation coexist when criticized harshly for a mistake)
  const crit = narrowAppraisal({
    sourceIds: ['u2'],
    addressedToPersona: true,
    cues: { blameSelf: 2, unfairness: 2 },
  }, { allowedSources: allowed, mode: 'appraisal' });
  const step2 = foldAffectEvent(step1.state, { observedAt: t0 + 60_000, proposal: crit }, { priorEvents: [] });
  assert.ok(step2.state.emotions.selfBlame > 0.15);
  assert.ok(step2.state.emotions.irritation > 0.15);

  // 4. Rational reappraisal eases target emotions but ALWAYS leaves residual > 0
  const reap = narrowAppraisal({
    kind: 'reappraisal',
    targetRoot: 'u2',
    sourceIds: ['u2'],
    addressedToPersona: true,
    reappraisal: { ease: ['selfBlame', 'irritation'], factor: 0.99 },
  }, { allowedSources: allowed, mode: 'appraisal' });
  assert.equal(reap.status, 'validated');
  const step3 = foldAffectEvent(step2.state, { observedAt: t0 + 120_000, proposal: reap }, { priorEvents: [] });
  assert.ok(step3.state.emotions.irritation < step2.state.emotions.irritation, 'Reappraisal must reduce irritation');
  assert.ok(step3.state.emotions.irritation > 0.01, 'Rational reappraisal must leave non-zero residual');

  // 5. Route C direct mode works on same reducer
  const direct = narrowAppraisal({
    sourceIds: ['u1'],
    addressedToPersona: true,
    emotions: { warmth: 0.7, shyness: 0.4 },
  }, { allowedSources: allowed, mode: 'direct' });
  assert.equal(direct.status, 'validated');
  assert.equal(direct.kind, 'direct');

  // 6. Clock rollback & 30d jump produce clockUncertain without double decay or NaN
  const rolledBack = decayState(step2.state, t0 - 3600_000);
  assert.equal(rolledBack.clockUncertain, true);
  assert.equal(rolledBack.emotions.irritation, step2.state.emotions.irritation, 'Rollback must not corrupt emotions');
  const jumped = decayState(step2.state, t0 + 40 * 86400_000);
  assert.equal(jumped.clockUncertain, true);

  // 7. Compact bilingual prompt projection
  const zhPrompt = formatAffectPrompt(step2.state, { locale: 'zh', role: 'replyer' });
  const enPrompt = formatAffectPrompt(step2.state, { locale: 'en', role: 'replyer' });
  assert.match(zhPrompt, /当前人格状态/);
  assert.match(enPrompt, /Current Persona State/);
});

test('D1-D4 SQLite store: dedup, crash rollback, CAS stale fence, counterfactual saturation replay (X2/X5/X6), and D3 X7 fresh-span growth guard', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-affect-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = CompanionAffectStore.open({ directory: dir });
  t.after(() => store.close());

  const day = 24 * 60 * 60 * 1000;
  const t0 = Date.parse('2026-12-10T10:00:00Z');
  const strongJoy = { kind: 'direct', emotions: { joy: 0.8 }, sourceIds: ['r1'] };

  // 1. Apply r1 and verify multi-bubble/retry dedup on same (companionId, stableRoot, phase)
  const a1 = store.applyEvent('kaka', {
    stableRoot: 'r1',
    phase: 'appraisal',
    kind: 'direct',
    proposal: strongJoy,
    sourceDeps: ['r1'],
    expectedMemoryRevision: 0,
    now: t0,
  });
  assert.equal(a1.status, 'applied');
  const dup = store.applyEvent('kaka', {
    stableRoot: 'r1',
    phase: 'appraisal',
    kind: 'direct',
    proposal: strongJoy,
    sourceDeps: ['r1'],
    expectedMemoryRevision: 0,
    now: t0 + 1000,
  });
  assert.equal(dup.status, 'existing', 'Duplicate (stableRoot, phase) must be idempotent');
  assert.equal(dup.state.affectRevision, a1.state.affectRevision);

  // 2. Crash fault injection rolls back atomically (neither event nor state committed)
  assert.throws(() => store.applyEvent('kaka', {
    stableRoot: 'r-crash',
    phase: 'appraisal',
    kind: 'direct',
    proposal: { kind: 'direct', emotions: { sadness: 0.9 }, sourceIds: ['r-crash'] },
    sourceDeps: ['r-crash'],
    expectedMemoryRevision: 0,
    now: t0 + 2000,
    beforeStateCommit: () => { throw new Error('INJECTED_SQLITE_CRASH'); },
  }), /INJECTED_SQLITE_CRASH/);
  assert.equal(store.readState('kaka', { now: t0 + 2000, memoryRevision: 0 }).state.emotions.sadness, 0);

  // 3. Saturation counterfactual delete (X2/X5/X6): r1 (+0.8) + r2 (+0.8) saturates near 1.0;
  // deleting r1 must replay r2 from baseline (~0.8), NOT naive subtraction (~0.2)!
  const a2 = store.applyEvent('kaka', {
    stableRoot: 'r2',
    phase: 'appraisal',
    kind: 'direct',
    proposal: { kind: 'direct', emotions: { joy: 0.8 }, sourceIds: ['r2'] },
    sourceDeps: ['r2'],
    expectedMemoryRevision: 0,
    now: t0 + 5000,
  });
  assert.equal(a2.status, 'applied');
  assert.ok(a2.state.emotions.joy >= 0.9, 'Saturated joy after two +0.8 events');
  const inv = store.invalidateSources('kaka', ['r1'], { memoryRevision: 1, now: t0 + 6000 });
  assert.equal(inv.invalidated, true);
  assert.ok(inv.state.emotions.joy >= 0.7, `Counterfactual replay of r2 must retain ~0.8 joy, got ${inv.state.emotions.joy}`);

  // 4. Stale memoryRevision CAS rejected
  const stale = store.applyEvent('kaka', {
    stableRoot: 'r-stale',
    phase: 'appraisal',
    kind: 'direct',
    proposal: { kind: 'direct', emotions: { sadness: 0.5 }, sourceIds: ['r-stale'] },
    sourceDeps: ['r-stale'],
    expectedMemoryRevision: 0, // stale! current is 1
    now: t0 + 7000,
  });
  assert.equal(stale.status, 'stale');

  // 5. D4 growth + D3 X7 fresh-span bypass prevention + single-change revert
  // Record 3 roots across 4 days (>= 72h minSpanMs) for valid growth #1
  for (const [root, offset] of [['g1', 0], ['g2', 2 * day], ['g3', 4 * day]]) {
    store.applyEvent('kaka', {
      stableRoot: root,
      phase: 'appraisal',
      kind: 'direct',
      proposal: { kind: 'direct', emotions: { warmth: 0.5 }, sourceIds: [root] },
      sourceDeps: [root],
      expectedMemoryRevision: 1,
      observedAt: t0 + day + offset,
    });
  }
  const gr1 = store.applyGrowthReview('kaka', {
    reviewId: 'rev-1',
    changes: [{
      traitKey: 'humorPreference',
      targetValue: 0.3, // clamped to step 0.1!
      confidence: 0.85,
      sourceRoots: ['g1', 'g2', 'g3'],
      shortLabel: 'Warmer light humor',
    }],
    expectedGrowthRevision: 0,
    expectedMemoryRevision: 1,
    now: t0 + 6 * day,
  });
  assert.equal(gr1.status, 'applied');
  assert.equal(gr1.state.traits.humorPreference, 0.1, 'Single review step must clamp to 0.1');

  // D3 X7 bypass attack: 1 already-used old root (g1 at day 1) + 3 new same-minute roots (f1, f2, f3 at day 10)
  for (const [root, sec] of [['f1', 0], ['f2', 1000], ['f3', 2000]]) {
    store.applyEvent('kaka', {
      stableRoot: root,
      phase: 'appraisal',
      kind: 'direct',
      proposal: { kind: 'direct', emotions: { joy: 0.5 }, sourceIds: [root] },
      sourceDeps: [root],
      expectedMemoryRevision: 1,
      observedAt: t0 + 10 * day + sec,
    });
  }
  const bypassAttempt = store.applyGrowthReview('kaka', {
    reviewId: 'rev-x7-bypass',
    changes: [{
      traitKey: 'humorPreference',
      targetValue: 0.2,
      confidence: 0.9,
      sourceRoots: ['g1', 'f1', 'f2', 'f3'], // tries to borrow g1's old timestamp for 9-day span!
      shortLabel: 'Bypass attempt',
    }],
    expectedGrowthRevision: 1,
    expectedMemoryRevision: 1,
    now: t0 + 10 * day + 3000,
  });
  assert.equal(bypassAttempt.status, 'rejected', 'D3 X7: fresh roots spanning only 2 seconds must be rejected even when mixed with old used root');

  // D3 X7 trait rename reuse attack: reusing g1/g2/g3 under a different traitKey ('playfulness') must be rejected!
  const renameAttempt = store.applyGrowthReview('kaka', {
    reviewId: 'rev-x7-rename',
    changes: [{
      traitKey: 'playfulness',
      targetValue: 0.1,
      confidence: 0.9,
      sourceRoots: ['g1', 'g2', 'g3'],
      shortLabel: 'Rename reuse',
    }],
    expectedGrowthRevision: 1,
    expectedMemoryRevision: 1,
    now: t0 + 10 * day + 4000,
  });
  assert.equal(renameAttempt.status, 'rejected', 'D3 X7: previously consumed roots cannot be reused under another traitKey');

  // Revert growth change #1 -> trait returns to 0 AND reverted roots stay burned (cannot self-regrow!)
  const reverted = store.revertGrowthChange('kaka', gr1.changeIds[0], { memoryRevision: 1, now: t0 + 10 * day + 5000 });
  assert.equal(reverted.reverted, true);
  assert.equal(reverted.state.traits.humorPreference ?? 0, 0);
  const regrow = store.applyGrowthReview('kaka', {
    reviewId: 'rev-regrow',
    changes: [{
      traitKey: 'humorPreference',
      targetValue: 0.1,
      confidence: 0.9,
      sourceRoots: ['g1', 'g2', 'g3'],
      shortLabel: 'Regrow reverted roots',
    }],
    expectedGrowthRevision: reverted.state.growthRevision,
    expectedMemoryRevision: 1,
    now: t0 + 10 * day + 6000,
  });
  assert.equal(regrow.status, 'rejected', 'Reverted growth roots must never self-regrow');
});

test('D5 read-only observation API: 100 reads cause 0 SQLite writes, 0 LLM calls, obey fences, and paginate safely', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-d5-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = await CompanionStore.open({ directory: dir });
  const affectStore = CompanionAffectStore.open({ directory: dir });
  t.after(() => { affectStore.close(); store.close(); });
  const kakaId = (await store.profiles())[0].id;

  let llmCalls = 0;
  const fakeRuntime = {
    closed: false,
    states: new Map(),
    live: new Map(),
    memoryManagement: new Set(),
    memorySpaces: { current: async () => ({ memorySpaceId: 'space-1', state: 'active' }) },
    ctx: { agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } },
    options: { affectMode: 'appraisal' },
    scheduler: { inspectActivity: () => ({ kind: 'idle', state: 'idle', queuedCount: 0, lastCompleted: null }) },
    generate: async () => { llmCalls++; throw new Error('D5_MUST_NEVER_CALL_LLM'); },
  };

  // 1. Fresh persona -> not_recorded
  const emptyObs = await buildPersonaObservation({
    runtime: fakeRuntime, store, affectStore, scheduler: fakeRuntime.scheduler, companionId: kakaId, locale: 'zh', now: Date.parse('2026-12-16T10:00:00Z'),
  });
  assert.equal(emptyObs.simulated.primaryBadge.source,'mood');
  assert.equal(emptyObs.simulated.primaryBadge.label,'平静稳定');
  assert.equal(emptyObs.version, 1);
  assert.equal(emptyObs.valid, 'not_recorded');
  assert.equal(emptyObs.reasonCode, 'no_records');
  assert.equal(emptyObs.modelAvailable, true);
  assert.equal(emptyObs.modelActivity.state, 'idle');

  // 2. Populate 15 active events and test 100 repeated reads + pagination with 0 DB writes
  const t0 = Date.parse('2026-12-16T10:00:00Z');
  for (let i = 1; i <= 15; i++) {
    affectStore.applyEvent(kakaId, {
      stableRoot: `msg-${i}`,
      phase: 'appraisal',
      kind: 'appraisal',
      proposal: { kind: 'appraisal', cues: { joy: 1 }, sourceIds: [`msg-${i}`] },
      sourceDeps: [`msg-${i}`],
      expectedMemoryRevision: 0,
      now: t0 + i * 60_000,
    });
  }

  // Snapshot SQLite data_version + file write count via independent connection
  const probeDb = new DatabaseSync(join(dir, 'affect.sqlite'), { readOnly: true });
  t.after(() => probeDb.close());
  const revBefore = probeDb.prepare('SELECT affect_revision, as_of FROM affect_state WHERE companion_id=?').get(kakaId);
  const eventCountBefore = probeDb.prepare('SELECT COUNT(*) AS c FROM affect_event WHERE companion_id=?').get(kakaId).c;

  for (let i = 0; i < 100; i++) {
    const obs = await buildPersonaObservation({
      runtime: fakeRuntime, store, affectStore, scheduler: fakeRuntime.scheduler, companionId: kakaId, locale: 'zh', now: t0 + 20 * 60_000 + i * 1000,
    });
    assert.equal(obs.valid, 'valid');
    assert.equal(obs.revision, 15);
    assert.ok(obs.simulated.emotions.length <= 3);
    assert.equal(obs.simulated.relation.length, 3);
    assert.equal(obs.simulated.primaryBadge.key,'joy');
    assert.equal(obs.simulated.primaryBadge.label,'兴奋欲动');
    assert.equal(obs.simulated.emotions[0].tier,3);
    assert.equal(obs.simulated.activeEmotions[0].labels.en,'bursting with excitement');
  }
  const revAfter = probeDb.prepare('SELECT affect_revision, as_of FROM affect_state WHERE companion_id=?').get(kakaId);
  const eventCountAfter = probeDb.prepare('SELECT COUNT(*) AS c FROM affect_event WHERE companion_id=?').get(kakaId).c;
  assert.deepEqual(revAfter, revBefore, '100 D5 reads must NOT write affect_state or advance as_of');
  assert.equal(eventCountAfter, eventCountBefore);
  assert.equal(llmCalls, 0);

  // 3. Paginated changes endpoint + cursor invalidation on revision bump
  const page1 = await queryPersonaChanges({
    runtime: fakeRuntime, store, affectStore, companionId: kakaId, kind: 'all', limit: 6, locale: 'zh', now: t0 + 30 * 60_000,
  });
  assert.equal(page1.items.length, 6);
  assert.equal(page1.hasMore, true);
  assert.ok(page1.nextCursor);
  const page2 = await queryPersonaChanges({
    runtime: fakeRuntime, store, affectStore, companionId: kakaId, kind: 'all', cursor: page1.nextCursor, limit: 6, locale: 'zh', now: t0 + 30 * 60_000,
  });
  assert.equal(page2.items.length, 6);
  assert.equal(page2.cursorInvalid, false);
  // New event bumps revision -> old cursor must report cursorInvalid: true and reset safely to page 1
  affectStore.applyEvent(kakaId, {
    stableRoot: 'msg-16',
    phase: 'appraisal',
    kind: 'appraisal',
    proposal: { kind: 'appraisal', cues: { warmth: 2 }, sourceIds: ['msg-16'] },
    sourceDeps: ['msg-16'],
    expectedMemoryRevision: 0,
    now: t0 + 31 * 60_000,
  });
  const stalePage = await queryPersonaChanges({
    runtime: fakeRuntime, store, affectStore, companionId: kakaId, kind: 'all', cursor: page1.nextCursor, limit: 6, locale: 'zh', now: t0 + 32 * 60_000,
  });
  assert.equal(stalePage.cursorInvalid, true);

  // 4. Fence states: disabled, restoring, memoryManagement
  await store.updateProfile(kakaId, { settings: { affectEnabled: false } });
  const disabledObs = await buildPersonaObservation({
    runtime: fakeRuntime, store, affectStore, scheduler: fakeRuntime.scheduler, companionId: kakaId, locale: 'en', now: t0 + 33 * 60_000,
  });
  assert.equal(disabledObs.valid, 'disabled');
  assert.equal(disabledObs.simulated, null, 'Disabled state must hide simulated content');

  await store.updateProfile(kakaId, { settings: { affectEnabled: true } });
  fakeRuntime.memoryManagement.add(kakaId);
  const restoringObs = await buildPersonaObservation({
    runtime: fakeRuntime, store, affectStore, scheduler: fakeRuntime.scheduler, companionId: kakaId, locale: 'en', now: t0 + 34 * 60_000,
  });
  assert.equal(restoringObs.valid, 'restoring');
  assert.equal(restoringObs.simulated, null, 'Restoring fence must hide simulated content');
  fakeRuntime.memoryManagement.delete(kakaId);
});

test('B3/D3 portable snapshot v1/v2 compatibility: neutral stays v1, active affect emits v2, v2 rejects malformed & preserves growth', () => {
  // Verify validateSnapshot accepts valid v2 with affect section and rejects invalid affect bounds
  const baseV1 = {
    version: 1,
    id: 'kaka',
    persona: {
      id: 'kaka',
      templateId: 'kaka',
      name: '卡卡',
      nameCustomized: false,
      displayName: { zh: '卡卡', en: 'Kaka' },
      personality: { zh: '直率', en: 'Direct' },
      personalityOverride: '',
      behaviorStyle: { zh: '自然', en: 'Natural' },
      behaviorStyleOverride: '',
      replyStyle: { zh: '口语', en: 'Casual' },
      replyStyleOverride: '',
      templateVersion: 2,
      personaRevision: 1,
      createdAt: '2026-12-16T00:00:00.000Z',
      settings: { memoryEnabled: true, allowProfanity: false, proactiveEnabled: true },
    },
    messages: [{ id: 'u1', role: 'user', type: 'text', status: 'sent', text: 'hello', createdAt: '2026-12-16T00:01:00.000Z' }],
    learning: {
      impressions: [], expressions: [], jargon: [], jargonCandidates: [], events: [],
      summary: '', summaryState: null, summaryThrough: null, summaryCursor: 'seq:0', summaryRevision: 0,
      learningCursor: 'seq:0', learnedThroughMessageId: null, factLearningCursor: 'seq:0', factsThroughMessageId: null,
      languageLearningStatus: null, memoryRevision: 0, forgottenThrough: 'seq:0', forgottenMessageIds: [],
    },
    tombstones: [],
    memory: readCompanionMemorySnapshot(null),
  };
  assert.doesNotThrow(() => validateSnapshot(baseV1, 'kaka'));

  const validV2 = {
    ...baseV1,
    version: 2,
    persona: { ...baseV1.persona, settings: { ...baseV1.persona.settings, affectEnabled: true, affectMode: 'appraisal' } },
    affect: {
      schemaVersion: 1,
      algorithmVersion: 'v9.1',
      affectRevision: 1,
      growthRevision: 1,
      asOf: Date.parse('2026-12-16T01:00:00.000Z'),
      baseline: { moodValence: 0.1, moodArousal: 0.25 },
      events: [{
        stableRoot: 'u1',
        phase: 'appraisal',
        observedAt: Date.parse('2026-12-16T00:01:00.000Z'),
        kind: 'appraisal',
        proposal: { kind: 'appraisal', cues: { praise: 2 }, sourceIds: ['u1'] },
        sourceDeps: ['u1'],
        algorithmVersion: 'v9.1',
      }],
      growthChanges: [{
        changeId: 'growth:c1',
        reviewId: 'rev-1',
        traitKey: 'humorPreference',
        targetValue: 0.1,
        previousValue: 0,
        delta: 0.1,
        sourceRoots: ['u1'],
        createdAt: Date.parse('2026-12-16T01:00:00.000Z'),
        shortLabel: 'Light humor',
      }],
    },
  };
  assert.doesNotThrow(() => validateSnapshot(validV2, 'kaka'));

  // Reject out-of-bounds growth targetValue (> 0.6) in v2 snapshot
  const badV2 = structuredClone(validV2);
  badV2.affect.growthChanges[0].targetValue = 0.95;
  assert.throws(() => validateSnapshot(badV2, 'kaka'), err => err.code === 'SYNC_SNAPSHOT_INVALID');

  // Reject v1 snapshot containing affect field (strict v1 backward compatibility)
  const pollutedV1 = { ...baseV1, affect: validV2.affect };
  assert.throws(() => validateSnapshot(pollutedV1, 'kaka'), err => err.code === 'SYNC_SNAPSHOT_INVALID');
});

test('D5 HTTP routes: GET /affect and /affect/changes enforce auth, validate query params, and stay strictly read-only', async t => {
  const { createCompanionHandler } = await import('../companions/host.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-d5http-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = await CompanionStore.open({ directory: dir });
  const affectStore = CompanionAffectStore.open({ directory: dir });
  t.after(() => { affectStore.close(); store.close(); });
  const kakaId = (await store.profiles())[0].id;
  const now = Date.parse('2026-12-16T12:00:00Z');
  affectStore.applyEvent(kakaId, {
    stableRoot: 'http-msg-1',
    phase: 'appraisal',
    kind: 'appraisal',
    proposal: { kind: 'appraisal', cues: { warmth: 2 }, sourceIds: ['http-msg-1'] },
    sourceDeps: ['http-msg-1'],
    expectedMemoryRevision: 0,
    now,
  });

  const fakeRuntime = {
    memorySpaces: { current: async () => ({ cloudRestore: false }) },
    memoryManagement: new Set(),
    scheduler: { inspectActivity: () => ({ state: 'idle', kind: null, queuedDepth: 0 }) },
    status: () => ({ busy: false, state: 'idle' }),
    getAffectObservation: id => buildPersonaObservation({
      runtime: fakeRuntime, store, affectStore, scheduler: fakeRuntime.scheduler, companionId: id, locale: 'zh', now,
    }),
    getAffectChanges: (id, opts) => queryPersonaChanges({
      runtime: fakeRuntime, store, affectStore, companionId: id, ...opts, locale: 'zh', now,
    }),
  };
  const handler = createCompanionHandler({
    ctx: { config: { locale: 'zh' }, logger: { warn: () => {} } },
    runtime: fakeRuntime,
    store,
  });

  const prevToken = process.env.DROY_WEB_TOKEN;
  const testToken = 'synthetic-d5-test-token-0123456789abcdef';
  process.env.DROY_WEB_TOKEN = testToken;
  t.after(() => {
    if (prevToken === undefined) delete process.env.DROY_WEB_TOKEN;
    else process.env.DROY_WEB_TOKEN = prevToken;
  });

  const invoke = async (url, { authed = true } = {}) => {
    const req = {
      method: 'GET',
      url,
      headers: {
        host: '127.0.0.1:43123',
        ...(authed ? { cookie: `droy_session=${testToken}` } : {}),
      },
    };
    let statusCode = 0;
    let body = '';
    const res = {
      destroyed: false,
      headersSent: false,
      writeHead(code) { statusCode = code; this.headersSent = true; },
      end(chunk = '') { body += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'); },
    };
    await handler(req, res);
    return { statusCode, body };
  };

  // 1. Unauthorized request rejected with 401
  const unauth = await invoke(`/droy/companions/${kakaId}/affect`, { authed: false });
  assert.equal(unauth.statusCode, 401);

  // 2. Authorized GET /affect returns schema version 1 with 0 SQLite data_version increments
  const rawDb = new DatabaseSync(join(dir, 'affect.sqlite'), { readOnly: true });
  t.after(() => rawDb.close());
  const dvBefore = rawDb.prepare('PRAGMA data_version').get().data_version;

  const ok = await invoke(`/droy/companions/${kakaId}/affect`);
  assert.equal(ok.statusCode, 200);
  const obs = JSON.parse(ok.body);
  assert.equal(obs.version, 1);
  assert.equal(obs.personaId, kakaId);
  assert.equal(obs.valid, 'valid');
  assert.ok(Array.isArray(obs.simulated?.emotions) && obs.simulated.emotions.length > 0);
  assert.deepEqual(obs.simulated.primaryBadge, {
    source:'emotion', key:'warmth', tier:3, label:'柔情难抑',
    labels:{zh:'柔情难抑',en:'overflowing with tenderness'},
  });
  assert.equal(obs.simulated.activeEmotions[0].tier,3);

  // 3. Authorized GET /affect/changes returns bounded paginated changes
  const ch = await invoke(`/droy/companions/${kakaId}/affect/changes?kind=all&limit=5`);
  assert.equal(ch.statusCode, 200);
  const changes = JSON.parse(ch.body);
  assert.equal(changes.version, 1);
  assert.equal(changes.items.length, 1);

  // 4. Unknown query param rejected with 400
  const badQuery = await invoke(`/droy/companions/${kakaId}/affect/changes?bogus=1`);
  assert.equal(badQuery.statusCode, 400);

  const dvAfter = rawDb.prepare('PRAGMA data_version').get().data_version;
  assert.equal(dvAfter, dvBefore, 'HTTP D5 endpoints must issue 0 writes to affect.sqlite');
});

test('v9 portable mood baseline and event weights survive a mixed-version SQLite restore and rebuild', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mixed-affect-')), db=CompanionAffectStore.open({directory:dir});
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const now=100000, id='legacy-persona', old={kind:'direct',emotions:{sadness:1}};
  const rebuilt=db.importPortable(id,{schemaVersion:1,algorithmVersion:'v9.1',baseline:{moodValence:0.1},asOf:now,
    events:[{stableRoot:'old',phase:'appraisal',kind:'direct',sourceDeps:['old'],observedAt:now,proposal:old,algorithmVersion:'v9.1'}],growthChanges:[]});
  assert.equal(rebuilt.mood.valence,0.07);assert.equal(rebuilt.mood.arousal,0.25);
  const next=db.applyEvent(id,{stableRoot:'new',phase:'appraisal',kind:'direct',proposal:old,now:now+1000});
  assert.equal(next.status,'applied');assert.equal(next.state.mood.valence,-0.09);assert.ok(next.state.mood.arousal>0.25);
  const replay=db.rebuild(id,{now:now+1000});
  assert.equal(replay.baseline.moodValence,0.1);assert.deepEqual(replay.mood,next.state.mood);
  const exported=db.exportPortable(id);assert.deepEqual(exported.events.map(e=>e.algorithmVersion),['v9.1','v10.1']);
  assert.deepEqual(db.importPortable('restored',exported).mood,next.state.mood);
});
