import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { replayAffectEvents, createBaselineState } from '../companions/affect-engine.mjs';
import { CompanionAffectStore } from '../companions/affect-store.mjs';
import { buildPersonaObservation, queryPersonaTimeline } from '../companions/affect-observe.mjs';
import { CompanionStore } from '../companions/store.mjs';
import { LifeStore } from '../life/store.mjs';
import { LifeService } from '../life/service.mjs';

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

const { CompanionRuntime,replyParameters } = await import('../companions/runtime.mjs');
const { createCompanionHandler } = await import('../companions/host.mjs');
const { captureArchiveFence, captureCompanion, restoreCompanion, validateSnapshot } = await import('../memory-sync/snapshot.mjs');

function makeIntegratedFixture(dir, { replyText = 'First bubble\n<<<BUBBLE>>>\nSecond bubble', generateFn = null, initialClockMs = Date.parse('2026-12-16T10:00:00Z') } = {}) {
  let clockMs = initialClockMs;
  const handlers = new Map();
  const agents = new Map();
  const emitted = [];
  let llmCalls = 0;

  const ctx = {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
      return () => {};
    },
    emit: (name, ...args) => {
      emitted.push({ name, args });
      for (const fn of handlers.get(name) ?? []) fn(...args);
    },
    get: () => null,
    provide: () => () => {},
    workingDirectory: { defaultDirectory: join(dir, 'default-ws') },
    workspaceRegistry: {
      list: () => [{ id: 'default-ws', path: join(dir, 'default-ws') }],
      get: id => ({ id, setTitle: async () => {}, attachSession: async () => {} }),
      create: async (path, title) => ({ id: 'ws-' + Math.random().toString(36).slice(2, 8), path, title, setTitle: async () => {}, attachSession: async () => {} }),
      initializeDefault: async () => ({ id: 'default-ws', setTitle: async () => {} }),
    },
    sessionController: {
      create: async () => ({}), prompt: async () => ({}), fork: async () => ({}),
      selectModel: async () => ({}), rename: async () => ({}), cancel: async () => ({}), updateQueue: async () => ({}),
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'synthetic-model' }) },
    llm: {
      resolveModelInfo: async () => ({ context: { contextWindow: 32768 }, defaultMaxTokens: 2048 }),
      prepareCall: async model => ({
        config: { provider: model.provider, model: model.model, maxTokens: 1024 },
        context: { contextWindow: 32768 },
        stream: async function* (req) {
          llmCalls++;
          const out = generateFn ? await generateFn(req, llmCalls) : replyText;
          yield { type: 'text-delta', text: out };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      }),
    },
    agents: {
      get: id => agents.get(id),
      create: async ({ sessionId, setup }) => {
        const registeredTools = new Map();
        const agent = {
          id: sessionId,
          status: 'idle',
          followups: [],
          registeredTools,
          inbox: { nextTurn: [], nextStep: [], hasPending: false, clear: () => {} },
          whenIdle: async () => {},
          cancel: () => {},
          followup: msg => agent.followups.push(msg),
          steer: msg => agent.followups.push(msg),
          session: { id: sessionId, snapshotEvents: () => [] },
          ctx: {
            on: () => () => {},
            get: () => null,
            effect: () => {},
            systemPrompt: { context: () => {} },
            tools: {
              schemas: () => [],
              restrict: () => {},
              guard: () => {},
              get: name => registeredTools.get(name),
              register: tool => registeredTools.set(tool.name, tool),
            },
          },
        };
        agents.set(sessionId, agent);
        await setup?.(null, agent);
        return { agent, dispose: async () => { agents.delete(sessionId); } };
      },
      resume: async ({ resumeSessionId, setup }) => ctx.agents.create({ sessionId: resumeSessionId, setup }),
    },
    tools: {
      list: () => [],
      get: () => null,
      register: () => () => {},
      execute: async () => ({ content: [] }),
    },
    systemPrompt: { contribute: () => () => {} },
    settings: { get: () => ({}), mutate: async () => ({}) },
    i18n: { locale: () => 'zh' },
    config: { locale: 'zh' },
  };

  return {
    ctx,
    emitted,
    get llmCalls() { return llmCalls; },
    setClock: ms => { clockMs = ms; },
    getClock: async () => ({ now: clockMs, currentTime: new Date(clockMs).toISOString(), timeZone: 'Asia/Shanghai' }),
    agents,
  };
}

test('I2 time-causal replayAffectEvents never back-propagates later growth traits into older events', () => {
  const t0 = Date.parse('2026-12-10T10:00:00Z');
  const day = 86_400_000;
  const base = createBaselineState({ companionId: 'kaka', now: t0 });
  const growthEffective = t0 + 3 * day;
  const evEarly = { seq: 1, stableRoot: 'm1', phase: 'appraisal', observedAt: t0 + day, status: 'active', kind: 'appraisal', proposal: { kind: 'appraisal', cues: { praise: 3 } } };
  const evLate = { seq: 2, stableRoot: 'm2', phase: 'appraisal', observedAt: growthEffective + 60_000, status: 'active', kind: 'appraisal', proposal: { kind: 'appraisal', cues: { praise: 3 } } };
  const growth = [
    { changeId: 'gc-1', status: 'active', traitKey: 'warmthOpenness', targetValue: 0.5, previousValue: 0, delta: 0.5, createdAt: growthEffective, effectiveAt: growthEffective },
  ];

  const earlyWithFutureGrowth = replayAffectEvents(base, [evEarly], growth);
  const earlyWithoutGrowth = replayAffectEvents(base, [evEarly], []);
  assert.deepEqual(earlyWithFutureGrowth.mood, earlyWithoutGrowth.mood, 'Mood before effectiveAt must match pre-growth replay');
  assert.deepEqual(earlyWithFutureGrowth.emotions, earlyWithoutGrowth.emotions, 'Emotions before effectiveAt must not inject future growth');
  assert.deepEqual(earlyWithFutureGrowth.relation, earlyWithoutGrowth.relation, 'Relation before effectiveAt must match pre-growth replay');

  const fullReplay = replayAffectEvents(base, [evEarly, evLate], growth);
  assert.equal(fullReplay.traits.warmthOpenness, 0.1);
  assert.equal(fullReplay.affectRevision, 2);
});

