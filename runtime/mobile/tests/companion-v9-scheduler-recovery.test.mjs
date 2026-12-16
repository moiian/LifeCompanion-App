import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CognitionScheduler } from '../companions/cognition-scheduler.mjs';
import { CompanionStore } from '../companions/store.mjs';
import { CompanionLearning } from '../companions/learning.mjs';
import { CompanionAffectStore } from '../companions/affect-store.mjs';

test('C2 CognitionScheduler: nested Planner -> Replyer sequential leases with 0 deadlock, priority preemption, and detached E drain', async () => {
  const sched = new CognitionScheduler();
  const events = [];

  // 1. Nested logical job (Planner calls companion_reply -> Replyer -> Planner continuation) must NOT deadlock
  await sched.withJob({ companionId: 'kaka', kind: 'planner', backendKey: 'local' }, async () => {
    const lease1 = await sched.acquirePhysicalStream({ backendKey: 'local', kind: 'planner', companionId: 'kaka' });
    events.push('planner-step1-start');
    assert.equal(sched.inspectActivity('kaka').state, 'running');
    assert.equal(sched.inspectActivity('kaka').kind, 'planner');
    lease1.release(); // released BEFORE tool execution!

    await sched.withJob({ companionId: 'kaka', kind: 'replyer', backendKey: 'local' }, async () => {
      const lease2 = await sched.acquirePhysicalStream({ backendKey: 'local', kind: 'replyer', companionId: 'kaka' });
      events.push('replyer-start');
      assert.equal(sched.inspectActivity('kaka').kind, 'replyer');
      lease2.release();
    });

    const lease3 = await sched.acquirePhysicalStream({ backendKey: 'local', kind: 'planner', companionId: 'kaka' });
    events.push('planner-step2-start');
    lease3.release();
  });
  assert.deepEqual(events, ['planner-step1-start', 'replyer-start', 'planner-step2-start']);
  assert.equal(sched.inspectActivity('kaka').state, 'idle');

  // 2. Priority preemption + detached E timeout drain
  const bgAbort = new AbortController();
  const bgLease = await sched.acquirePhysicalStream({
    backendKey: 'local',
    kind: 'memory-learning',
    companionId: 'maimai',
    signal: bgAbort.signal,
  });
  let finishDrain;
  const drainPromise = new Promise(resolve => { finishDrain = resolve; });

  // Foreground chat arrives -> scheduler waits while bg is draining
  let fgAcquired = false;
  const fgPromise = sched.acquirePhysicalStream({
    backendKey: 'local',
    kind: 'replyer',
    companionId: 'kaka',
  }).then(lease => {
    fgAcquired = true;
    return lease;
  });

  // Queue state visible to D5 observation
  await new Promise(r => setTimeout(r, 10));
  assert.equal(fgAcquired, false, 'Foreground must wait until physical backend drains');
  assert.equal(sched.inspectActivity('kaka').state, 'queued');

  // Detach drain (simulating E timeout or aborted background stream still draining on server)
  bgLease.detachDrain(drainPromise);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(fgAcquired, false, 'Foreground must still wait while detached stream is draining');
  assert.equal(sched.inspectActivity('maimai').state, 'draining');

  // Finish drain -> foreground acquires immediately
  finishDrain();
  const fgLease = await fgPromise;
  assert.equal(fgAcquired, true);
  assert.equal(sched.inspectActivity('kaka').state, 'running');
  fgLease.release();
  assert.equal(sched.inspectActivity('kaka').state, 'idle');
});

