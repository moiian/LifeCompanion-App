import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openLegacyCompanionStore } from './fixtures/legacy-companion-db.mjs';
import { CompanionReminders, parseExplicitReminder } from '../companions/reminders.mjs';
import { createContextTrace } from '../companions/context-budget.mjs';

const installed = createRequire(new URL('../../dsh/package.json', import.meta.url));
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@droyagent/memory/memos') return { url: new URL('../../memory/memos/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/store') return { url: new URL('../../memory/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/schema') return { url: new URL('../../memory/schema.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('@deepseek-ai/')) return { url: pathToFileURL(installed.resolve(specifier)).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const { markAgentLoopRequest } = await import('@deepseek-ai/dsh-llm');
const { installPlannerAdmission } = await import('../companions/context-pressure.mjs');
const { CompanionRuntime } = await import('../companions/runtime.mjs');
const { createCompanionHandler } = await import('../companions/host.mjs');
const { LifeService } = await import('../life/service.mjs');
const { LifeStore } = await import('../life/store.mjs');
const { createNativeMemorySync } = await import('../memory-sync/controller.mjs');

async function createV8Fixture(t, {
  clockNow = Date.parse('2026-12-15T12:00:00Z'),
  remindersBridge,
  prepareCallSpy,
  generateHandler,
  enableTrace = false,
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v8-core-'));
  const dshHome = join(dir, 'dsh-home');
  if (enableTrace) {
    await mkdir(join(dshHome, 'logs'), { recursive: true });
    await writeFile(join(dshHome, 'logs', 'context-trace.enabled'), '1\n');
  }
  const store = await openLegacyCompanionStore({ directory: dir });
  const events = new Map();
  const agents = new Map();
  const notices = [];
  let currentNow = clockNow;

  const makeEmitter = () => {
    const map = new Map();
    return {
      on(name, fn) { if (!map.has(name)) map.set(name, []); map.get(name).push(fn); },
      emit(name, payload) { for (const fn of map.get(name) ?? []) fn(payload); },
    };
  };
  const makeAgent = (id) => {
    const emitter = makeEmitter();
    const tools = new Map();
    const sessionEvents = [];
    const agent = {
      id,
      status: 'idle',
      followups: [],
      steers: [],
      session: {
        id,
        snapshotEvents: () => sessionEvents,
      },
      ctx: {
        on: emitter.on,
        emit: emitter.emit,
        get: () => null,
        effect: () => {},
        systemPrompt: { context: () => {} },
        tools: {
          schemas: () => [],
          restrict: () => {},
          guard: () => {},
          get: name => tools.get(name),
          register: tool => tools.set(tool.name ?? tool.schema?.name, tool),
        },
      },
      registeredTools: tools,
      sessionEvents,
      followup(msg) { this.followups.push(msg); },
      steer(msg) { this.steers.push(msg); },
      cancel() { this.status = 'idle'; },
      whenIdle: async () => {},
      dispose: async () => {},
    };
    agents.set(id, agent);
    return agent;
  };

  const ctx = {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    on(name, fn) { if (!events.has(name)) events.set(name, []); events.get(name).push(fn); return () => {}; },
    get: () => null,
    sessionController: {},
    workingDirectory: { defaultDirectory: join(dir, 'default-ws') },
    workspaceRegistry: {
      list: () => [{ id: 'default-ws', path: join(dir, 'default-ws') }],
      initializeDefault: async () => ({ id: 'default-ws', setTitle: async () => {} }),
      create: async (p) => ({ id: 'ws-' + Math.random().toString(36).slice(2, 8), path: p, setTitle: async () => {} }),
      get: (wsId) => ({ id: wsId }),
    },
    llm: {
      resolveModelInfo: async () => ({ context: { contextWindow: 16384 }, defaultMaxTokens: 2048, reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'medium' }] } }),
      prepareCall: async (model, signal, adjust) => {
        const info = { context: { contextWindow: 16384 }, defaultMaxTokens: 2048, reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'medium' }] } };
        const base = { provider: model.provider, model: model.model, maxTokens: 4096, reasoningEffort: 'medium' };
        const config = typeof adjust === 'function' ? adjust(base, info) : base;
        prepareCallSpy?.({ model, config, info });
        return {
          config,
          context: info.context,
          stream: async function* (req) {
            if (generateHandler) {
              yield* generateHandler(req);
              return;
            }
            yield { type: 'text-delta', text: 'Synthetic reply' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    },
    agents: {
      get: id => agents.get(id),
      create: async ({ sessionId, setup }) => {
        const agent = makeAgent(sessionId);
        await setup({}, agent);
        return { agent, dispose: async () => {} };
      },
      resume: async ({ resumeSessionId, setup }) => {
        const agent = makeAgent(resumeSessionId);
        await setup({}, agent);
        return { agent, dispose: async () => {} };
      },
    },
  };

  await store.updateProfile('kaka', { model: { provider: 'mock', model: 'mock-1' } });
  const runtime = new CompanionRuntime({
    ctx,
    store,
    directory: dir,
    options: {
      debounceMs: 0,
      bubbleDelayMs: 0,
      getClock: async () => ({ now: currentNow, timeZone: 'UTC', elapsedRealtime: currentNow - 1000, bootCount: 7 }),
      ...(remindersBridge ? { reminders: remindersBridge } : {}),
    },
    notify: async (value) => { notices.push(value); return { status: 'published' }; },
  });
  if (enableTrace) runtime.contextTrace = createContextTrace(dshHome);
  await runtime.initialize();
  await runtime.start();
  t.after(async () => {
    await runtime.close();
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    dshHome,
    store,
    ctx,
    runtime,
    agents,
    notices,
    getNow: () => currentNow,
    setNow: (ms) => { currentNow = ms; },
  };
}

// ---------------------------------------------------------------------------
// C1: Fresh-turn unanswered recovery & anonymous trace numeric fields
// ---------------------------------------------------------------------------
test('C1: explicit user question without tool call triggers one recovery with hint, then explicit error, and writes numeric trace fields', async (t) => {
  const f = await createV8Fixture(t, { enableTrace: true });
  await f.runtime.submit('kaka', { clientId: 'q-1', text: '今天天气怎么样？' });
  await f.runtime.flush('kaka');
  const agent = await f.runtime.agent('kaka');
  const owner = await f.store.sessionOwner(agent.id);

  // Simulate Planner emitting silent plain text without calling companion_reply.
  agent.sessionEvents.push({
    type: 'assistant/message',
    data: { turn: 1, message: { content: [{ type: 'text', text: 'Silent planner thought not shown to user' }] } },
  });
  await f.runtime.finishTurn(owner, { data: { turn: 1, reason: { kind: 'completed' } } });
  // Must NOT swallow: message stays received and is requeued with internalRecoveryHint.
  assert.equal((await f.store.getMessage('kaka', 'q-1')).status, 'received');
  assert.equal(f.runtime.state('kaka').recoveryHintPending, true);
  await f.runtime.flush('kaka');
  assert.equal(agent.followups.length, 2);
  const secondEnvelope = JSON.parse(agent.followups[1].content[0].text);
  assert.ok(typeof secondEnvelope.internalRecoveryHint === 'string' && secondEnvelope.internalRecoveryHint.length > 0);

  // Second silent stop exhausts bounded recovery and surfaces explicit error without swallowing.
  await f.runtime.finishTurn(owner, { data: { turn: 2, reason: { kind: 'completed' } } });
  assert.equal(f.runtime.state('kaka').phase, 'error');
  assert.equal(f.runtime.state('kaka').error, 'COMPANION_REPLY_REQUIRED');
  assert.equal((await f.store.getMessage('kaka', 'q-1')).status, 'received');

  // Verify anonymous context-trace.jsonl preserves numeric uncovered/steered/quieted fields.
  const lines = (await readFile(join(f.dshHome, 'logs', 'context-trace.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line));
  const deliveryEvents = lines.filter(e => e.event === 'delivery');
  assert.ok(deliveryEvents.length >= 2);
  assert.equal(deliveryEvents[0].uncovered, 1);
  assert.equal(deliveryEvents[0].steered, 0);
  assert.equal(deliveryEvents[0].quieted, 0);
  assert.equal(deliveryEvents[0].recovery, true);
});

// ---------------------------------------------------------------------------
// C2: Explicit single-shot reminders vs natural chat + offline reconcile
// ---------------------------------------------------------------------------
test('C2: deterministic reminder parser accepts unambiguous zh/en and rejects questions, negations, conditionals, quotes', () => {
  assert.deepEqual(parseExplicitReminder('30秒后提醒我喝水'), { delaySeconds: 30, topic: '喝水', localeHint: 'zh' });
  assert.deepEqual(parseExplicitReminder('请在2分钟后叫我关火'), { delaySeconds: 120, topic: '关火', localeHint: 'zh' });
  assert.deepEqual(parseExplicitReminder('Remind me in 5 minutes to stretch'), { delaySeconds: 300, topic: 'stretch', localeHint: 'en' });
  assert.deepEqual(parseExplicitReminder('In 45 seconds, remind me to check the kettle.'), { delaySeconds: 45, topic: 'check the kettle', localeHint: 'en' });

  // Ambiguous / unsafe phrasings must fall back to Planner (null).
  assert.equal(parseExplicitReminder('30秒后提醒我喝水吗？'), null);
  assert.equal(parseExplicitReminder('不要在30秒后提醒我喝水'), null);
  assert.equal(parseExplicitReminder('如果下雨，5分钟后提醒我收衣服'), null);
  assert.equal(parseExplicitReminder('他说“30秒后提醒我喝水”'), null);
  assert.equal(parseExplicitReminder('Can you remind me in 5 minutes to stretch?'), null);
  assert.equal(parseExplicitReminder("Don't remind me in 5 minutes to stretch"), null);
});

test('C2: fast explicit reminder persists before confirmation, ignores normal chat, reconciles offline delivery with notification:false, and honors deletion fence', async (t) => {
  const nativeOps = [];
  const nativeDue = [];
  const f = await createV8Fixture(t, {
    clockNow: Date.parse('2026-12-15T12:00:00Z'),
    remindersBridge: async (payload) => {
      nativeOps.push(payload);
      if (payload.operation === 'upsert') return { alarmMode: 'exact', exactAllowed: true };
      if (payload.operation === 'sync') return { records: nativeDue.splice(0) };
      return { ok: true };
    },
  });

  // 1. Fast path persists reminder and confirms immediately without entering Planner.
  await f.runtime.submit('kaka', { clientId: 'rem-1', text: '30秒后提醒我喝水' });
  assert.equal(f.agents.size, 0, 'fast reminder must not start Planner agent');
  const armed = f.runtime.reminders.list('kaka', { activeOnly: true });
  assert.equal(armed.length, 1);
  assert.equal(armed[0].dueAtUtc, Date.parse('2026-12-15T12:00:30Z'));
  assert.equal(armed[0].alarmMode, 'exact');
  assert.equal(armed[0].exactAllowed, true);
  const messagesAfterConfirm = (await f.store.listMessages('kaka')).messages;
  assert.equal(messagesAfterConfirm.length, 2);
  assert.equal(messagesAfterConfirm[0].status, 'sent');
  assert.equal(messagesAfterConfirm[1].role, 'assistant');
  assert.ok(messagesAfterConfirm[1].text.includes('喝水'));

  // 2. Normal chat afterwards does NOT cancel the armed reminder.
  await f.runtime.submit('kaka', { clientId: 'chat-1', text: '顺便聊点别的' });
  assert.equal(f.runtime.reminders.list('kaka', { activeOnly: true }).length, 1);

  // 3. Offline native alarm delivers notification and marks due_committed; reconcile writes chat bubble with notification:false (single ownership).
  nativeDue.push({
    reminderId: armed[0].reminderId,
    companionId: armed[0].companionId,
    messageId: armed[0].messageId,
    generation: armed[0].generation,
    state: 'due_committed',
    firedAtUtc: Date.parse('2026-12-15T12:00:31Z'),
    noticeOutcome: 'published',
    alarmMode: 'exact',
  });
  f.setNow(Date.parse('2026-12-15T12:00:31Z'));
  const beforeNotices = f.notices.length;
  const rec = await f.runtime.reconcileReminders();
  assert.equal(rec.reconciled, 1);
  const afterMsgs = (await f.store.listMessages('kaka')).messages;
  const delivered = afterMsgs.find(m => m.id === armed[0].messageId);
  assert.ok(delivered, 'reconciled reminder bubble must use stable messageId');
  assert.equal(f.notices.length, beforeNotices, 'already natively notified reminder must NOT emit duplicate runtime notification');

  // Re-reconciling is strictly idempotent (0 duplicates).
  const rec2 = await f.runtime.reconcileReminders();
  assert.equal(rec2.reconciled, 0);
  assert.equal((await f.store.listMessages('kaka')).messages.filter(m => m.id === armed[0].messageId).length, 1);

  // 4. Deleting the source message cancels an armed reminder via deletion fence.
  await f.runtime.flush('kaka');
  await f.runtime.submit('kaka', { clientId: 'rem-del', text: '60秒后提醒我伸懒腰' });
  assert.equal(f.runtime.reminders.list('kaka', { activeOnly: true }).length, 1);
  await f.runtime.removeMessage('kaka', 'rem-del');
  assert.equal(f.runtime.reminders.list('kaka', { activeOnly: true }).length, 0);
});

test('C2: contextual companion_reminder_set anchors delaySeconds to sourceMessage.createdAt, not tool call time', async (t) => {
  const f = await createV8Fixture(t, { clockNow: Date.parse('2026-12-15T12:00:00Z') });
  const saved = await f.store.appendMessage('kaka', {
    id: 'ctx-rem-1',
    role: 'user',
    type: 'text',
    text: '待会煮面，一分钟后喊我一下',
    status: 'received',
    createdAt: '2026-12-15T12:00:00.000Z',
  });
  f.runtime.state('kaka').inFlightIds = [saved.id];
  const agent = await f.runtime.agent('kaka');
  // Simulate Planner taking 35 seconds before invoking the tool.
  f.setNow(Date.parse('2026-12-15T12:00:35Z'));
  const res = await agent.registeredTools.get('companion_reminder_set').execute(
    { sourceMessageId: saved.id, topic: '煮面', delaySeconds: 60 },
    { signal: new AbortController().signal },
  );
  assert.equal(res.scheduled, true);
  assert.equal(res.dueAtIso, '2026-12-15T12:01:00.000Z', 'deadline must anchor to user message createdAt (12:00:00 + 60s), not 12:00:35 + 60s');
});

// ---------------------------------------------------------------------------
// C3: Learning budget/reasoning wiring, foreground preemption, bounded pass, hard-pressure nativeNoGain
// ---------------------------------------------------------------------------
test('C3: prepareCompanionCall applies learningMaxTokens and summaryReasoningEffort, and foreground chat preempts blocking background learning', async (t) => {
  const preparedCalls = [];
  let learningStarted;
  let learningAborted = false;
  const startedPromise = new Promise(resolve => { learningStarted = resolve; });

  const f = await createV8Fixture(t, {
    prepareCallSpy: (entry) => preparedCalls.push(entry),
    generateHandler: async function* (req) {
      if (req.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted' } };
        return;
      }
      if (req.maxTokens <= 3072 && req.reasoningEffort === 'low') {
        learningStarted();
        await new Promise((resolve) => {
          req.signal.addEventListener('abort', () => { learningAborted = true; resolve(); }, { once: true });
        });
        yield { type: 'finish', reason: { kind: 'aborted' } };
        return;
      }
      yield { type: 'text-delta', text: '{}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  });

  // Verify prepareCompanionCall caps learning maxTokens and downgrades reasoningEffort from medium to low.
  const profile = await f.runtime.profileForUse('kaka');
  const prep = await f.runtime.prepareCompanionCall(profile.model, new AbortController().signal, 'memory-learning', 0, 2048);
  assert.equal(prep.config.maxTokens, 2048);
  assert.equal(prep.config.reasoningEffort, 'low');

  // Start background learning that blocks on AbortSignal.
  f.runtime.learner.maintain = async (id, { signal, maxFactBatches, maxLanguageBatches, maxCompactBatches }) => {
    assert.equal(maxFactBatches, 1);
    assert.equal(maxLanguageBatches, 1);
    assert.equal(maxCompactBatches, 1);
    await f.runtime.generate(profile, 'sys', 'in', { signal, kind: 'memory-learning', learningMaxTokens: 2048, learningScope: 'facts', learningStage: 'facts' });
    return { hasMore: true };
  };
  const bg = f.runtime.learn('kaka');
  await startedPromise;
  // Foreground chat submit + flush must abort background learning and await its settlement.
  await f.runtime.submit('kaka', { clientId: 'fg-1', text: '前台优先消息' });
  await f.runtime.flush('kaka');
  const bgResult = await bg;
  assert.equal(learningAborted, true, 'foreground chat must abort same-backend background learning');
  assert.equal(bgResult.yielded, true);
  assert.equal(f.runtime.learningPending.has('kaka'), true);
});

test('C3: hard-pressure exact-region nativeNoGain prefers shared summary and avoids repeating futile native compaction', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v8-pressure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const trace = createContextTrace(dir);
  let llmStreamHook;
  const agentHooks = new Map();
  const compactor = {
    config: { auto: true },
    compactIfNeeded: async () => null,
    compactRegion: async () => {
      nativeCompactions++;
      throw new Error('summary is not smaller than the shadowed content');
    },
  };
  let nativeCompactions = 0;
  let sharedRebuilds = 0;
  const ctx = {
    get: () => null,
    on(name, fn) { if (name === 'llm/stream') llmStreamHook = fn; return () => {}; },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 16384 }, defaultMaxTokens: 2048 }) },
  };
  const sessionEvents = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: 'prior turn' }] } } },
    { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'prior reply' }] } } },
    { seq: 4, type: 'turn/end', data: { turn: 1 } },
    { seq: 5, type: 'turn/start', data: { turn: 2 } },
    { seq: 6, type: 'step/start', data: { turn: 2, step: 1 } },
  ];
  const bySeq = new Map(sessionEvents.map(e => [e.seq, e]));
  const session = {
    id: 'sess-1',
    surface: { replaceGeneration: 1, nodes: [2, 3] },
    eventAt: (seq) => bySeq.get(seq),
    deriveEventMessage: (ev) => ev?.data?.message ?? null,
    requestContext: () => ({ provider: 'p', model: 'm', contextWindow: 16384 }),
    snapshotEvents: () => sessionEvents,
    append: () => {},
  };
  const agent = {
    id: 'sess-1',
    session,
    ctx: {
      on(name, fn) { agentHooks.set(name, fn); return () => {}; },
      get: (name) => name === 'tokenMeter' ? {
        measure: () => ({ totalTokens: 15000, nodes: [{ seq: 2, tokens: 2000 }, { seq: 3, tokens: 2000 }] }),
      } : name === 'compaction' ? compactor : null,
    },
  };
  const admission = installPlannerAdmission(ctx, () => agent, trace);
  admission.attach(agent, async ({ hard }) => {
    sharedRebuilds++;
    return hard === true && sharedRebuilds >= 2;
  });

  const request = markAgentLoopRequest({
    sessionId: 'sess-1',
    provider: 'p',
    model: 'm',
    maxTokens: 2048,
    system: 'x'.repeat(20000),
    messages: [{ role: 'user', source: { kind: 'runtime-context', sections: [{ name: 'droy:shared-conversation' }] }, content: [{ type: 'text', text: 's'.repeat(24000) }] }],
  });
  const stream = async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; };

  // Attempt 1 (hard pressure): tries native compactRegion -> COMPACTION_NOT_SMALLER recorded for exact region [1..3].
  let failure1;
  for await (const chunk of llmStreamHook(request, stream)) { if (chunk.type === 'finish') failure1 = chunk.reason.failure; }
  assert.equal(failure1.code, 'CONTEXT_WINDOW_EXCEEDED');
  await agentHooks.get('agent/request-error')({ agent, turn: 2, step: 1, failure: failure1, signal: new AbortController().signal }, async () => undefined);
  assert.equal(nativeCompactions, 1);

  // Attempt 2 (same exact region [1..3] on hard pressure): MUST skip futile native compactRegion and go straight to shared summary!
  let failure2;
  for await (const chunk of llmStreamHook(request, stream)) { if (chunk.type === 'finish') failure2 = chunk.reason.failure; }
  assert.equal(failure2.code, 'CONTEXT_WINDOW_EXCEEDED');
  const retry2 = await agentHooks.get('agent/request-error')({ agent, turn: 2, step: 1, failure: failure2, signal: new AbortController().signal }, async () => undefined);
  assert.equal(nativeCompactions, 1, 'same exact session region must NOT repeat futile native compaction');
  assert.equal(sharedRebuilds, 2, 'hard-pressure exact-region nativeNoGain must prefer shared summary rebuild');
  assert.deepEqual(retry2, { kind: 'retry' });
  admission.stop();
});

