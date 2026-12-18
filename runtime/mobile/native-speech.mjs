import { resolveMobileLocale } from './locale.mjs';

// Keep the old URL deterministic for installed clients; do not inspect audio or start a job.
export function createNativeSpeech(ctx) {
  return { async handle(req, res) {
    req.resume();
    res.writeHead(410, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: {code: 'NATIVE_SPEECH_RETIRED',
      message: resolveMobileLocale(ctx) === 'zh' ? '本地语音识别已停用。' : 'Local speech recognition has been retired.'} }));
  } };
}