test('I2 maybeRunAffectGrowthReview enforces semantic excerpts, 6h cooldown watermark, and multi-fence CAS', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-i2-growth-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'default-ws'), { recursive: true });

  let capturedInput = null;
  let llmMode = 'empty';
  let onDuringLlm = null;
  const fixture = makeIntegratedFixture(dir, {
    generateFn: async req => {
      capturedInput = req;
      if (onDuringLlm) await onDuringLlm();
      if (llmMode === 'empty') return '{"changes":[]}';
      return JSON.stringify({
        changes: [{
          traitKey: 'humorPreference',
          targetValue: 0.25,
          confidence: 0.9,
          sourceRoots: ['u1', 'u2', 'u3'],
          earliestAt: Date.parse('2026-12-10T09:00:00Z'),
          latestAt: Date.parse('2026-12-12T10:00:00Z'),
          shortLabel: '轻松幽默一些',
        }],
      });
    },
  });

  const store = await CompanionStore.open({ directory: dir });
  const runtime = new CompanionRuntime({
    ctx: fixture.ctx,
    store,
    directory: dir,
    options: { getClock: fixture.getClock, growthCooldownMs: 6 * 3600_000, bubbleDelayMs: 0 },
  });
  await runtime.initialize();
  t.mock.method(runtime,"queueDynamic",()=>{}); // Isolate growth call counts from independent background posts.
  await runtime.start();
  t.after(async () => { await runtime.close(); await store.close(); });

  const kakaId = (await store.profiles())[0].id;
  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'synthetic-model' } });
  const profile = await store.getProfile(kakaId);

  // Case A: affect events exist across >=24h, but NO real messages exist in CompanionStore -> skip with 0 LLM calls.
  const t0 = Date.parse('2026-12-10T09:00:00Z');
  const day = 86_400_000;
  for (const [idx, root] of ['u1', 'u2', 'u3'].entries()) {
    runtime.affectStore.applyEvent(kakaId, {
      stableRoot: root,
      phase: 'appraisal',
      kind: 'appraisal',
      proposal: { kind: 'appraisal', cues: { praise: 2 }, stance: 'supportive', sourceIds: [root] },
      sourceDeps: [root],
      expectedMemoryRevision: 0,
      now: t0 + idx * day,
    });
  }
  const missingMsgRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(missingMsgRes.skipped, true);
  assert.equal(missingMsgRes.reason, 'insufficient_verified_evidence');
  assert.equal(fixture.llmCalls, 0, 'Unverified roots without real messages must not spend LLM calls');

  // Case B: insert verified real user & assistant messages with long content (>160 chars) -> excerpts bounded cleanly.
  const longText = 'A'.repeat(220);
  await store.appendMessage(kakaId, { id: 'u1', role: 'user', type: 'text', text: 'First real praise ' + longText, status: 'sent', createdAt: new Date(t0).toISOString() });
  await store.appendMessage(kakaId, { id: 'a1', role: 'assistant', type: 'text', replyTo: 'u1', text: 'Thanks for telling me!', status: 'sent', createdAt: new Date(t0 + 1000).toISOString() });
  await store.appendMessage(kakaId, { id: 'u2', role: 'user', type: 'text', text: 'Second day appreciation', status: 'sent', createdAt: new Date(t0 + day).toISOString() });
  await store.appendMessage(kakaId, { id: 'u3', role: 'user', type: 'text', text: 'Third day warm feedback', status: 'sent', createdAt: new Date(t0 + 2 * day).toISOString() });

  llmMode = 'empty';
  const emptyRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(emptyRes.reason, 'no_changes');
  assert.equal(fixture.llmCalls, 1);
  const userPayload = JSON.parse(capturedInput.messages[0].content[0].text);
  assert.equal(userPayload.evidence.length, 3);
  assert.ok(userPayload.evidence[0].userExcerpt.length <= 160, 'Excerpt must be bounded <= 160 chars');
  assert.equal(userPayload.evidence[0].assistantExcerpt, 'Thanks for telling me!');
  assert.equal(userPayload.evidence[0].cues.praise, 2);

  // Case C: cooldown watermark blocks immediate retry with 0 LLM calls.
  const cooldownRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(cooldownRes.skipped, true);
  assert.equal(cooldownRes.reason, 'cooldown');
  assert.equal(fixture.llmCalls, 1);

  runtime.affectStore.journalAdapter().delete(kakaId, 'affect_growth_cooldown', 'last');

  // Case D: configEpoch bumps during async LLM generate -> pre-commit fence rejects cleanly.
  llmMode = 'propose';
  onDuringLlm = async () => {
    runtime.affectStore.bumpConfigEpoch(kakaId, { memoryRevision: 0, personaRevision: profile.personaRevision ?? 1, profile });
  };
  const staleRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(staleRes.skipped, true);
  assert.equal(staleRes.reason, 'stale_fence');
  assert.equal(runtime.affectStore.listActiveGrowth(kakaId).length, 0);

  // Clear cooldown again and run cleanly -> applies with effectiveAt >= latest evidence.
  runtime.affectStore.journalAdapter().delete(kakaId, 'affect_growth_cooldown', 'last');
  onDuringLlm = null;
  const appliedRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(appliedRes.status, 'applied');
  assert.equal(runtime.affectStore.listActiveGrowth(kakaId).length, 1);
});

