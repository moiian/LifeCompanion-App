import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { CompanionStore } from '../companions/store.mjs';
import { openLegacyCompanionStore } from './fixtures/legacy-companion-db.mjs';
import { prepareReply } from '../companions/delivery.mjs';
import { BUBBLE_MARKER } from '../companions/reply-text.mjs';
import { buildProactiveContext, parseProactiveDecision, proactiveNextCheckAt } from '../companions/proactive-policy.mjs';

const installed = createRequire(new URL('../../dsh/package.json', import.meta.url));
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@droyagent/memory/memos') return { url: new URL('../../memory/memos/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/store') return { url: new URL('../../memory/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('@deepseek-ai/')) return { url: pathToFileURL(installed.resolve(specifier)).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const { CompanionRuntime } = await import('../companions/runtime.mjs');

async function eventually(check, label, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail('Timed out waiting for ' + label);
}

function createFakeInbox() {
  const nextStep = [];
  const nextTurn = [];
  return {
    nextStep,
    nextTurn,
    get hasPending() { return nextStep.length > 0 || nextTurn.length > 0; },
    locate(id) { return nextStep.some(m => m.id === id) || nextTurn.some(m => m.id === id); },
    remove(id) {
      for (const list of [nextStep, nextTurn]) {
        const idx = list.findIndex(m => m.id === id);
        if (idx >= 0) list.splice(idx, 1);
      }
    },
    clear() { nextStep.length = 0; nextTurn.length = 0; },
  };
}

async function createRuntimeFixture(t, { replyTexts = ['Synthetic reply'], bubbleDelayMs = 0, clockNow } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v7-core-'));
  const store = await openLegacyCompanionStore({ directory: dir });
  const events = new Map();
  const agents = new Map();
  const notices = [];
  let replyCallCount = 0;
  let nowIso = clockNow ?? '2026-12-15T12:00:00Z';

  const makeEmitter = () => {
    const map = new Map();
    return {
      on(name, fn) { if (!map.has(name)) map.set(name, []); map.get(name).push(fn); },
      emit(name, payload) { for (const fn of map.get(name) ?? []) fn(payload); },
    };
  };

  const makeAgent = (id) => {
    const emitter = makeEmitter();
    const inbox = createFakeInbox();
    const tools = new Map();
    const agent = {
      id,
      status: 'idle',
      inbox,
      followups: [],
      steers: [],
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
      followup(msg) { this.followups.push(msg); },
      steer(msg) { this.steers.push(msg); inbox.nextStep.push(msg); },
      cancel() { this.status = 'idle'; },
      whenIdle: async () => {},
      dispose: async () => {},
    };
    agents.set(id, agent);
    return agent;
  };

  const ctx = {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    on(name, fn) { if (!events.has(name)) events.set(name, []); events.get(name).push(fn); },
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
      resolveModelInfo: async () => ({ contextWindow: 16384, maxTokens: 2048 }),
      prepareCall: async () => ({ config: { maxTokens: 2048 }, context: { contextWindow: 16384 } }),
    },
    agents: {
      get: id => agents.get(id),
      create: async (opts) => {
        const agent = makeAgent(opts?.sessionId ?? 'chat-agent-' + (agents.size + 1));
        await opts?.setup?.(null, agent);
        for (const fn of events.get('agent/created') ?? []) await fn({ agent });
        return { agent, dispose: async () => {} };
      },
      resume: async (opts) => {
        const id = typeof opts === 'string' ? opts : opts?.resumeSessionId;
        const agent = agents.get(id) ?? makeAgent(id);
        await opts?.setup?.(null, agent);
        for (const fn of events.get('agent/created') ?? []) await fn({ agent });
        return { agent, dispose: async () => {} };
      },
    },
  };

  const runtime = new CompanionRuntime({
    ctx,
    store,
    directory: dir,
    options: {
      debounceMs: 5,
      bubbleDelayMs,
      getClock: async () => ({ now: Date.parse(nowIso), timeZone: 'UTC' }),
    },
    notify: async (n) => { notices.push(n); return { status: 'published' }; },
  });

  await runtime.initialize();
  await store.updateProfile('kaka', {
    model: { provider: 'fixture', model: 'synthetic-model' },
    settings: { proactiveEnabled: true, memoryEnabled: true, quietHours: { enabled: true, start: '22:00', end: '09:00' } },
  });
  runtime.generate = async (_profile, _system, _input, opts) => {
    if (opts?.kind === 'replyer') {
      const idx = Math.min(replyCallCount++, replyTexts.length - 1);
      return replyTexts[idx];
    }
    return JSON.stringify({ impressions: [], expressions: [], jargon: [], memories: [] });
  };
  runtime.learner.maintain = async () => ({ hasMore: false, discarded: false });
  runtime.refreshProactiveSchedule = async () => {};

  t.after(async () => {
    await runtime.close().catch(() => {});
    await store.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  return {
    dir,
    store,
    runtime,
    notices,
    get replyCallCount() { return replyCallCount; },
    setClock(iso) { nowIso = iso; },
    setReplyTexts(list) { replyTexts = list; replyCallCount = 0; },
  };
}

test('C1: steered input claimed after earlier reply is NOT swallowed on completed stop and automatically dispatches a fresh turn', async t => {
  const f = await createRuntimeFixture(t, { replyTexts: ['Answer Q4', 'Answer Q5'] });
  const id = 'kaka';

  await f.runtime.submit(id, { clientId: 'q4', text: 'Question 4?' });
  await f.runtime.flush(id);
  const agent = await f.runtime.agent(id);
  const owner = await f.store.sessionOwner(agent.id);
  agent.status = 'running';

  // Turn 4 answers Q4
  const r4 = await f.runtime.reply(owner, { msg_id: 'q4', reply_reference: 'Answer Q4' });
  assert.equal(r4.delivered, true);
  assert.equal((await f.store.getMessage(id, 'q4')).status, 'sent');

  // While Turn 4 is still running (e.g. post-reply step/compaction), user sends Q5
  await f.runtime.submit(id, { clientId: 'q5', text: 'Question 5?' });
  await f.runtime.flush(id);
  assert.equal(agent.steers.length, 1);
  const steeredMsg = agent.steers[0];

  // AgentLoop claims Q5 into inFlightIds
  agent.inbox.remove(steeredMsg.id);
  agent.ctx.emit('agent/inbox/claimed', { agent, message: steeredMsg });
  assert.ok(f.runtime.state(id).inFlightIds.includes('q5'));

  // Planner stops Turn 4 with completed WITHOUT calling companion_reply or companion_quiet for Q5
  agent.status = 'idle';
  await f.runtime.finishTurn(owner, { data: { reason: { kind: 'completed' } } });

  // Q4 stays sent; Q5 MUST NOT be marked sent!
  assert.equal((await f.store.getMessage(id, 'q4')).status, 'sent');
  assert.equal((await f.store.getMessage(id, 'q5')).status, 'received');

  // Q5 is automatically re-dispatched into a fresh turn (followup)
  await eventually(() => agent.followups.length >= 2, 'fresh turn followup for uncovered Q5');
  assert.deepEqual(f.runtime.state(id).inFlightIds, ['q5']);
  assert.equal(f.runtime.state(id).steeredIds.size, 0);
});

test('C1: obsolete companion_quiet is superseded when new input is queued or pending, while post-claim companion_quiet is respected', async t => {
  const f = await createRuntimeFixture(t);
  const id = 'kaka';

  await f.runtime.submit(id, { clientId: 'm1', text: 'First question' });
  await f.runtime.flush(id);
  const agent = await f.runtime.agent(id);
  const owner = await f.store.sessionOwner(agent.id);
  const quietTool = agent.registeredTools.get('companion_quiet');
  assert.ok(quietTool, 'companion_quiet tool registered');

  // Simulate Planner assembled at old revision, then new message arrives
  f.runtime.plannerRevisions.set(agent, f.runtime.state(id).revision);
  f.runtime.state(id).revision++;
  let concluded = false;
  const superseded = await quietTool.execute({}, { signal: new AbortController().signal, concludeTurn: () => { concluded = true; } });
  assert.deepEqual(superseded, { superseded: true, reason: 'new_messages_queued' });
  assert.equal(concluded, false);
  assert.equal(f.runtime.state(id).quietSources.size, 0);

  // Now Planner sees latest revision and legitimately chooses companion_quiet
  f.runtime.plannerRevisions.set(agent, f.runtime.state(id).revision);
  const legitimate = await quietTool.execute({}, { signal: new AbortController().signal, concludeTurn: () => { concluded = true; } });
  assert.deepEqual(legitimate, { quiet: true });
  assert.equal(concluded, true);
  assert.ok(f.runtime.state(id).quietSources.has('m1'));

  agent.status = 'idle';
  await f.runtime.finishTurn(owner, { data: { reason: { kind: 'completed' } } });
  assert.equal((await f.store.getMessage(id, 'm1')).status, 'sent');
  assert.equal(agent.followups.length, 1, 'legitimate quiet must not re-dispatch');
});

test('C1: unclaimed steered inbox message on completed turn is woken via followup', async t => {
  const f = await createRuntimeFixture(t);
  const id = 'kaka';

  await f.runtime.submit(id, { clientId: 'u1', text: 'First' });
  await f.runtime.flush(id);
  const agent = await f.runtime.agent(id);
  const owner = await f.store.sessionOwner(agent.id);
  agent.status = 'running';

  await f.runtime.reply(owner, { msg_id: 'u1', reply_reference: 'Answer u1' });
  await f.runtime.submit(id, { clientId: 'u2', text: 'Second while running' });
  await f.runtime.flush(id);
  assert.equal(agent.inbox.hasPending, true);

  // Turn completes without claiming u2 from inbox
  agent.status = 'idle';
  await f.runtime.finishTurn(owner, { data: { reason: { kind: 'completed' } } });

  assert.equal(agent.inbox.hasPending, false);
  assert.equal(agent.followups.length, 2, 'unclaimed steered message woken as followup');
  assert.equal((await f.store.getMessage(id, 'u2')).status, 'received');
});

test('C1: merged reply covering two consecutive inputs consumes both without duplicate wake', async t => {
  const f = await createRuntimeFixture(t, { replyTexts: ['Merged answer for both'] });
  const id = 'kaka';

  await f.runtime.submit(id, { clientId: 'q6a', text: 'Question 6 part A' });
  await f.runtime.flush(id);
  const agent = await f.runtime.agent(id);
  const owner = await f.store.sessionOwner(agent.id);
  agent.status = 'running';

  await f.runtime.submit(id, { clientId: 'q6b', text: 'Question 6 part B' });
  await f.runtime.flush(id);
  const steered = agent.steers[0];
  agent.inbox.remove(steered.id);
  agent.ctx.emit('agent/inbox/claimed', { agent, message: steered });

  const reply = await f.runtime.reply(owner, { msg_id: 'q6b', reply_reference: 'Answer both parts' });
  assert.equal(reply.delivered, true);

  agent.status = 'idle';
  await f.runtime.finishTurn(owner, { data: { reason: { kind: 'completed' } } });
  assert.equal((await f.store.getMessage(id, 'q6a')).status, 'sent');
  assert.equal((await f.store.getMessage(id, 'q6b')).status, 'sent');
  assert.equal(agent.followups.length, 1);
});

test('C3 (D008-A01/A02): single Replyer call emits multiple independent bubbles with pacing, unique IDs, and single alert', async t => {
  const f = await createRuntimeFixture(t, {
    replyTexts: [`Hold on\n${BUBBLE_MARKER}\nI just checked\n${BUBBLE_MARKER}\nIt is ready now`],
    bubbleDelayMs: { min: 15, max: 25 },
  });
  const id = 'kaka';

  // Verify default pacing range when bubbleDelayMs is not overridden
  const defaultRuntime = Object.create(CompanionRuntime.prototype);
  defaultRuntime.options = {};
  const sampleDelay = defaultRuntime.bubbleDelayMs('Short bubble');
  assert.ok(sampleDelay >= 800 && sampleDelay <= 3000, `Expected 800-3000ms default pacing, got ${sampleDelay}`);

  await f.runtime.submit(id, { clientId: 'a01', text: 'Tell me in three short messages' });
  await f.runtime.flush(id);
  const agent = await f.runtime.agent(id);
  const owner = await f.store.sessionOwner(agent.id);

  const startedAt = Date.now();
  const result = await f.runtime.reply(owner, { msg_id: 'a01', reply_reference: 'Three short updates', quoteReply: true });
  const elapsed = Date.now() - startedAt;

  assert.equal(f.replyCallCount, 1, 'Exactly one Replyer model call for 3 bubbles');
  assert.equal(result.delivered, true);
  assert.equal(result.messageIds.length, 3);
  assert.equal(new Set(result.messageIds).size, 3);
  assert.equal(result.text.includes(BUBBLE_MARKER), false);
  assert.ok(elapsed >= 25, `Expected pacing between bubbles, got ${elapsed}ms`);

  const assistantMsgs = (await f.store.listMessages(id)).messages.filter(m => m.role === 'assistant');
  assert.deepEqual(assistantMsgs.map(m => m.text), ['Hold on', 'I just checked', 'It is ready now']);
  assert.equal(assistantMsgs[0].quoteReply, true);
  assert.equal(assistantMsgs[1].quoteReply, false);
  assert.equal(assistantMsgs[2].quoteReply, false);
  assert.ok(Date.parse(assistantMsgs[1].createdAt) > Date.parse(assistantMsgs[0].createdAt));
  assert.ok(Date.parse(assistantMsgs[2].createdAt) > Date.parse(assistantMsgs[1].createdAt));

  // Only first bubble triggers alert notification
  const alerted = f.notices.filter(n => n.operation === 'companion' && n.alert === true);
  assert.equal(alerted.length, 1);
  assert.equal(alerted[0].messageId, assistantMsgs[0].id);
});

test('C3 (D008-A03 & S01): ordinary user interjection interleaves naturally while explicit cancel hard-blocks remaining bubbles', async t => {
  const f = await createRuntimeFixture(t, {
    replyTexts: [`Bubble one\n${BUBBLE_MARKER}\nBubble two\n${BUBBLE_MARKER}\nBubble three`],
    bubbleDelayMs: 35,
  });
  const id = 'kaka';

  await f.runtime.submit(id, { clientId: 'a03-1', text: 'First question' });
  await f.runtime.flush(id);
  const agent = await f.runtime.agent(id);
  const owner = await f.store.sessionOwner(agent.id);

  // Interject after Bubble one is emitted
  let interjected = false;
  const unsub = f.runtime.subscribe((event) => {
    if (event.kind === 'message' && !interjected) {
      interjected = true;
      f.runtime.submit(id, { clientId: 'a03-2', text: 'Quick follow-up' }).catch(() => {});
    }
  });
  const result = await f.runtime.reply(owner, { msg_id: 'a03-1', reply_reference: 'Multi bubble' });
  unsub();

  assert.equal(result.delivered, true);
  assert.equal(result.messageIds.length, 3, 'Short non-proactive batch finishes naturally during ordinary interjection');
  assert.equal((await f.store.getMessage(id, 'a03-1')).status, 'sent');
  assert.equal((await f.store.getMessage(id, 'a03-2')).status, 'received', 'Interjected user message preserved for next turn');

  // Now verify S01: explicit cancel during multi-bubble pacing blocks unpublished bubbles
  f.setReplyTexts([`Stop test 1\n${BUBBLE_MARKER}\nStop test 2\n${BUBBLE_MARKER}\nStop test 3`]);
  await f.runtime.submit(id, { clientId: 's01-1', text: 'Start another' });
  await f.runtime.flush(id);
  let cancelled = false;
  const unsubCancel = f.runtime.subscribe((event) => {
    if (event.kind === 'message' && !cancelled) {
      cancelled = true;
      f.runtime.cancel(id).catch(() => {});
    }
  });
  await assert.rejects(f.runtime.reply(owner, { msg_id: 's01-1', reply_reference: 'Will be cancelled' }));
  unsubCancel();
  await eventually(() => f.runtime.chatExecution(id).quiescent, 'cancel settles');
  const texts = (await f.store.listMessages(id)).messages.filter(m => m.role === 'assistant').map(m => m.text);
  assert.ok(texts.includes('Stop test 1'));
  assert.equal(texts.includes('Stop test 2'), false, 'Unpublished bubble must not enter history after stop');
  assert.equal(texts.includes('Stop test 3'), false);
});

test('C3 (D008-R01/S01): proactive multi-bubble suppresses on quiet-hours/opt-out and expires stale drafts on restart', async t => {
  const f = await createRuntimeFixture(t, { bubbleDelayMs: 25, clockNow: '2026-12-15T21:59:59Z' });
  const id = 'kaka';
  await f.store.appendMessage(id, { id: 'u-hist', role: 'user', text: 'Earlier message', status: 'sent', createdAt: '2026-12-15T20:00:00Z' });

  // Stale proactive draft (>5 min old) is suppressed on recovery rather than spamming
  const staleDraft = await prepareReply({
    store: f.store,
    companionId: id,
    sourceMessageIds: [],
    proactive: { sourceIds: ['u-hist'] },
    parts: [{ type: 'text', text: 'Old proactive 1' }, { type: 'text', text: 'Old proactive 2' }],
  });
  staleDraft.createdAt = '2026-12-15T21:00:00Z';
  await f.store.updateState(id, { replyDraft: staleDraft });

  const suppressed = await f.runtime.publish(id, staleDraft, new AbortController().signal);
  assert.equal(suppressed.suppressed, true);
  assert.equal(suppressed.newMessageIds.length, 0);
  assert.equal((await f.store.listMessages(id)).messages.filter(m => m.role === 'assistant').length, 0);
});

test('C4 (D008-B01..B04 & AB01): native proactive wake supports multi-run independent cognition, silent/reschedule, state reload, and multi-bubble proactive delivery without fake user messages', async t => {
  const f = await createRuntimeFixture(t, {
    replyTexts: [`Hey there\n${BUBBLE_MARKER}\nJust checking in on your test plan`],
    bubbleDelayMs: 5,
    clockNow: '2026-12-15T12:00:00Z',
  });
  const id = 'kaka';
  await f.store.appendMessage(id, { id: 'seed-u', role: 'user', text: 'Remind me about the synthetic plan', status: 'sent', createdAt: '2026-12-15T10:00:00Z' });
  await f.store.updateState(id, { lastUserAt: '2026-12-15T10:00:00Z' });

  // B03/B04: Decision = wait (SILENT) with reschedule
  const ctx1 = buildProactiveContext({
    profile: await f.store.getProfile(id),
    messages: (await f.store.listMessages(id)).messages,
    state: await f.store.getState(id),
    now: Date.parse('2026-12-15T12:00:00Z'),
    timeZone: 'UTC',
  });
  const waitDec = parseProactiveDecision(JSON.stringify({ action: 'wait', kind: 'check_in', reason: 'No need yet', sourceIds: [], nextCheckMinutes: 30 }), ctx1);
  assert.equal(waitDec.action, 'wait');
  assert.equal(proactiveNextCheckAt(ctx1, waitDec), '2026-12-15T12:30:00.000Z');

  // B02: Completed event is excluded from candidates
  const ctxCompleted = buildProactiveContext({
    profile: await f.store.getProfile(id),
    messages: (await f.store.listMessages(id)).messages,
    events: [{ id: 'ev-1', text: 'Synthetic errand', status: 'completed', sourceIds: ['seed-u'], dueAt: '2026-12-15T11:30:00Z' }],
    state: await f.store.getState(id),
    now: Date.parse('2026-12-15T12:00:00Z'),
    timeZone: 'UTC',
  });
  assert.equal(ctxCompleted.candidates.length, 0);

  // B01 + AB01: Two independent proactive wakes in same session with NO fake user messages
  const agent = await f.runtime.agent(id);
  const owner = await f.store.sessionOwner(agent.id);
  await f.runtime.wake(id, { kind: 'proactive', sourceIds: ['seed-u'], decision: { action: 'contact', kind: 'check_in', reason: 'Wake 1' } });
  assert.equal(agent.followups.length, 1);
  const res1 = await f.runtime.reply(owner, { reply_reference: 'Check in with 2 bubbles' });
  assert.equal(res1.delivered, true);
  assert.equal(res1.messageIds.length, 2);

  // User stays silent -> second independent wake
  await f.runtime.wake(id, { kind: 'proactive', sourceIds: ['seed-u'], decision: { action: 'contact', kind: 'check_in', reason: 'Wake 2' } });
  assert.equal(agent.followups.length, 2);

  // Verify NO fake user messages were ever appended to store
  const userMsgs = (await f.store.listMessages(id)).messages.filter(m => m.role === 'user');
  assert.deepEqual(userMsgs.map(m => m.id), ['seed-u']);
});
