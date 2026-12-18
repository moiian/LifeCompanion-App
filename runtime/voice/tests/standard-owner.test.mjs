import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createVoiceService, createVoiceHandler } from '../http.mjs';

const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const rejected = code => Object.assign(new Error(`REJECTED: ${code}\nfictional-native-detail`), { code: 'REJECTED' });
async function fixture(t, options = {}) {
  const calls = [], media = { state: 'idle', voiceOperationId: null, sessionId: '', captureId: '', speaking: false };
  let captures = 0, startEvent = 0, eventOwner = null, wakeOwner = null;
  const retired = new Set();
  const config = { entries: { standard: true }, tts: { provider: options.remote ? 'openai' : 'system', url: 'https://synthetic.invalid/v1', voiceId: '', rate: 1 } };
  const active = () => media.state === 'recording';
  function control(input, output = false) {
    const id = input.voiceOperationId ?? null;
    if (output && !active() && id === null) return;
    if (id !== media.voiceOperationId || output && !active()) throw rejected(id === null ? 'VOICE_OPERATION_REQUIRED' : 'VOICE_OWNER_MISMATCH');
  }
  const native = async input => {
    calls.push(structuredClone(input));
    if (options.intercept) { const result = await options.intercept(input, media); if (result !== undefined) return result; }
    if (input.operation === 'status') return { ...media };
    if (input.operation === 'start') {
      if (retired.has(input.voiceOperationId) && !active()) {
        if (media.voiceOperationId === input.voiceOperationId) return { ...media };
        throw rejected('VOICE_OWNER_MISMATCH');
      }
      if (active()) {
        control(input);
        if (media.sessionId !== input.sessionId) throw rejected('VOICE_OWNER_MISMATCH');
      } else {
        Object.assign(media, { state: 'recording', voiceOperationId: input.voiceOperationId ?? null, sessionId: input.sessionId,
          captureId: `synthetic-capture-${++captures}`, speaking: false });
      }
      return { ...media };
    }
    if (input.operation === 'wake.consume') {
      startEvent = input.eventId; eventOwner = input.voiceOperationId ?? null;
      return { consumed: true, startingEventId: startEvent, startingVoiceOperationId: eventOwner, voiceOperationId: wakeOwner };
    }
    if (input.operation === 'wake.claim') { wakeOwner = input.voiceOperationId ?? null; return { voiceClaimed: true, voiceOperationId: wakeOwner }; }
    if (input.operation === 'wake.release') {
      const id = input.voiceOperationId ?? null;
      if ((wakeOwner !== null && id !== wakeOwner) || (eventOwner !== null && id !== eventOwner)) throw rejected('VOICE_OWNER_MISMATCH');
      startEvent = 0; eventOwner = wakeOwner = null;
      return { voiceClaimed: false, voiceOperationId: null, startingEventId: 0, startingVoiceOperationId: null };
    }
    if (input.operation === 'wake.status') return { voiceClaimed: wakeOwner !== null, voiceOperationId: wakeOwner, startingEventId: startEvent, startingVoiceOperationId: eventOwner };
    if (['speak', 'play', 'stop_speaking', 'clear_playback'].includes(input.operation)) {
      control(input, true);
      if (input.operation === 'speak' || input.operation === 'play') media.speaking = true;
      if (input.operation === 'stop_speaking') media.speaking = false;
      return { queued: true };
    }
    if (['poll', 'mute', 'stop'].includes(input.operation)) {
      if (input.operation === 'stop' && input.voiceOperationId !== undefined) retired.add(input.voiceOperationId);
      control(input);
      if (input.operation === 'stop') Object.assign(media, { state: 'ended', speaking: false });
      return { ...media };
    }
    return {};
  };
  const service = createVoiceService({ store: { read: options.read ?? (async () => structuredClone(config)), publicConfig: async () => ({}), key: async () => '' },
    native, realtime: { active: false, stop: async () => ({}) }, getLocale: () => options.locale ?? 'en',
    fetchImpl: options.fetchImpl ?? (() => assert.fail('Owner protocol tests must not use a network model')) });
  const server = createServer(createVoiceHandler({ service, authorize: (req, res) => {
    if (req.headers.authorization === 'Bearer synthetic-owner-fixture') return true;
    res.writeHead(401); res.end(); return false;
  } }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { calls, media, config, service, captures: () => captures, async post(operation, id, rest = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/droy/voice`, { method: 'POST',
      headers: { Authorization: 'Bearer synthetic-owner-fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, ...(id === undefined ? {} : { voiceOperationId: id }), ...rest }) });
    const value = await response.json(); assert.ok(!JSON.stringify(value).includes('fictional-native-detail'));
    return { status: response.status, value, result: value.result };
  } };
}
test('legacy calls and wakes cannot acquire a microphone or a new owner even with valid operation IDs', async t=>{
  const f=await fixture(t);
  for(const op of ['start','wake.consume','wake.configure','wake.claim']) {
    assert.equal((await f.post(op,randomUUID(),{sessionId:'same-r'})).status,410);
  }
  assert.equal(f.captures(),0); assert.equal(f.calls.length,0);
  assert.equal((await f.post('wake.status')).result.enabled,false);
  assert.equal((await f.post('speak',randomUUID(),{text:'stale owner'})).status,409);
  assert.equal((await f.post('speak',undefined,{text:'unscoped ordinary readout'})).status,200);
  assert.equal((await f.post('speak','malformed',{text:'no disclosure'})).status,400);
});