test('I2 settled receipts, independent profile updates after reply & quiet, opaque IDs, ordinary vs all invalidation, and 0-write HTTP timeline', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-i2-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'default-ws'), { recursive: true });

  const prevToken = process.env.DROY_WEB_TOKEN;
  const testToken = 'secret-token-for-i2-test-1234567890abcd';
  process.env.DROY_WEB_TOKEN = testToken;
  t.after(() => {
    if (prevToken === undefined) delete process.env.DROY_WEB_TOKEN;
    else process.env.DROY_WEB_TOKEN = prevToken;
  });

  const t0 = Date.parse('2026-12-16T08:00:00Z');
  const fixture = makeIntegratedFixture(dir, { initialClockMs: t0 });
  const store = await CompanionStore.open({ directory: dir });
  const runtime = new CompanionRuntime({
    ctx: fixture.ctx,
    store,
    directory: dir,
    options: { getClock: fixture.getClock, bubbleDelayMs: 0 },
  });
  await runtime.initialize();
  t.mock.method(runtime,"queueDynamic",()=>{}); // Exercise explicit publication and withdrawal below.
  await runtime.start();
  const handler = createCompanionHandler({ ctx: fixture.ctx, runtime, store });
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    await store.close();
  });

  const kakaId = (await store.profiles())[0].id;
  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'synthetic-model' } });

  const u1 = await store.appendMessage(kakaId, { id: 'msg-u1', role: 'user', type: 'text', text: 'Working late tonight', status: 'received', createdAt: new Date(t0).toISOString() });
  const u2 = await store.appendMessage(kakaId, { id: 'msg-u2', role: 'user', type: 'text', text: 'Also sorting notes', status: 'received', createdAt: new Date(t0 + 10_000).toISOString() });
  const owner = { companionId: kakaId, sessionId: 'sess-chat-1', kind: 'chat' };
  const liveState = runtime.state(kakaId);
  liveState.inFlightIds = [u1.id];

  // 1. Multi-bubble companion_reply + signature publicExpression + malformed secondary proposal.
  await runtime.reply(owner, {
    msg_id: u1.id,
    reply_reference: 'Encourage briefly',
    appraisal: {sourceIds:[u1.id],cues:{warmth:3,praise:2},relation:{trust:1}},
  });
  await runtime.applyTurnPublicExpressions(kakaId, {
    root:'signature-test', allowedSourceIds:[u1.id], requiredSourceIds:[u1.id],
    proposals: [
      { type: 'signature', action: 'publish', visibility: 'persona-home', body: 'Keeping company late tonight', sourceIds: [u1.id], ttlMs: 3600_000 },
      { type: 'invalid-kind', action: 'publish', visibility: 'persona-home', body: 'bad' },
    ],
  });
  const llmCallsAfterReply = fixture.llmCalls;

  const obs1 = await runtime.getAffectObservation(kakaId, { now: t0 + 15_000 });
  assert.equal(obs1.valid, 'valid');
  assert.ok(obs1.virtualActivity);
  assert.equal(obs1.virtualActivity.source, 'virtual');
  assert.match(obs1.virtualActivity.id, /^evt_/);
  assert.equal(obs1.signature?.body, 'Keeping company late tonight');
  assert.match(obs1.signature?.id, /^evt_/);
  assert.equal(obs1.timeline.items.filter(x => x.kind === 'chat').length, 0, 'Routine chat stays out of the default feed');

  assert.equal(runtime.affectStore.listChanges(kakaId,{kind:'relation'}).items.length,1);
  assert.ok(obs1.timeline.items.some(x=>x.kind==='mood'));
  const actual=await queryPersonaTimeline({runtime,store,affectStore:runtime.affectStore,companionId:kakaId,kind:'actual',now:t0+15000});
  assert.equal(actual.items.filter(x=>x.kind==='chat').length,1);
  // 2. companion_quiet followed by focus + dynamic publish -> 0 extra LLM calls!
  fixture.setClock(t0 + 20_000);
  const agent = await runtime.agent(kakaId);
  liveState.inFlightIds = [u2.id];
  const quietTool = agent.ctx.tools.get('companion_quiet');
  const quietRes = await quietTool.execute({}, { signal: new AbortController().signal, concludeTurn: () => {} });
  await runtime.applyTurnPublicExpressions(kakaId, {
    root:'focus-test',allowedSourceIds:[u2.id],requiredSourceIds:[u2.id],
    proposals: [
      { type: 'focus', action: 'publish', visibility: 'persona-home', kind: 'work', body: 'Tidying desk', sourceIds: [u2.id], ttlMs: 3600_000 },
      { type: 'dynamic', action: 'publish', visibility: 'persona-home', body: 'Wrapped up the task cleanly.', sourceIds: [u2.id], ttlMs: 3600_000 },
    ],
  });
  assert.equal(quietRes.quiet, true);
  assert.equal(fixture.llmCalls, llmCallsAfterReply, 'Public expression after companion_quiet must invoke 0 extra LLM calls');

  const obs2 = await runtime.getAffectObservation(kakaId, { now: t0 + 25_000 });
  assert.equal(obs2.publicFocus?.body, 'Tidying desk');
  assert.equal(obs2.publicFocus?.focus, 'work');
  assert.equal(obs2.dynamic?.body, 'Wrapped up the task cleanly.');

  // Withdraw signature using its opaque HTTP ID.
  await runtime.applyTurnPublicExpressions(kakaId, {
    proposals: { type: 'signature', action: 'withdraw', visibility: 'persona-home', targetId: obs2.signature.id },
    root: 'withdraw-1',
    at: t0 + 30_000,
    expectedMemoryRevision: (await store.getState(kakaId)).memoryRevision ?? 0,
    expectedPersonaRevision: 1,
    expectedConfigEpoch: runtime.affectStore.getConfigEpoch(kakaId),
    allowedSourceIds: [],
  });
  const obs3 = await runtime.getAffectObservation(kakaId, { now: t0 + 35_000 });
  assert.equal(obs3.signature, null, 'Withdrawn signature must stay cleared');

  // 3. Work completion + learning + real vs sample:true lifeCheckIn batch delivery gating.
  fixture.setClock(t0 + 40_000);
  const taskMsg = await store.appendMessage(kakaId, {
    id: 'task-1', role: 'assistant', type: 'task', text: '', status: 'received',
    task: { taskId: 'task-1', sessionId: 'work-sess-1', title: 'Research', state: 'running', summary: '' },
  });
  liveState.workResults = new Map([['work-sess-1', 'Work output']]);
  await runtime.finishTurn({ companionId: kakaId, sessionId: 'work-sess-1', kind: 'work', taskId: taskMsg.id }, { data: { reason: { kind: 'completed' } } });

  // Settled learning receipt and test=true skip.
  await runtime.recordSettledLifeReceipt(kakaId, { root: 'learn:1', kind: 'learning', receiptId: 'learn-rec-1', at: t0 + 42_000, sourceIds: [] });
  await runtime.recordSettledLifeReceipt(kakaId, { root: 'test-ignored', kind: 'learning', receiptId: 'test-rec', at: t0 + 43_000, sourceIds: [], test: true });

  // Check real vs sample:true lifeCheckIn batch delivery gating.
  const lifeStore = new LifeStore(join(dir, 'droy-life'));
  const lifeSvc = new LifeService(runtime, { store: lifeStore, now: () => t0 + 46_000 });
  t.after(() => lifeSvc.close());
  lifeStore.mutate(s => {
    s.plan = { sample: true, tasks: [{ id: 't-s', title: 'Sample' }], revision: 1, schema_version: 2, zone: 'UTC' };
    s.batches = [{ id: 'batch-sample', companion_id: kakaId, status: 'sent', event_ids: ['e-s'], due: t0, expires: t0 + 86_400_000 }];
  });
  await runtime.recordSettledLifeReceipt(kakaId, { root: 'batch-sample', kind: 'checkin', receiptId: 'rcpt-s', at: t0 + 46_000, test: true });

  // 3. HTTP auth, param check, 100 zero-write reads, and frozen-moment timeline pagination + live expiry reset.
  const authHeaders = { cookie: `droy_session=${testToken}` };
  const unauthRes = await fetch(`${baseUrl}/droy/companions/${kakaId}/affect/timeline`);
  assert.equal(unauthRes.status, 401);
  const badParamRes = await fetch(`${baseUrl}/droy/companions/${kakaId}/affect/timeline?bad=1`, { headers: authHeaders });
  assert.equal(badParamRes.status, 400);

  fixture.setClock(t0 + 50_000);
  const probe = new DatabaseSync(join(dir, 'affect.sqlite'), { readOnly: true });
  t.after(() => probe.close());
  const beforeLifeRow = probe.prepare('SELECT life_revision, public_revision FROM persona_life_state WHERE companion_id=?').get(kakaId);
  const beforeReceiptCount = probe.prepare('SELECT COUNT(*) c FROM persona_life_receipts WHERE companion_id=? AND valid=1').get(kakaId).c;

  for (let i = 0; i < 100; i++) {
    const r = await fetch(`${baseUrl}/droy/companions/${kakaId}/affect`, { headers: authHeaders });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.valid, 'valid');
    assert.ok(!JSON.stringify(body).includes('msg-u1'), 'HTTP observation must never leak raw internal source IDs');
  }
  assert.deepEqual(probe.prepare('SELECT life_revision, public_revision FROM persona_life_state WHERE companion_id=?').get(kakaId), beforeLifeRow);
  assert.equal(probe.prepare('SELECT COUNT(*) c FROM persona_life_receipts WHERE companion_id=? AND valid=1').get(kakaId).c, beforeReceiptCount);
  assert.equal(fixture.llmCalls, llmCallsAfterReply);

  const page1Res = await fetch(`${baseUrl}/droy/companions/${kakaId}/affect/timeline?kind=all&limit=2`, { headers: authHeaders });
  const page1 = await page1Res.json();
  assert.equal(page1.items.length, 2);
  assert.equal(page1.hasMore, true);
  assert.ok(page1.nextCursor);

  const page2Res = await fetch(`${baseUrl}/droy/companions/${kakaId}/affect/timeline?kind=all&limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`, { headers: authHeaders });
  const page2 = await page2Res.json();
  assert.equal(page2.cursorInvalid, false);
  assert.equal(page2.reset, false);
  assert.ok(page2.items.every(x => !page1.items.some(y => y.id === x.id)), 'Pagination must never duplicate items');

  // Advance live clock past dynamic/focus 1h TTL -> reusing page1 cursor must reset cleanly (live expiry check)!
  fixture.setClock(t0 + 2 * 3600_000);
  const expiredPageRes = await fetch(`${baseUrl}/droy/companions/${kakaId}/affect/timeline?kind=all&limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`, { headers: authHeaders });
  const expiredPage = await expiredPageRes.json();
  assert.equal(expiredPage.cursorInvalid, true);
  assert.equal(expiredPage.reset, true);
  assert.ok(expiredPage.items.every(x => x.source !== 'public'), 'Expired public items must not surface after TTL');

  // 4. Controlled ordinary invalidation (deleting msg-u1 removes msg-u1 chat receipt, preserves work/learning/virtual life).
  await runtime.invalidate(kakaId, [u1.id]);
  const obsAfterOrdinaryInv = await runtime.getAffectObservation(kakaId, { now: t0 + 2 * 3600_000 + 1000 });
  assert.ok(obsAfterOrdinaryInv.virtualActivity, 'Ordinary single-message invalidation must NOT wipe virtual life');
  const tlAfterInv = await queryPersonaTimeline({ runtime, store, affectStore: runtime.affectStore, companionId: kakaId, kind: 'actual', limit: 25, now: t0 + 2 * 3600_000 + 1000 });
  assert.ok(tlAfterInv.items.some(x => x.kind === 'work'), 'Work receipt survives unrelated message deletion');
  assert.ok(!tlAfterInv.items.some(x => x.kind === 'chat'), 'Deleted-source chat receipt is invalidated');

  // Full clear re-anchors virtual life at clear time with zero pre-clear history, zero receipts, and zero public expressions.
  await runtime.invalidate(kakaId, [], { all: true });
  const obsCleared = await runtime.getAffectObservation(kakaId, { now: t0 + 2 * 3600_000 + 2000 });
  assert.equal(obsCleared.signature, null);
  assert.equal(obsCleared.dynamic, null);
  assert.equal(obsCleared.publicFocus, null);
  assert.ok(Date.parse(obsCleared.virtualActivity.startAt) >= t0 + 2 * 3600_000, 'Re-anchored virtual activity must not predate clear timestamp');
  assert.ok(obsCleared.timeline.items.every(x => x.source === 'virtual' && Date.parse(x.startAt) >= t0 + 2 * 3600_000));
});

