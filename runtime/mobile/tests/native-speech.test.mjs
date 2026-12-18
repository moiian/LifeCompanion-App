import assert from 'node:assert/strict';
import test from 'node:test';
import {createNativeSpeech} from '../native-speech.mjs';

test('all legacy speech endpoints return gone without reading any audio or starting native work', async () => {
  const service=createNativeSpeech({});
  for (const path of ['/catalog','/transcribe','/operations/0000','/operations/0000/cancel']) {
    let status,reply; const res={writeHead(code){status=code;},end(data){reply=JSON.parse(data);}};
    await service.handle({url:'/droy/native/speech'+path,resume(){},[Symbol.asyncIterator](){assert.fail('must not process audio');}},res);
    assert.equal(status,410); assert.equal(reply.error.code,'NATIVE_SPEECH_RETIRED');
  }
});