test('C2 X3 dual-SQLite partial-commit fault injection replays frozen journal plan with 0 duplicate memory records', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-c2x3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = await CompanionStore.open({ directory: dir });
  const affectStore = CompanionAffectStore.open({ directory: dir });
  t.after(() => { affectStore.close(); store.close(); });
  const kakaId = (await store.profiles())[0].id;
  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'm' } });

  await store.appendMessage(kakaId, { id: 'u1', role: 'user', type: 'text', text: 'I love matcha lattes', status: 'sent' });

  const remembered = [];
  let failCursorCommit = true;
  let llmCalls = 0;
  const origUpdateState = store.updateState.bind(store);
  store.updateState = async (id, patch) => {
    const res = await origUpdateState(id, current => {
      const next = typeof patch === 'function' ? patch(current) : patch;
      if (failCursorCommit && next.factLearningCursor && next.factLearningCursor !== current.factLearningCursor) {
        throw Object.assign(new Error('INJECTED_CURSOR_COMMIT_CRASH'), { code: 'INJECTED_CRASH' });
      }
      return next;
    });
    return res;
  };

  const learner = new CompanionLearning({
    store,
    journal: affectStore.journalAdapter(),
    memoryFor: async () => ({
      query: async () => ({ items: [] }),
      sourceRef: id => `im:${kakaId}:${id}`,
      remember: async payload => {
        // Deduplicate by operationId just like real MemOS receipt!
        if (remembered.some(r => r.operationId === payload.operationId)) {
          return { deduplicated: true, operationId: payload.operationId };
        }
        remembered.push(payload);
        return { recordId: 'rec-' + remembered.length, operationId: payload.operationId };
      },
    }),
    generate: async () => {
      llmCalls++;
      return JSON.stringify({
        impressions: [],
        expressions: [],
        jargon: [],
        memories: [{
          kind: 'preference',
          claimType: 'statement',
          text: llmCalls === 1 ? 'Likes matcha lattes' : 'Paraphrased matcha preference on second call',
          sourceIds: ['u1'],
          evidence: [{ sourceId: 'u1', quote: 'I love matcha lattes' }],
        }],
      });
    },
    getProfile: id => store.getProfile(id),
    getLocale: () => 'en',
    getStickers: () => [],
    options: { factLearningUserMessages: 1, learningUserMessages: 99 },
  });

  // Attempt 1: MemOS commits, then cursor commit crashes!
  await assert.rejects(
    () => learner.maintain(kakaId, { maxFactBatches: 1, maxLanguageBatches: 0, maxCompactBatches: 0 }),
    err => err.code === 'INJECTED_CRASH',
  );
  assert.equal(llmCalls, 1);
  assert.equal(remembered.length, 1);
  assert.equal((await store.getState(kakaId)).factLearningCursor ?? 'seq:0', 'seq:0');

  // Even after a NEW message arrives (shifting page.nextAfter!), retry replays the frozen journal plan
  // with 0 extra LLM calls and 0 duplicate MemOS records!
  await store.appendMessage(kakaId, { id: 'u2', role: 'user', type: 'text', text: 'And oolong tea', status: 'sent' });
  failCursorCommit = false;
  await learner.maintain(kakaId, { maxFactBatches: 1, maxLanguageBatches: 0, maxCompactBatches: 0 });
  assert.equal(llmCalls, 1, 'Recovery must reuse frozen staged journal plan with 0 extra LLM calls');
  assert.equal(remembered.length, 1, 'OperationId anchored on (id, after, scope) must prevent duplicate MemOS records');
  assert.notEqual((await store.getState(kakaId)).factLearningCursor, 'seq:0', 'Cursor must advance after replay');
});

test('C2 X6 summary commit uses transactional memoryRevision CAS and rejects stale commit after concurrent invalidate', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-c2x6-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await CompanionStore.open({ directory: dir });
  t.after(() => store.close());
  const kakaId = (await store.profiles())[0].id;
  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'm' } });

  for (let i = 1; i <= 15; i++) {
    await store.appendMessage(kakaId, {
      id: `m-${i}`,
      role: i % 2 ? 'user' : 'assistant',
      type: 'text',
      text: `Long message body ${i} ` + 'x'.repeat(200),
      status: 'sent',
    });
  }

  let invalidatedDuringSummary = false;
  const learner = new CompanionLearning({
    store,
    memoryFor: async () => ({ query: async () => ({ items: [] }), remember: async () => ({}), sourceRef: id => `im:${kakaId}:${id}` }),
    generate: async (_profile, _sys, _input, opts) => {
      if (opts?.kind === 'conversation-summary') {
        // Concurrent invalidate bumps memoryRevision while summary LLM is in flight!
        await store.updateState(kakaId, cur => ({ memoryRevision: (cur.memoryRevision ?? 0) + 1 }));
        invalidatedDuringSummary = true;
        return JSON.stringify({
          topics: [{ text: 'Stale topic from deleted source', sourceIds: ['m-1'] }],
          facts: [],
          openLoops: [],
          commitments: [],
          tone: [],
        });
      }
      return JSON.stringify({ impressions: [], expressions: [], jargon: [], memories: [] });
    },
    getProfile: id => store.getProfile(id),
    getLocale: () => 'en',
    getStickers: () => [],
    options: { factLearningUserMessages: 99, learningUserMessages: 99 },
  });

  await learner.maintain(kakaId, { maxFactBatches: 0, maxLanguageBatches: 0, maxCompactBatches: 1, maxContextTokens: 300 });
  assert.equal(invalidatedDuringSummary, true);
  const after = await store.getState(kakaId);
  assert.equal(after.summary ?? '', '', 'Stale summary must NOT overwrite state after concurrent memoryRevision bump');
});