test('I2 memory-sync v3 preserves personaLife round-trip while companions.sqlite stays user_version=3', async t => {
  const srcDir = await mkdtemp(join(tmpdir(), 'droy-v9-sync-src-'));
  const dstDir = await mkdtemp(join(tmpdir(), 'droy-v9-sync-dst-'));
  t.after(async () => {
    await rm(srcDir, { recursive: true, force: true });
    await rm(dstDir, { recursive: true, force: true });
  });
  await mkdir(join(srcDir, 'default-ws'), { recursive: true });
  await mkdir(join(dstDir, 'default-ws'), { recursive: true });

  const t0 = Date.parse('2026-12-16T08:00:00Z');
  const srcFx = makeIntegratedFixture(srcDir, { initialClockMs: t0 });
  const srcStore = await CompanionStore.open({ directory: srcDir });
  const srcRuntime = new CompanionRuntime({ ctx: srcFx.ctx, store: srcStore, directory: srcDir, options: { getClock: srcFx.getClock } });
  await srcRuntime.initialize();
  await srcRuntime.start();

  const srcCatalog = new DatabaseSync(join(srcDir, 'companions.sqlite'), { readOnly: true });
  assert.equal(srcCatalog.prepare('PRAGMA user_version').get().user_version, 3, 'companions.sqlite must stay at user_version=3');
  srcCatalog.close();

  const kakaId = (await srcStore.profiles())[0].id;
  await srcRuntime.memorySpaces.ensureActiveSpace(kakaId, { profile: await srcStore.getProfile(kakaId) });
  await srcStore.appendMessage(kakaId, { id: 'm1', role: 'user', type: 'text', text: 'Keep this memory', status: 'sent', createdAt: new Date(t0).toISOString() });
  await srcRuntime.checkpointLifeForTurn(kakaId, { now: t0 + 1000 });
  await srcRuntime.applyTurnPublicExpressions(kakaId, {
    proposals: { type: 'signature', action: 'publish', visibility: 'persona-home', body: 'Portable status', sourceIds: ['m1'], ttlMs: 86_400_000 },
    root: 'sync-pub-1',
    at: t0 + 1000,
    expectedMemoryRevision: 0,
    expectedPersonaRevision: 1,
    expectedConfigEpoch: 0,
    allowedSourceIds: ['m1'],
  });
  await srcRuntime.recordSettledLifeReceipt(kakaId, { root: 'm1', kind: 'chat', receiptId: 'r1', at: t0 + 1000, sourceIds: ['m1'] });

  const binding = await srcRuntime.memorySpaces.current(kakaId);
  const archiveHash = captureArchiveFence(srcDir, kakaId, binding);
  assert.ok(archiveHash);
  const snapshot = await captureCompanion(srcRuntime, kakaId);
  assert.equal(snapshot.version, 3);
  assert.ok(snapshot.personaLife);
  validateSnapshot(snapshot, kakaId);
  await srcRuntime.close();
  await srcStore.close();

  // Prepare clean destination store with missing kaka identity.
  const dstFx = makeIntegratedFixture(dstDir, { initialClockMs: t0 + 5000 });
  const dstStore = await CompanionStore.open({ directory: dstDir });
  await dstStore.close();
  const dstRaw = new DatabaseSync(join(dstDir, 'companions.sqlite'));
  dstRaw.prepare('DELETE FROM profiles WHERE id=?').run(kakaId);
  dstRaw.prepare('DELETE FROM name_claims WHERE companion_id=?').run(kakaId);
  dstRaw.prepare('DELETE FROM companion_state WHERE companion_id=?').run(kakaId);
  dstRaw.prepare('DELETE FROM read_positions WHERE companion_id=?').run(kakaId);
  dstRaw.close();

  const dstStore2 = await CompanionStore.open({ directory: dstDir });
  const dstRuntime = new CompanionRuntime({ ctx: dstFx.ctx, store: dstStore2, directory: dstDir, options: { getClock: dstFx.getClock } });
  await dstRuntime.initialize();
  t.after(async () => { await dstRuntime.close(); await dstStore2.close(); });

  await restoreCompanion(dstRuntime, snapshot, { repositoryKey: 'a'.repeat(64) });
  const obsRestored = await buildPersonaObservation({
    runtime: dstRuntime,
    store: dstStore2,
    affectStore: dstRuntime.affectStore,
    scheduler: dstRuntime.scheduler,
    companionId: kakaId,
    now: t0 + 10_000,
  });
  assert.equal(obsRestored.valid, 'valid');
  assert.equal(obsRestored.signature?.body, 'Portable status');
  assert.ok(obsRestored.virtualActivity);
  assert.ok(!obsRestored.timeline.items.some(x => x.kind === 'chat'));
});