// ---------------------------------------------------------------------------
// C4: LifeService onRuntimeIdle, finishBatch, incremental CAS & life_query
// ---------------------------------------------------------------------------
test('C4: LifeService hooks companion_life_query, incremental companion_life_requirements, and finishBatch', async (t) => {
  const f = await createV8Fixture(t, { enableTrace: true });
  const life = new LifeService(f.runtime, { store: new LifeStore(join(f.dir, 'droy-life')), now: () => f.getNow() });
  t.after(() => life.close());
  assert.equal(life.hookReady, true);

  const userMsg = await f.store.appendMessage('kaka', { id: 'life-u1', role: 'user', type: 'text', text: '我想每天喝水2L', status: 'received' });
  f.runtime.state('kaka').inFlightIds = [userMsg.id];
  const agent = await f.runtime.agent('kaka');

  const q0 = await agent.registeredTools.get('companion_life_query').execute({ section: 'requirements' }, { signal: new AbortController().signal });
  assert.equal(q0.revision, 0);
  assert.equal(q0.draft, null);

  const staged = await agent.registeredTools.get('companion_life_requirements').execute({
    sourceMessageId: userMsg.id,
    sample: false,
    expectedRevision: 0,
    goals: [{ id: 'drink-water', title: '每天喝水2L', details: '白天分次喝完' }],
    cancelGoalIds: [],
    constraints: ['晚上9点后少喝'],
    removeConstraints: [],
  }, { signal: new AbortController().signal });
  assert.equal(staged.draftSaved, true);
  assert.equal(staged.revision, 1);

  const q1 = await agent.registeredTools.get('companion_life_query').execute({ section: 'requirements' }, { signal: new AbortController().signal });
  assert.equal(q1.revision, 1);
  assert.equal(q1.draft.goals.length, 1);
  assert.equal(q1.draft.goals[0].id, 'drink-water');

  // Verify finishTurn settles lifeCheckIn batch cleanly when Planner calls companion_quiet.
  let finishedBatch = null;
  const origFinish = life.finishBatch.bind(life);
  life.finishBatch = (cid, bid, outcome) => { finishedBatch = { cid, bid, outcome }; origFinish(cid, bid, outcome); };
  f.runtime.state('kaka').proactiveIntent = { lifeBatchId: 'batch-1', completions: [] };
  f.runtime.state('kaka').turnAction = 'quiet';
  await f.runtime.finishTurn(await f.store.sessionOwner(agent.id), { data: { reason: { kind: 'completed' } } });
  assert.deepEqual(finishedBatch, { cid: 'kaka', bid: 'batch-1', outcome: 'quiet' });
});

