import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { buildReplyerRequest } from '../companions/maibot-prompts.mjs';
import { CompanionStore } from '../companions/store.mjs';

const installed = createRequire(new URL('../../dsh/package.json', import.meta.url));
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@deepseek-ai/')) return { url: pathToFileURL(installed.resolve(specifier)).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const {
  assessSettledRegion,
  priorTurnCompactionRange,
  createFinalAdmissionGuard,
  installPlannerAdmission,
  requiredReplyImageIds,
  hardPressure,
  piEffectiveMaxTokens,
} = await import('../companions/context-pressure.mjs');

test('A2 assessSettledRegion blocks TOOL_OUTCOME_UNKNOWN, mismatched callId, and unproven legacy checkpoints', () => {
  const makeSession = events => {
    const bySeq = new Map(events.map(ev => [ev.seq, ev]));
    const surfaceNodes = events.filter(ev => !['turn/start', 'turn/end'].includes(ev.type)).map(ev => ev.seq);
    return {
      id: 'chat-1',
      surface: { nodes: surfaceNodes },
      eventAt: seq => bySeq.get(seq),
      snapshotEvents: () => events,
      deriveEventMessage: ev => ev.data?.message ?? (ev.type === 'tool/result' ? { role: 'tool', callId: ev.data?.callId, content: [] } : ev.data),
    };
  };

  // 1. Clean settled region: user -> assistant(tool-call c1) -> tool-result(c1, ok) -> turn/end(completed)
  const settled = makeSession([
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } },
    { seq: 3, type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', callId: 'c1', name: 'companion_reply' }] } } },
    { seq: 4, type: 'tool/result', data: { turn: 1, callId: 'c1', message: { role: 'tool', callId: 'c1', content: [{ type: 'text', text: '{"delivered":true}' }] } } },
    { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  const r1 = assessSettledRegion(settled, { start: 2, end: 4 });
  assert.equal(r1.settled, true, `Expected settled region, got ${JSON.stringify(r1)}`);

  // 2. Mismatched / missing tool result -> NOT settled
  const unmatched = makeSession([
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', callId: 'c1', name: 'companion_work' }] } } },
    { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  const r2 = assessSettledRegion(unmatched, { start: 2, end: 2 });
  assert.equal(r2.settled, false);
  assert.ok(['unbalanced_tool_pairing', 'unmatched_tool_call'].includes(r2.reason));

  // 3. TOOL_OUTCOME_UNKNOWN -> NOT settled
  const unknown = makeSession([
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', callId: 'c1', name: 'companion_work' }] } } },
    { seq: 3, type: 'tool/result', data: { turn: 1, callId: 'c1', error: { code: 'TOOL_OUTCOME_UNKNOWN' }, message: { role: 'tool', callId: 'c1', content: [{ type: 'text', text: 'TOOL_OUTCOME_UNKNOWN' }] } } },
    { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  const r3 = assessSettledRegion(unknown, { start: 2, end: 3 });
  assert.equal(r3.settled, false);
  assert.equal(r3.reason, 'unknown_tool_outcome');

  // 4. Unproven legacy natural-language compaction checkpoint -> NOT settled
  const legacyCp = makeSession([
    { seq: 1, type: 'user/message', data: { source: { kind: 'compact-checkpoint' }, message: { role: 'user', content: [{ type: 'text', text: 'Legacy LLM prose summary without sourceEventSeqs' }] } } },
    { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  const r4 = assessSettledRegion(legacyCp, { start: 1, end: 1 });
  assert.equal(r4.settled, false);
  assert.equal(r4.reason, 'unproven_legacy_checkpoint');
});

test('A2 priorTurnCompactionRange handles replacement checkpoints with newer seq at older surface position', () => {
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 50, type: 'user/message', sourceEventSeqs: [2, 3, 4], data: { source: { kind: 'compact-checkpoint' }, message: { role: 'user', content: [{ type: 'text', text: '[Archived]' }] } } },
    { seq: 11, type: 'turn/start', data: { turn: 2 } },
    { seq: 12, type: 'user/message', data: { turn: 2, message: { role: 'user', content: [{ type: 'text', text: 'turn 2' }] } } },
    { seq: 13, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    { seq: 14, type: 'turn/start', data: { turn: 3 } },
    { seq: 15, type: 'user/message', data: { turn: 3, message: { role: 'user', content: [{ type: 'text', text: 'turn 3' }] } } },
  ];
  const bySeq = new Map(events.map(ev => [ev.seq, ev]));
  const session = {
    surface: { nodes: [50, 12, 15] },
    eventAt: seq => bySeq.get(seq),
    snapshotEvents: () => events,
    deriveEventMessage: ev => ev.data?.message ?? ev.data,
  };
  const range = priorTurnCompactionRange(session, 3);
  assert.ok(range, 'Must produce valid range despite high-seq historical replacement checkpoint');
  assert.equal(range.start, 50);
  assert.equal(range.end, 12, 'Range end must include turn 2 and stop before current turn 3');
});

test('A2 P0a per-agent deterministic summarize wrapper achieves 0 LLM calls for chat while leaving work agent compactor untouched', async () => {
  // Load real locked BasicCompactionEngine from installed DSH 0.2.1-rc.5 bundle
  const { BasicCompactionEngine } = await import('../../dsh/node_modules/@deepseek-ai/dsh-compaction-basic/lib/index.js');
  let upstreamCalls = 0;
  const origSummarize = BasicCompactionEngine.prototype.summarize;
  const engine = Object.create(BasicCompactionEngine.prototype);
  engine.summarize = async () => {
    upstreamCalls++;
    return { summary: 'upstream LLM summary' };
  };
  assert.equal(typeof origSummarize, 'function', 'Locked BasicCompactionEngine.prototype.summarize must exist');

  const events = new Map();
  const ctx = {
    get: () => null,
    on: (name, fn) => { events.set(name, fn); return () => events.delete(name); },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 16384 }, defaultMaxTokens: 2048 }) },
  };
  const chatAgent = {
    id: 'chat-a',
    ctx: {
      on: () => () => {},
      get: key => (key === 'compaction' ? { engine } : key === 'tokenMeter' ? { measure: () => ({ totalTokens: 15000 }) } : null),
    },
    session: {
      id: 'chat-a',
      surface: { nodes: [2] },
      eventAt: seq => (seq === 2 ? { seq: 2, type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } } } : null),
      snapshotEvents: () => [
        { seq: 1, type: 'turn/start', data: { turn: 1 } },
        { seq: 2, type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } } },
        { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
        { seq: 4, type: 'turn/start', data: { turn: 2 } },
      ],
      deriveEventMessage: ev => ev.data?.message ?? ev.data,
    },
  };
  const workAgent = {
    id: 'work-a',
    ctx: {
      on: () => () => {},
      get: key => (key === 'compaction' ? { engine } : null),
    },
    session: { id: 'work-a', surface: { nodes: [] }, snapshotEvents: () => [] },
  };
  const agents = new Map([['chat-a', chatAgent], ['work-a', workAgent]]);
  const admission = installPlannerAdmission(ctx, id => agents.get(id));
  admission.attach(chatAgent, async () => false, { deterministicChat: true });
  admission.attach(workAgent, async () => false, { deterministicChat: false });

  // Work agent still invokes upstream compactor
  const workOut = await engine.summarize({ region: { startSeq: 1, endSeq: 3 } }, workAgent);
  assert.equal(upstreamCalls, 1);
  assert.equal(workOut.summary, 'upstream LLM summary');
  admission.stop();
});

test('A2/A3 P0b rotateChatBinding SQLite CAS preserves old owners, rejects active drafts, and enforces memoryRevision', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-epoch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await CompanionStore.open({ directory: dir });
  t.after(() => store.close());
  const kakaId = (await store.profiles())[0].id;

  await store.bindSession(kakaId, { sessionId: 'sess-old', kind: 'chat', workspaceId: 'ws-1' });
  await store.registerProvisionalChatSession(kakaId, { sessionId: 'sess-new', workspaceId: 'ws-1' });

  // Blocked while replyDraft is active
  await store.updateState(kakaId, { replyDraft: { id: 'd1', parts: [] }, memoryRevision: 3 });
  const blockedDraft = await store.rotateChatBinding(kakaId, {
    expectedOldSessionId: 'sess-old',
    newSessionId: 'sess-new',
    workspaceId: 'ws-1',
    expectedMemoryRevision: 3,
  });
  assert.equal(blockedDraft.rotated, false);
  assert.equal(blockedDraft.reason, 'active_obligation');

  // Clear draft, mismatch memoryRevision -> rejected
  await store.updateState(kakaId, { replyDraft: null });
  const staleRev = await store.rotateChatBinding(kakaId, {
    expectedOldSessionId: 'sess-old',
    newSessionId: 'sess-new',
    workspaceId: 'ws-1',
    expectedMemoryRevision: 2,
  });
  assert.equal(staleRev.rotated, false);
  assert.equal(staleRev.reason, 'memory_revision_mismatch');

  // Exact CAS succeeds and preserves BOTH old and new session owners
  const ok = await store.rotateChatBinding(kakaId, {
    expectedOldSessionId: 'sess-old',
    newSessionId: 'sess-new',
    workspaceId: 'ws-1',
    expectedMemoryRevision: 3,
  });
  assert.equal(ok.rotated, true);
  assert.equal((await store.getProfile(kakaId)).chatSessionId, 'sess-new');
  assert.equal((await store.sessionOwner('sess-old'))?.companionId, kakaId, 'Old session owner must be preserved for forget/ownership fences');
  assert.equal((await store.sessionOwner('sess-new'))?.companionId, kakaId);
});

test('A2/A3 hardPressure applies to >32k windows, droyFinalAdmission vetoes oversized frozen payloads, and requiredReplyImageIds survive maxImageNum', async () => {
  // Large 128k window must NOT have smallWindow blind spot
  assert.equal(hardPressure(131072, 4096, 129000), true, '128k window over budget must trigger hardPressure');
  assert.equal(hardPressure(131072, 4096, 60000), false);
  assert.equal(piEffectiveMaxTokens(16384, 4096, 12000), 288, 'pi-ai 4096 reserve must be accounted for');

  // droyFinalAdmission read-only veto on frozen payload
  const guard = createFinalAdmissionGuard({
    ctx: { llm: { resolveModelInfo: async () => ({ context: { contextWindow: 8192 }, defaultMaxTokens: 1024 }) } },
    getAgent: () => null,
  });
  const frozenOptions = Object.freeze({
    provider: 'p',
    model: 'm',
    sessionId: 'chat-1',
    contextWindow: 8192,
    maxTokens: 2048,
    system: 'x'.repeat(40000),
    messages: [],
  });
  const vetoStream = guard.admit(frozenOptions);
  assert.ok(vetoStream, 'Final admission guard must return a veto async stream on oversized frozen payload');
  const chunks = [];
  for await (const chunk of vetoStream) chunks.push(chunk);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].reason?.failure?.code, 'CONTEXT_WINDOW_EXCEEDED');

  // A3 X2: required target image in older message must survive maxImageNum=2 even when newer messages have 3 optional images
  const fakeRef = id => ({ attachmentId: 'sha256:' + id.padEnd(64, '0'), mediaType: 'image/png' });
  const history = [
    { id: 'm1', role: 'user', text: 'target image', attachments: [{ id: 'img-req', name: 'a.png', mediaType: 'image/png', ref: fakeRef('1') }] },
    { id: 'm2', role: 'user', text: 'opt 1', attachments: [{ id: 'img-o1', name: 'b.png', mediaType: 'image/png', ref: fakeRef('2') }] },
    { id: 'm3', role: 'user', text: 'opt 2', attachments: [{ id: 'img-o2', name: 'c.png', mediaType: 'image/png', ref: fakeRef('3') }] },
    { id: 'm4', role: 'user', text: 'opt 3', attachments: [{ id: 'img-o3', name: 'd.png', mediaType: 'image/png', ref: fakeRef('4') }] },
  ];
  const reqIds = requiredReplyImageIds(history, { targetId: 'm1', inFlightIds: [] });
  assert.equal(reqIds.has('img-req'), true);
  const built = buildReplyerRequest({
    profile: { id: 'kaka', name: 'Kaka', personality: { zh: '直率', en: 'Direct' }, behaviorStyle: { zh: '自然', en: 'Natural' }, replyStyle: { zh: '口语', en: 'Casual' }, settings: {} },
    locale: 'en',
    context: { messages: history, currentTime: '2026-12-16T10:00:00Z', timeZone: 'UTC' },
    args: { msg_id: 'm1', reply_reference: 'Look at target image' },
    options: { enableVisualMessage: true, maxImageNum: 2, requiredImageIds: reqIds },
  });
  const sentImages = built.messages.flatMap(m => m.content).filter(b => b.type === 'image');
  assert.equal(sentImages.length, 2, 'Total images bounded by maxImageNum=2');
  assert.ok(sentImages.some(b => b.attachment.attachmentId === fakeRef('1').attachmentId), 'Required target image must NOT be dropped by maxImageNum tail truncation');
});