test('I2 Fix 1: publicExpression enforces host context provenance, fails on >12/uncertain without aborting reply, and wipes on forget/restore', async t => {
  const srcDir = await mkdtemp(join(tmpdir(), 'droy-v9-fix1-src-'));
  const dstDir = await mkdtemp(join(tmpdir(), 'droy-v9-fix1-dst-'));
  t.after(async () => {
    await rm(srcDir, { recursive: true, force: true });
    await rm(dstDir, { recursive: true, force: true });
  });
  await mkdir(join(srcDir, 'default-ws'), { recursive: true });
  await mkdir(join(dstDir, 'default-ws'), { recursive: true });

  const t0 = Date.parse('2026-12-16T08:00:00Z');
  const fx = makeIntegratedFixture(srcDir, { initialClockMs: t0 });
  const store = await CompanionStore.open({ directory: srcDir });
  const runtime = new CompanionRuntime({ ctx: fx.ctx, store, directory: srcDir, options: { getClock: fx.getClock, bubbleDelayMs: 0 } });
  await runtime.initialize();
  await runtime.start();

  const kakaId = (await store.profiles())[0].id;
  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'synthetic-model' } });
  await runtime.memorySpaces.ensureActiveSpace(kakaId, { profile: await store.getProfile(kakaId) });

  await store.appendMessage(kakaId, { id: 'ctx-a', role: 'user', type: 'text', text: 'First secret context', status: 'received', createdAt: new Date(t0).toISOString() });
  await store.appendMessage(kakaId, { id: 'ctx-b', role: 'user', type: 'text', text: 'Second secret context', status: 'received', createdAt: new Date(t0 + 1000).toISOString() });
  const owner = { companionId: kakaId, sessionId: 'sess-fix1', kind: 'chat' };
  const liveState = runtime.state(kakaId);
  liveState.inFlightIds = ['ctx-a'];

  // Model attempts empty sourceIds on signature and partial ['ctx-a'] on dynamic (omitting ctx-b in context).
  await runtime.reply(owner, {
    msg_id: 'ctx-a',
    reply_reference: 'Short reassuring reply',
  });
  await runtime.applyTurnPublicExpressions(kakaId, {
    root:'sources-test', allowedSourceIds:['ctx-a','ctx-b'], requiredSourceIds:['ctx-a','ctx-b'],
    proposals: [
      { type: 'signature', action: 'publish', visibility: 'persona-home', body: 'Empty-source attempt', sourceIds: [], ttlMs: 3600_000 },
      { type: 'dynamic', action: 'publish', visibility: 'persona-home', body: 'Partial-source attempt', sourceIds: ['ctx-a'], ttlMs: 3600_000 },
    ],
  });

  const lifeBefore = runtime.affectStore.readPersonaLife(kakaId);
  assert.ok(lifeBefore.publicState?.signature?.sourceIds?.includes('ctx-a'));
  assert.ok(lifeBefore.publicState?.signature?.sourceIds?.includes('ctx-b'), 'Host must force ctx-b into signature sourceIds');
  assert.ok(lifeBefore.publicState?.dynamics?.[0]?.sourceIds?.includes('ctx-b'), 'Host must force ctx-b into dynamic sourceIds');

  const obsBefore = await runtime.getAffectObservation(kakaId, { now: t0 + 5000 });
  assert.equal(obsBefore.signature?.body, 'Empty-source attempt');
  assert.equal(obsBefore.dynamic?.body, 'Partial-source attempt');

  // Standalone direct call with empty sources & no allowEmptySources soft-rejects publish.
  const emptyReject = await runtime.applyTurnPublicExpressions(kakaId, {
    proposals: { type: 'signature', action: 'publish', visibility: 'persona-home', body: 'Rejected empty', sourceIds: [], ttlMs: 3600_000 },
    root: 'empty-pub',
    at: t0 + 6000,
    expectedMemoryRevision: (await store.getState(kakaId)).memoryRevision ?? 0,
    expectedPersonaRevision: 1,
    expectedConfigEpoch: runtime.affectStore.getConfigEpoch(kakaId),
    allowedSourceIds: [],
    requiredSourceIds: [],
  });
  assert.equal(emptyReject.appliedCount, 0);
  assert.equal(emptyReject.results[0].applied, false);

  // Forget ctx-b (even though model never listed ctx-b!) -> clears BOTH public expressions & prevents snapshot resurrection.
  await runtime.invalidate(kakaId, ['ctx-b']);
  const obsAfterForget = await runtime.getAffectObservation(kakaId, { now: t0 + 8000 });
  assert.equal(obsAfterForget.signature, null, 'Signature omitting ctx-b must wipe when ctx-b is forgotten');
  assert.equal(obsAfterForget.dynamic, null, 'Dynamic omitting ctx-b must wipe when ctx-b is forgotten');

  const snapAfterForget = await captureCompanion(runtime, kakaId);
  await runtime.close();
  await store.close();

  const dstFx = makeIntegratedFixture(dstDir, { initialClockMs: t0 + 9000 });
  const dstStorePre = await CompanionStore.open({ directory: dstDir });
  await dstStorePre.close();
  const dstRaw = new DatabaseSync(join(dstDir, 'companions.sqlite'));
  dstRaw.prepare('DELETE FROM profiles WHERE id=?').run(kakaId);
  for (const tbl of ['name_claims', 'companion_state', 'read_positions']) {
    dstRaw.prepare(`DELETE FROM ${tbl} WHERE companion_id=?`).run(kakaId);
  }
  dstRaw.close();
  const dstStore = await CompanionStore.open({ directory: dstDir });
  const dstRuntime = new CompanionRuntime({ ctx: dstFx.ctx, store: dstStore, directory: dstDir, options: { getClock: dstFx.getClock, bubbleDelayMs: 0 } });
  await dstRuntime.initialize();
  t.after(async () => { await dstRuntime.close(); await dstStore.close(); });
  await restoreCompanion(dstRuntime, snapAfterForget, { repositoryKey: 'b'.repeat(64) });
  const obsPostRestore = await buildPersonaObservation({
    runtime: dstRuntime, store: dstStore, affectStore: dstRuntime.affectStore, scheduler: dstRuntime.scheduler, companionId: kakaId, now: t0 + 10_000,
  });
  assert.equal(obsPostRestore.signature, null);
  assert.equal(obsPostRestore.dynamic, null);

  // >12 context messages soft-rejects publish without aborting ordinary reply, while withdraw still succeeds on valid target.
  const manyIds = [];
  for (let i = 0; i < 13; i++) {
    const id = `bulk-${i}`;
    manyIds.push(id);
    await dstStore.appendMessage(kakaId, { id, role: 'user', type: 'text', text: `Msg ${i}`, status: 'received', createdAt: new Date(t0 + 20_000 + i * 1000).toISOString() });
  }
  const bulkOwner = { companionId: kakaId, sessionId: 'sess-bulk', kind: 'chat' };
  dstRuntime.state(kakaId).inFlightIds = [manyIds[12]];
  const bulkReply = await dstRuntime.reply(bulkOwner, {
    msg_id: manyIds[12],
    reply_reference: 'Still replies cleanly',
    publicExpression: { type: 'signature', action: 'publish', visibility: 'persona-home', body: 'Should soft reject', sourceIds: [manyIds[12]], ttlMs: 3600_000 },
  });
  assert.equal(bulkReply.delivered, true, 'Excess source count must never fail normal reply');
  const obsBulk = await dstRuntime.getAffectObservation(kakaId, { now: t0 + 40_000 });
  assert.equal(obsBulk.signature, null, '>12 context sources must soft-reject publish');

  // Withdraw must succeed even when host passes >12 context / uncertainSources.
  const singlePub = await dstRuntime.applyTurnPublicExpressions(kakaId, {
    proposals: { type: 'signature', action: 'publish', visibility: 'persona-home', body: 'Single allowed sig', sourceIds: [manyIds[0]], ttlMs: 3600_000 },
    root: 'single-sig',
    at: t0 + 41_000,
    expectedMemoryRevision: (await dstStore.getState(kakaId)).memoryRevision ?? 0,
    expectedPersonaRevision: 1,
    expectedConfigEpoch: dstRuntime.affectStore.getConfigEpoch(kakaId),
    allowedSourceIds: [manyIds[0]],
    requiredSourceIds: [manyIds[0]],
  });
  assert.equal(singlePub.appliedCount, 1);
  const obsSig = await dstRuntime.getAffectObservation(kakaId, { now: t0 + 42_000 });
  assert.equal(obsSig.signature?.body, 'Single allowed sig');
  const withdrawRes = await dstRuntime.applyTurnPublicExpressions(kakaId, {
    proposals: { type: 'signature', action: 'withdraw', visibility: 'persona-home', targetId: obsSig.signature.id },
    root: 'withdraw-over-bulk',
    at: t0 + 43_000,
    expectedMemoryRevision: (await dstStore.getState(kakaId)).memoryRevision ?? 0,
    expectedPersonaRevision: 1,
    expectedConfigEpoch: dstRuntime.affectStore.getConfigEpoch(kakaId),
    allowedSourceIds: manyIds,
    requiredSourceIds: manyIds,
    uncertainSources: true,
  });
  assert.equal(withdrawRes.appliedCount, 1, 'Withdraw must succeed even when publish context is blocked');
});

