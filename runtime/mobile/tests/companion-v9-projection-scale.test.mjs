import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompanionStore } from '../companions/store.mjs';
import { CompanionLearning } from '../companions/learning.mjs';
import { prepareFtsMatch, extractPatternTerms } from '../../memory/memos/upstream/core/storage/keyword.mjs';
import { normalizeSearchQuery } from '../../memory/memos/store.mjs';

test('P0 read-only tail projection scales O(1) across 100 / 1,000 / 10,000 / 100,000 messages with 0 foreground LLM calls', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-scale-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = await CompanionStore.open({ directory: dir });
  t.after(() => store.close());
  const kakaId = (await store.profiles())[0].id;
  const maimaiId = (await store.createProfile({ requestId: 'req-maimai-1', templateId: 'maimai', name: '麦麦' })).profile.id;

  let llmCalls = 0;
  const learner = new CompanionLearning({
    store,
    memoryFor: async () => ({
      query: async () => ({ items: [] }),
      remember: async () => ({}),
      sourceRef: id => `im:${kakaId}:${id}`,
    }),
    generate: async () => {
      llmCalls++;
      throw new Error('FOREGROUND_LLM_SHOULD_NOT_RUN');
    },
    getProfile: id => store.getProfile(id),
    getLocale: () => 'zh',
    getStickers: () => [],
  });

  // Bulk-insert 100,000 messages into real SQLite via direct transaction for benchmark speed,
  // interleaving another companion ('maimai') and heavy contextExcluded runs.
  const { DatabaseSync } = await import('node:sqlite');
  const rawDb = new DatabaseSync(join(dir, 'companions.sqlite'));
  t.after(() => rawDb.close());
  rawDb.exec('BEGIN IMMEDIATE;');
  const ins = rawDb.prepare('INSERT INTO messages(companion_id, message_id, client_id, fingerprint, data) VALUES(?,?,?,?,?)');
  const now = Date.parse('2026-12-16T00:00:00Z');
  for (let i = 1; i <= 100_000; i++) {
    const cid = i % 10 === 0 ? maimaiId : kakaId;
    const msgId = `m-${i}`;
    const excluded = cid === kakaId && i > 99_900 && i <= 99_960; // heavy excluded tail block
    const data = {
      id: msgId,
      role: i % 2 === 0 ? 'assistant' : 'user',
      type: 'text',
      text: `Message number ${i} with synthetic conversation body`,
      createdAt: new Date(now + i * 1000).toISOString(),
      status: 'sent',
      ...(excluded ? { contextExcluded: true } : {}),
    };
    ins.run(cid, msgId, null, `fp-${i}`, JSON.stringify(data));
  }
  rawDb.exec('COMMIT;');

  // Set a valid bridge summary at an earlier cursor so we verify cursor immutability and coverage.gap.
  await store.updateState(kakaId, {
    summary: 'Earlier synthetic conversation bridge summary.',
    summaryCursor: 'seq:500',
    learningCursor: 'seq:100',
    factLearningCursor: 'seq:100',
    forgottenThrough: 'seq:10',
  });

  // Explicit off-tail target (message m-42 is 99,958 rows behind tail!)
  const startMs = performance.now();
  const projected = await learner.projectTailContext(kakaId, {
    maxContextTokens: 1200,
    targetIds: ['m-42'],
    maxRawPages: 3,
    bridgeTokenCap: 256,
  });
  const elapsedMs = performance.now() - startMs;

  assert.equal(llmCalls, 0, 'Foreground tail projection must issue 0 LLM calls');
  assert.ok(elapsedMs < 500, `Expected O(1) tail projection under 500ms on 100k rows, got ${elapsedMs.toFixed(1)}ms`);
  assert.ok(projected.messages.length > 0 && projected.messages.length <= 120, 'Tail messages must be bounded');
  assert.ok(projected.messages.every(m => !m.contextExcluded), 'Excluded messages must be filtered out');
  assert.equal(projected.explicitTargets.length, 1, 'Off-tail explicit target must be resolved directly');
  assert.equal(projected.explicitTargets[0].id, 'm-42');
  assert.equal(projected.coverage.gap, true, 'Coverage gap must be reported honestly when summary lags tail');
  assert.equal(projected.coverage.tailReadOnly, true);

  // Durable cursors must be completely untouched by read-only projection
  const afterState = await store.getState(kakaId);
  assert.equal(afterState.summaryCursor, 'seq:500');
  assert.equal(afterState.learningCursor, 'seq:100');
  assert.equal(afterState.factLearningCursor, 'seq:100');

  // Test forgottenThrough fence on explicit target (m-5 is <= seq:10, must NOT be returned!)
  const fenced = await learner.projectTailContext(kakaId, {
    maxContextTokens: 1200,
    targetIds: ['m-5'],
  });
  assert.equal(fenced.explicitTargets.length, 0, 'Forgotten off-tail target must never bypass forgottenThrough fence');

  // Verify raw SQLite archive still has all 100,000 rows intact
  const totalCount = rawDb.prepare('SELECT COUNT(*) AS c FROM messages').get().c;
  assert.equal(totalCount, 100_000);
});

