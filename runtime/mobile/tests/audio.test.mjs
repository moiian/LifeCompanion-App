import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAudioService, installAudioServices } from '../audio.mjs';
import { createBridge, BridgeError } from '../bridge.mjs';

const installed = createRequire(new URL('../../dsh/package.json', import.meta.url));
const attachmentsUrl = new URL('../attachments.mjs', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('@deepseek-ai/')) return { url: pathToFileURL(installed.resolve(specifier)).href, shortCircuit: true };
  if (context.parentURL === attachmentsUrl && specifier === './publish.mjs')
    return { url: new URL('./fixtures/host-publish.mjs', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });
const { Context } = await import('@deepseek-ai/cordis');
const { default: MobileAttachments } = await import('../attachments.mjs');
const { default: SpeechToText } = await import('@deepseek-ai/dsh-experimental-speech-to-text');
hooks.deregister();

const TOKEN = 'fictional-local-audio-test-token-123456789';
const exec = signal => ({ agent: { id: 'audio-test-agent' }, callId: 'audio-test-call', signal: signal ?? new AbortController().signal });
const wav = Buffer.from('RIFF-fictional-test-audio-WAVE');
const result = value => new Response(JSON.stringify({ ok: true, result: value }), { headers: { 'Content-Type': 'application/json' } });

async function fixture(t, bridge) {
  const home = await mkdtemp(join(tmpdir(), 'droy-audio-'));
  const ctx = new Context();
  await ctx.plugin(MobileAttachments, { dshHome: home });
  const service = createAudioService({ bridge, attachments: ctx.attachments, home, pollMs: 1, getLocale: () => 'zh' });
  t.after(async () => { await service.dispose(); await ctx.fiber.dispose(); await rm(home, { recursive: true, force: true }); });
  return { home, ctx, service, attachments: ctx.attachments };
}

test('completed native recording is streamed into the shared attachment store and keeps trusted ownership', async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
    let body = ''; for await (const part of req) body += part;
    const call = { path: req.url, ...JSON.parse(body) }; requests.push(call);
    assert.equal(call.taskId, 'audio-test-agent');
    if (req.url === '/audio/file') {
      res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(wav); return;
    }
    const value = req.url === '/tool'
      ? { captureId: 'capture-test', state: 'completed', fileReady: true, filePath: '/native/private/audio.wav' }
      : { transcriptId: 'transcript-test', state: 'running' };
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: value }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const bridge = createBridge({ port: server.address().port, token: TOKEN });
  const { service, attachments } = await fixture(t, bridge);
  const stopped = await service.execute('audio_stop', { captureId: 'capture-test', taskId: 'forged' }, exec());
  assert.equal(stopped.audioRef.bytes, wav.length);
  assert.deepEqual(await readFile(attachments.fileHostPath(stopped.audioRef)), wav);
  assert.notEqual(stopped.filePath, '/native/private/audio.wav');
  assert.ok(!requests.some(call => call.audio || call.base64));
  await service.execute('audio_status', { captureId: 'capture-test' }, exec());
  assert.equal(requests.filter(call => call.path === '/audio/file').length, 1, 'immutable recording is published once');
});

test('pure stream capture needs no file and does not invoke an attachment transfer', async t => {
  const calls = [];
  const { service } = await fixture(t, {
    async call(action) { calls.push(action); return { captureId: 'stream-only', state: 'completed', fileReady: false }; },
    async audioFile() { throw new Error('stream-only capture has no file'); },
  });
  const value = await service.execute('audio_stop', { captureId: 'stream-only' }, exec());
  assert.equal(value.state, 'completed'); assert.equal(value.audioRef, undefined);
  assert.deepEqual(calls, ['audio_stop']);
});

test('a paused file transfer preserves the successful stop receipt and can be retried after resume', async t => {
  let paused = true;
  const { service } = await fixture(t, {
    async call() { return { captureId: 'paused-file', state: 'completed', fileReady: true }; },
    async audioFile() {
      if (paused) throw new BridgeError('PERMISSION_DENIED', '音频处理已暂停', { reason: 'operations_paused' });
      return new Response(wav, { headers: { 'Content-Type': 'audio/wav' } });
    },
  });
  const stopped = await service.execute('audio_stop', { captureId: 'paused-file' }, exec());
  assert.equal(stopped.state, 'completed');
  assert.equal(stopped.fileTransferState, 'paused');
  assert.equal(stopped.audioRef, undefined);
  paused = false;
  const resumed = await service.execute('audio_status', { captureId: 'paused-file' }, exec());
  assert.equal(resumed.audioRef.bytes, wav.length);
});

test('native audio errors and binary stream metadata remain failures or bytes, never transcript text', async () => {
  const bodies = [];
  const bridge = createBridge({ port: 3031, token: TOKEN, fetchImpl: async (url, options) => {
    bodies.push(JSON.parse(options.body));
    if (url.endsWith('/audio/frames')) return new Response(Buffer.from([0, 1, 2, 3]), { headers: {
      'Content-Type': 'application/octet-stream', 'X-Droy-Audio-Metadata': JSON.stringify({ nextCursor: 4, sampleRate: 48000, encoding: 'pcm_s16le' }),
    } });
    return new Response(JSON.stringify({ ok: false, error: { code: 'PERMISSION_DENIED', message: '本地转写已关闭' } }), { headers: { 'Content-Type': 'application/json' } });
  } });
  await assert.rejects(bridge.audio({ operation: 'transcribe' }), /IDENTITY_REQUIRED/);
  await assert.rejects(bridge.audio({ operation: 'transcribe', taskId: 'owner', callId: 'asr-call' }), /PERMISSION_DENIED/);
  await assert.rejects(bridge.audioFile({ captureId: 'denied' }), /PERMISSION_DENIED/);
  const response = await bridge.audioFrames({ captureId: 'capture', taskId: 'owner', cursor: 0 });
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([0, 1, 2, 3]));
  assert.equal(JSON.parse(response.headers.get('X-Droy-Audio-Metadata')).nextCursor, 4);
  assert.equal(bodies.at(-1).taskId, 'owner');
});

test('transcription admission cancellation confirms the native call cancellation even before a job id arrives', async () => {
  const controller = new AbortController(), calls = [];
  const bridge = createBridge({ port: 3031, token: TOKEN, fetchImpl: async (url, options) => {
    calls.push({ path: new URL(url).pathname, body: JSON.parse(options.body) });
    if (url.endsWith('/audio')) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
    return result({ cancelled: true });
  } });
  const pending = bridge.audio({ operation: 'transcribe', taskId: 'engine-owner', callId: 'engine-call', inputPath: '/controlled.wav' }, controller.signal);
  controller.abort(new Error('cancel before admission receipt'));
  await assert.rejects(pending, /cancel before admission/);
  assert.deepEqual(calls.map(call => call.path), ['/audio', '/cancel']);
  assert.deepEqual(calls[1].body, { taskId: 'engine-owner', callId: 'engine-call' });
});

test('independent capture does not register an ASR provider, start model preparation or accept old actions', async t => {
  const {ctx} = await fixture(t, {});
  await ctx.plugin(SpeechToText, {defaultProvider:'synthetic-unused'});
  const service = installAudioServices(ctx, {audio() {assert.fail('must not touch audio input');}});
  assert.equal(ctx.speechToText.listProviders().length,0);
  for(const action of ['audio_transcribe','audio_transcript_read','audio_transcription_stop'])
    await assert.rejects(service.execute(action,{},exec()), /AUDIO_OPERATION_UNKNOWN/);
});