test('I2 Fix 2: maybeRunAffectGrowthReview & applyGrowthReview reject unprovided, synthetic, or invalidated roots', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-fix2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'default-ws'), { recursive: true });

  const t0 = Date.parse('2026-12-10T09:00:00Z');
  const day = 86_400_000;
  let llmResponse = '{"changes":[]}';
  let onDuringGenerate = null;
  const fx = makeIntegratedFixture(dir, {
    initialClockMs: t0 + 4 * day,
    generateFn: async () => {
      if (onDuringGenerate) await onDuringGenerate();
      return llmResponse;
    },
  });
  const store = await CompanionStore.open({ directory: dir });
  const runtime = new CompanionRuntime({ ctx: fx.ctx, store, directory: dir, options: { getClock: fx.getClock, growthCooldownMs: 6 * 3600_000, bubbleDelayMs: 0 } });
  await runtime.initialize();
  await runtime.start();
  t.after(async () => { await runtime.close(); await store.close(); });

  const kakaId = (await store.profiles())[0].id;
  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'synthetic-model' } });
  const profile = await store.getProfile(kakaId);

  // Add an older real event ('ev-older') pushed OUTSIDE the 12-root slice (roots.slice(-12)), plus 12 newer verified roots.
  await store.appendMessage(kakaId, { id: 'ev-older', role: 'user', type: 'text', text: 'Much older context root', status: 'sent', createdAt: new Date(t0).toISOString() });
  runtime.affectStore.applyEvent(kakaId, {
    stableRoot: 'ev-older', phase: 'appraisal', kind: 'appraisal',
    proposal: { kind: 'appraisal', cues: { praise: 2 }, sourceIds: ['ev-older'] },
    sourceDeps: ['ev-older'], expectedMemoryRevision: 0, now: t0,
  });

  const windowRoots = [];
  for (let i = 0; i < 12; i++) {
    const rid = `ev-win-${i}`;
    windowRoots.push(rid);
    const at = t0 + day + i * (6 * 3600_000);
    await store.appendMessage(kakaId, { id: rid, role: 'user', type: 'text', text: `Window praise ${i}`, status: 'sent', createdAt: new Date(at).toISOString() });
    runtime.affectStore.applyEvent(kakaId, {
      stableRoot: rid, phase: 'appraisal', kind: 'appraisal',
      proposal: { kind: 'appraisal', cues: { praise: 2 }, sourceIds: [rid] },
      sourceDeps: [rid], expectedMemoryRevision: 0, now: at,
    });
  }

  // Case A: LLM cites 'ev-older' (which is active in DB, has a real message, but was NOT in evidenceItems sent to LLM) -> MUST reject!
  llmResponse = JSON.stringify({
    changes: [{
      traitKey: 'warmthOpenness', targetValue: 0.2, confidence: 0.9,
      sourceRoots: ['ev-older', windowRoots[0], windowRoots[11]],
      shortLabel: 'Injected unprovided root',
    }],
  });
  const unprovidedRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(unprovidedRes.status, 'rejected');
  assert.equal(unprovidedRes.reason, 'unverified_roots');
  assert.equal(runtime.affectStore.listActiveGrowth(kakaId).length, 0);

  // Case B1: The cited root (windowRoots[0]) is excluded mid-flight while 11 others remain -> allowedRoots rejects it cleanly!
  runtime.affectStore.journalAdapter().delete(kakaId, 'affect_growth_cooldown', 'last', 0);
  llmResponse = JSON.stringify({
    changes: [{
      traitKey: 'warmthOpenness', targetValue: 0.2, confidence: 0.9,
      sourceRoots: [windowRoots[0], windowRoots[5], windowRoots[11]],
      shortLabel: 'Single cited excluded mid-flight',
    }],
  });
  onDuringGenerate = async () => {
    await store.updateMessage(kakaId, windowRoots[0], { contextExcluded: true });
  };
  const singleMidFlightRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(singleMidFlightRes.status, 'rejected');
  assert.equal(singleMidFlightRes.reason, 'unverified_roots');
  assert.equal(runtime.affectStore.listActiveGrowth(kakaId).length, 0);

  // Case B2: >=10 roots become excluded mid-flight leaving < minDistinctRoots usable -> skipped cleanly!
  runtime.affectStore.journalAdapter().delete(kakaId, 'affect_growth_cooldown', 'last', 0);
  onDuringGenerate = async () => {
    for (let i = 1; i < 10; i++) await store.updateMessage(kakaId, windowRoots[i], { contextExcluded: true });
  };
  const midFlightRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(midFlightRes.skipped, true);
  assert.equal(midFlightRes.reason, 'unverified_roots');
  assert.equal(runtime.affectStore.listActiveGrowth(kakaId).length, 0);

  // Case C: Restored usable roots strictly within evidenceItems succeed!
  runtime.affectStore.journalAdapter().delete(kakaId, 'affect_growth_cooldown', 'last', 0);
  for (let i = 0; i < 10; i++) await store.updateMessage(kakaId, windowRoots[i], { contextExcluded: false });
  onDuringGenerate = null;
  const okRes = await runtime.maybeRunAffectGrowthReview(kakaId, profile, new AbortController().signal);
  assert.equal(okRes.status, 'applied');
  assert.equal(runtime.affectStore.listActiveGrowth(kakaId).length, 1);
});