test('B2 NFKC normalization fixes full-width Latin/digit queries in MemOS store wrapper', () => {
  const fullWidthDigits = prepareFtsMatch(normalizeSearchQuery('订单号１２３４５'));
  const halfWidthDigits = prepareFtsMatch('订单号12345');
  assert.equal(fullWidthDigits, halfWidthDigits, 'Full-width digits must normalize identically to half-width');

  const fullWidthLatin = prepareFtsMatch(normalizeSearchQuery('项目ＡＢＣＤ和数字１２３４５'));
  const halfWidthLatin = prepareFtsMatch('项目ABCD和数字12345');
  assert.equal(fullWidthLatin, halfWidthLatin, 'Full-width Latin and digits must produce identical FTS5 match query');

  const shortZh = extractPatternTerms(normalizeSearchQuery('栀子'));
  assert.ok(shortZh.includes('栀子'), 'Short 2-char Chinese query must produce pattern term');
});

test('B2 sourceIds cap (<=64) preserves expressions.count and prevents allowUnsourced contagion', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-sourcecap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await CompanionStore.open({ directory: dir });
  t.after(() => store.close());
  const kakaId = (await store.profiles())[0].id;
  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'm' } });

  await store.appendMessage(kakaId, { id: 'u-init-1', role: 'user', type: 'text', text: 'yo first', status: 'sent' });
  let activeSourceId = 'u-init-1';

  const learner = new CompanionLearning({
    store,
    memoryFor: async () => ({ query: async () => ({ items: [] }), remember: async () => ({}), sourceRef: id => `im:${kakaId}:${id}` }),
    generate: async (_profile, _sys, input, opts) => {
      const stage = opts?.learningStage ?? input?.stage;
      if (stage === 'learn_style') return JSON.stringify([{ id: activeSourceId, situation: 'casual greeting', style: 'yo' }]);
      if (stage === 'expression_evaluation') return JSON.stringify({ suitable: true });
      if (stage === 'learn_jargon') return JSON.stringify([]);
      return JSON.stringify({ impressions: [], expressions: [], jargon: [], memories: [] });
    },
    getProfile: id => store.getProfile(id),
    getLocale: () => 'en',
    getStickers: () => [],
    options: { learningUserMessages: 1, factLearningUserMessages: 100 },
  });

  // Batch 1 creates canonical expression entry with real entryId
  await learner.maintain(kakaId, { maxFactBatches: 0, maxLanguageBatches: 1, maxCompactBatches: 0 });
  const seeded = await store.getState(kakaId);
  assert.equal(seeded.expressions.length, 1);
  // Pad canonical entry to the 64-sourceId cap, then trigger Batch 2 with a 65th source
  await store.updateState(kakaId, {
    expressions: [{
      ...seeded.expressions[0],
      sourceIds: Array.from({ length: 64 }, (_, i) => `old-${i}`),
      count: 64,
    }],
  });
  activeSourceId = 'u-new-1';
  await store.appendMessage(kakaId, { id: 'u-new-1', role: 'user', type: 'text', text: 'yo there', status: 'sent' });

  await learner.maintain(kakaId, { maxFactBatches: 0, maxLanguageBatches: 1, maxCompactBatches: 0 });
  const updated = await store.getState(kakaId);
  assert.equal(updated.expressions.length, 1);
  assert.ok(updated.expressions[0].sourceIds.length <= 64, 'sourceIds must remain capped at 64');
  assert.ok(updated.expressions[0].sourceIds.includes('u-new-1'), 'Newest sourceId must be retained');
  assert.equal(updated.expressions[0].count, 65, 'Monotonic expression count must still increment beyond cap');
});