// ---------------------------------------------------------------------------
// C5: Pending cloudRestore admission fence & memory-sync numeric repositoryId enforcement
// ---------------------------------------------------------------------------
test('C5: host rejects mutations with SYNC_RESTORE_RECOVERY_CONFLICT when cloudRestore is pending and memory-sync enforces repositoryId', async (t) => {
  const f = await createV8Fixture(t);
  // Simulate a companion whose active memory space has an unfinished cloudRestore journal.
  const space = await f.runtime.memorySpaces.ensureActiveSpace('kaka', { profile: await f.store.getProfile('kaka') });
  const origCurrent = f.runtime.memorySpaces.current.bind(f.runtime.memorySpaces);
  f.runtime.memorySpaces.current = async (cid) => cid === 'kaka' ? { ...space, cloudRestore: { remoteHash: 'a'.repeat(64) } } : origCurrent(cid);

  // Verify host middleware rejects POST /droy/companions/kaka/messages with 409 SYNC_RESTORE_RECOVERY_CONFLICT.
  const handler = createCompanionHandler({ ctx: f.ctx, runtime: f.runtime, store: f.store });
  const prevToken = process.env.DROY_WEB_TOKEN;
  const token = 't'.repeat(40);
  process.env.DROY_WEB_TOKEN = token;
  t.after(() => { if (prevToken === undefined) delete process.env.DROY_WEB_TOKEN; else process.env.DROY_WEB_TOKEN = prevToken; });

  const req = {
    method: 'POST',
    url: '/droy/companions/kaka/messages',
    headers: { host: '127.0.0.1:8080', cookie: 'droy_session=' + token },
    once() {},
    off() {},
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ text: 'hello' })); },
  };
  let statusCode = 0;
  let bodyText = '';
  const res = {
    headersSent: false,
    destroyed: false,
    writableEnded: false,
    once() {},
    off() {},
    writeHead(code) { statusCode = code; this.headersSent = true; },
    end(chunk) { bodyText = String(chunk ?? ''); this.writableEnded = true; },
  };
  await handler(req, res);
  assert.equal(statusCode, 409);
  assert.equal(JSON.parse(bodyText).error, 'SYNC_RESTORE_RECOVERY_CONFLICT');

  // Verify memory-sync rejects mismatched numeric repositoryId.
  f.runtime.memorySpaces.current = origCurrent;
  const sync = createNativeMemorySync(
    { get: (key) => key === 'droyCompanions' ? f.runtime : null },
    {
      clientFactory: ({ repositoryId }) => ({
        inspect: async () => {
          if (repositoryId !== 12345) {
            const err = new Error('SYNC_REPOSITORY_CHANGED');
            err.code = 'SYNC_REPOSITORY_CHANGED';
            throw err;
          }
          return { head: 'a'.repeat(40), tree: 'b'.repeat(40), entries: new Map(), manifest: { version: 1, companions: [] }, repositoryId: 12345 };
        },
        read: async () => ({}),
        publish: async () => 'c'.repeat(40),
      }),
    },
  );
  await assert.rejects(
    () => sync({ operation: 'inspect', repository: 'owner/private-repo', repositoryId: 99999, token: 'github_pat_' + 'a'.repeat(30) }),
    (err) => err?.code === 'SYNC_REPOSITORY_CHANGED',
  );
  const ok = await sync({ operation: 'inspect', repository: 'owner/private-repo', repositoryId: 12345, token: 'github_pat_' + 'a'.repeat(30) });
  assert.equal(ok.repositoryId, 12345);
});