test('DSH object schema is enriched on the wire only, without requiring affect proposals',()=>{
  const original={type:'object',properties:{appraisal:{}},required:['msg_id']};
  for(const locale of ['zh','en']){
    const wire=replyParameters(original,locale);
    assert.equal(wire.properties.appraisal.properties.cues.properties.warmth.type,'number');
    assert.equal(wire.properties.publicExpression,undefined);
    assert.ok(wire.properties.appraisal.description);
    assert.deepEqual(wire.required,['msg_id']);
    assert.deepEqual(original.properties.appraisal,{});
  }
});

test('long recall has a constant receipt and bounded planner projection, preserving full Replyer evidence',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'recall-bounds-'));
  await mkdir(join(dir,'default-ws'));
  const fx=makeIntegratedFixture(dir),store=await CompanionStore.open({directory:dir});
  const runtime=new CompanionRuntime({ctx:fx.ctx,store,directory:dir,options:{getClock:fx.getClock}});
  t.after(async()=>{await runtime.close();await store.close();await rm(dir,{recursive:true,force:true});});
  await runtime.initialize();
  const {id}=(await store.profiles())[0];
  await store.updateProfile(id,{model:{provider:'fixture',model:'synthetic-model'}});
  const agent=await runtime.agent(id),owner={companionId:id,kind:'chat',sessionId:agent.id};
  const items=Array.from({length:12},(_,i)=>({recordId:'record-'+i,revisionId:'rev-'+i,payload:{text:'记忆'.repeat(500)}}));
  runtime.learner.recall=async()=>({items});
  const receipt=await agent.ctx.tools.get('companion_recall').execute({query:'test'},{signal:new AbortController().signal});
  assert.deepEqual(receipt,{enabled:true,matched:12});
  assert.ok(JSON.stringify((await runtime.context(id,owner,undefined,undefined,{forPlanner:true})).memories).length<2000);
  assert.deepEqual((await runtime.context(id,owner)).memories,items);
});

test('profile posts use only recent sources in a long thread, dedupe startup and cap mood posts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dynamic-'));
  await mkdir(join(dir,'default-ws'));
  const now=Date.parse('2026-12-16T04:00:00Z');
  const fx=makeIntegratedFixture(dir,{initialClockMs:now,replyText:'我今天有点想念一起散步的时光。'});
  const store=await CompanionStore.open({directory:dir});
  const runtime=new CompanionRuntime({ctx:fx.ctx,store,directory:dir,options:{getClock:fx.getClock}});
  t.after(async()=>{await runtime.close();await store.close();await rm(dir,{recursive:true,force:true});});
  await runtime.initialize();
  const {id}=(await store.profiles())[0];
  await store.updateProfile(id,{model:{provider:'fixture',model:'synthetic-model'},settings:{quietHours:{enabled:false,start:'22:00',end:'09:00'}}});
  for(let i=0;i<131;i++)await store.appendMessage(id,{id:'user-'+i,role:'user',type:'text',text:'散步',status:'sent'});
  await store.updateState(id,{summary:'older history'});
  await runtime.writeDynamic(id,'startup');
  await runtime.writeDynamic(id,'startup');
  await runtime.writeDynamic(id,'mood');
  assert.equal(fx.llmCalls,1);
  for(let i=1;i<=3;i++){
    fx.setClock(now+3600000*i);
    await runtime.writeDynamic(id,'mood');
  }
  assert.equal(fx.llmCalls,3);
  const posts=runtime.affectStore.readPersonaLife(id).publicState.dynamics;
  assert.equal(posts.length,3);
  assert.deepEqual(posts[0].sourceIds,['user-128','user-129','user-130']);
  assert.match(posts[0].body,/我今天/);
});

for(const [kind,cues,replyText] of [
  ['praise',{praise:2},'我心里暖洋洋的。'],
  ['criticism',{loss:3,selfFault:3},'这些话让我心里很不好受。'],
])test('startup and one strong '+kind+' appraisal actually publish posts; quiet hours suppress calls',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'profile-triggers-'));
  await mkdir(join(dir,'default-ws'));
  const now=Date.parse('2026-12-16T04:00:00Z');
  const fx=makeIntegratedFixture(dir,{initialClockMs:now,replyText});
  const store=await CompanionStore.open({directory:dir});
  const runtime=new CompanionRuntime({ctx:fx.ctx,store,directory:dir,options:{getClock:fx.getClock,bubbleDelayMs:0}});
  t.after(async()=>{await runtime.close();await store.close();await rm(dir,{recursive:true,force:true});});
  await runtime.initialize();
  const {id}=(await store.profiles())[0];
  await store.updateProfile(id,{model:{provider:'fixture',model:'synthetic-model'},
    settings:{quietHours:{enabled:true,start:'22:00',end:'09:00'}}});
  await runtime.start();
  const live=runtime.state(id);
  await live.dynamicJob;
  const posts=()=>runtime.affectStore.readPersonaLife(id).publicState?.dynamics??[];
  assert.equal(posts().length,1);
  fx.setClock(now+7200000);
  await store.appendMessage(id,{id:kind,role:'user',type:'text',text:kind==='praise'?'你真棒':'你这么做真让人失望',status:'received'});
  live.inFlightIds=[kind];
  await runtime.reply({companionId:id,kind:'chat',sessionId:'synthetic-session'},{
    msg_id:kind,reply_reference:'Respond naturally',appraisal:{sourceIds:[kind],cues},
  });
  await live.dynamicJob;
  assert.equal(posts().length,2);
  assert.deepEqual(posts()[0].sourceIds,[kind]);assert.equal(posts()[0].body,replyText);
  if(kind==='criticism'){
    const {state}=runtime.affectStore.readState(id,{now:now+7200000});
    assert.ok(state.mood.valence<=-0.15);assert.ok(state.emotions.sadness>0 && state.emotions.selfBlame>0);
  }
  const count=fx.llmCalls;
  fx.setClock(now+11*3600000);
  await runtime.writeDynamic(id,'mood');
  assert.equal(fx.llmCalls,count);
});

test('profile post sanitizes multiline and overly long model text instead of silently dropping it',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dynamic-sanitize-'));
  await mkdir(join(dir,'default-ws'));
  const now=Date.parse('2026-12-16T04:00:00Z');
  const fx=makeIntegratedFixture(dir,{initialClockMs:now,replyText:'第一行感受\n第二行补充：'+'开心'.repeat(180)});
  const store=await CompanionStore.open({directory:dir});
  const runtime=new CompanionRuntime({ctx:fx.ctx,store,directory:dir,options:{getClock:fx.getClock}});
  t.after(async()=>{await runtime.close();await store.close();await rm(dir,{recursive:true,force:true});});
  await runtime.initialize();
  const {id}=(await store.profiles())[0];
  await store.updateProfile(id,{model:{provider:'fixture',model:'synthetic-model'},settings:{quietHours:{enabled:false,start:'22:00',end:'09:00'}}});
  await runtime.writeDynamic(id,'startup');
  const posts=runtime.affectStore.readPersonaLife(id).publicState?.dynamics??[];
  assert.equal(posts.length,1);
  assert.doesNotMatch(posts[0].body,/[\r\n\t]/);
  assert.ok([...posts[0].body].length<=280);
});

test('Circle actual runtime: foreground/private context and sealed public inference share only intended data', async t => {
  const {createCircleHandler}=await import('../circle/http.mjs');
  const {fitPlannerSnapshot}=await import('../companions/context-budget.mjs');
  const {buildReplyerRequest}=await import('../companions/maibot-prompts.mjs');
  const dir=await mkdtemp(join(tmpdir(),'circle-host-test-'));
  const old=process.env.DROY_WEB_TOKEN;
  const token='local-test-only-circle-host-session-value';
  process.env.DROY_WEB_TOKEN=token;
  let instant=Date.parse('2026-05-01T03:00:00Z'), outputs=[];
  const f=makeIntegratedFixture(dir,{initialClockMs:instant,generateFn:async req=>{
    outputs.push({system:req.system,messages:req.messages,sessionId:req.sessionId});
    const input=JSON.parse(req.messages[0].content[0].text);
    return JSON.stringify({actions:[{type:'comment',postId:input.posts[0].id,text:'a public synthetic reply'}]});
  }});
  const store=await CompanionStore.open({directory:join(dir,'droy-companions')});
  const [first]=store.circleDirectory('en');
  const other=(await store.createProfile({requestId:'circle-e2e-add',templateId:'maimai',name:'Fixture Two'})).profile;
  const runtime=new CompanionRuntime({ctx:f.ctx,store,directory:join(dir,'droy-companions'),options:{
    circleHome:dir,circleNow:()=>instant,getClock:f.getClock,bubbleDelayMs:0,
  }});
  await runtime.initialize();
  const circle=createCircleHandler(runtime);
  const server=http.createServer(circle);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await runtime.close();await store.close();await rm(dir,{recursive:true,force:true});
    if(old===undefined)delete process.env.DROY_WEB_TOKEN;else process.env.DROY_WEB_TOKEN=old;});
  const url='http://127.0.0.1:'+server.address().port+'/droy/circle';
  const call=async(path,method='GET',body)=>{const response=await fetch(url+path,{method,headers:{cookie:'droy_session='+token,'content-type':'application/json'},body:body&&JSON.stringify(body)});
    assert.ok(response.ok,response.status+' '+path);return response.json();};
  for(const [id,secret] of [[first.id,'ONLY_PRIVATE_ONE'],[other.id,'ONLY_PRIVATE_TWO']])
    await store.appendMessage(id,{id:'private-fixture-'+id,role:'user',type:'text',status:'sent',text:secret,createdAt:new Date(instant).toISOString()});
  const {post}=await call('/posts','POST',{text:'PUBLIC_FIXTURE_POST'});
  const initial=await runtime.circleCognition.tick();
  assert.equal(initial.status,'empty');assert.equal(f.llmCalls,0);
  instant+=120_000;f.setClock(instant);
  const pending=runtime.beginChat(first.id);
  assert.equal((await runtime.circleCognition.tick()).status,'foreground');pending();
  for(const m of ['getState','profiles','getMessage','listTailMessagesWithSeq']){
    const spy=t.mock.method(store,m,()=>{throw Error('private chat reader:'+m);});
    try{assert.equal((await call('/feed')).posts[0].id,post.id);}finally{spy.mock.restore();}
  }
  const guards=['getState','profiles','getMessage','listTailMessagesWithSeq'].map(name=>t.mock.method(store,name,()=>{throw Error('private reader:'+name);}));
  try {
    const result=await runtime.circleCognition.tick();
    assert.equal(result.status,'processed',JSON.stringify(result));assert.equal(result.actions,1);
  }finally{for(const g of guards)g.mock.restore();}
  assert.equal(f.llmCalls,1);assert.ok(!JSON.stringify(outputs).includes('ONLY_PRIVATE_'));
  const feed=await call('/feed'),comment=feed.posts[0].comments[0];
  assert.equal(comment.text,'a public synthetic reply');assert.equal(feed.unreadNoticeCount,1);
  assert.equal((await call('/authors/me/posts')).posts[0].id,post.id);
  const owner={kind:'chat',companionId:comment.authorId,sessionId:'isolated-chat-fixture'};
  const ctx=await runtime.context(owner.companionId,owner);
  assert.match(ctx.circleBrief,/PUBLIC_FIXTURE_POST/);assert.match(ctx.circleBrief,/a public synthetic reply/);
  assert.ok(!ctx.circleBrief.includes('ONLY_PRIVATE_'));
  const profile=await runtime.profileForUse(owner.companionId);
  const req=buildReplyerRequest({profile,locale:'en',context:ctx});
  assert.ok(JSON.stringify(req.messages).includes('PUBLIC_FIXTURE_POST'));
  assert.equal((await runtime.context(owner.companionId,owner,undefined,512,{hard:true})).circleBrief,undefined);
  const fitted=JSON.parse(fitPlannerSnapshot({...ctx,circleBrief:ctx.circleBrief+' '.repeat(8000)},128));
  assert.equal(fitted.circleBrief,undefined);
  await store.updateConversation(other.id,{action:'hide'});runtime.reconcileCirclePeople();
  const hidden=await call('/feed');assert.ok(!hidden.profiles.some(p=>p.id===other.id));
  assert.ok(!hidden.posts[0].comments.some(c=>c.authorId===other.id));
});
