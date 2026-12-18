import { createHash, randomUUID } from 'node:crypto';
import { BridgeError } from './bridge.mjs';
import { resolveMobileLocale } from './locale.mjs';
import { translateBackendText } from './backend-i18n.mjs';

function identity(exec, locale) {
  const message = text => translateBackendText(text, locale);
  if (!exec?.agent?.id || !exec.callId) throw new BridgeError('IDENTITY_REQUIRED', message('音频工具调用缺少引擎身份'));
  return { taskId: String(exec.agent.id), callId: String(exec.callId) };
}

/** Audio jobs stay native-owned, so an ordinary Agent idle does not stop them. */
export function createAudioService({ bridge, attachments, getLocale = () => process.env.DROY_LOCALE }) {
  const message = text => translateBackendText(text, getLocale());
  const published = new Map();
  const turns = new Map(), cleaning = new Map();
  function track(turn, kind, id, owner) {
    if (!turn || !id) return;
    if (turn.resources.some(item => item.kind === kind && item.id === id)) return;
    turn.resources.push({ kind, id, owner });
  }

  function cancelTurn(turn) {
    const owners = new Set(turn.resources.map(item => item.owner.taskId));
    const operation = (async () => {
      const results = await Promise.allSettled(turn.resources.map(item =>
        bridge.call('audio_stop', { captureId: item.id }, {
          agent: { id: item.owner.taskId }, callId: `audio-turn-stop-${randomUUID()}`, signal: AbortSignal.timeout(15000),
        })));
      const failures = results.filter(item => item.status === 'rejected').map(item => item.reason);
      if (failures.length) throw new AggregateError(failures, message('本轮音频停止尚未全部确认'));
    })();
    for (const owner of owners) cleaning.set(owner, operation);
    operation.finally(() => { for (const owner of owners) if (cleaning.get(owner) === operation) cleaning.delete(owner); }).catch(() => {});
    return operation;
  }

  function sessionEvent(session, event) {
    if (event.type === 'turn/start') turns.set(String(session.id), { turn: event.data.turn, resources: [] });
    if (event.type === 'step/start') {
      const turn = turns.get(String(session.id));
      if (turn?.turn === event.data.turn) turn.step = event.data.step;
    }
    if (event.type !== 'turn/end') return;
    const turn = turns.get(String(session.id));
    if (!turn || turn.turn !== event.data.turn) return;
    turns.delete(String(session.id));
    if (event.data.reason?.kind === 'aborted' && event.data.reason.reason?.kind === 'user') return cancelTurn(turn);
  }

  async function captureResult(value, exec) {
    if (Array.isArray(value.captures)) return { ...value, captures: await Promise.all(value.captures.map(item => captureResult(item, exec))) };
    const { filePath: _nativePath, ...metadata } = value;
    if (!value.fileReady || !value.captureId) return metadata;
    const owner = identity(exec, getLocale());
    const key = `${owner.taskId}:${value.captureId}`;
    let saving = published.get(key);
    if (!saving) {
      saving = (async () => {
        const response = await bridge.audioFile({ captureId: value.captureId, ...owner }, exec.signal);
        return attachments.saveFileStream({ name: `${value.captureId}.wav`, data: response.body, signal: exec.signal });
      })();
      published.set(key, saving);
      saving.catch(() => { if (published.get(key) === saving) published.delete(key); });
    }
    let audioRef;
    try { audioRef = await saving; }
    catch (error) {
      // Stopping remains available while operations are paused; reading audio
      // bytes does not. Keep the native stop receipt and defer only the export.
      if (error instanceof BridgeError && error.details.reason === 'operations_paused')
        return { ...metadata, fileTransferState: 'paused' };
      throw error;
    }
    return { ...metadata, audioRef, filePath: attachments.fileHostPath(audioRef) };
  }

  async function execute(action, args, exec) {
    exec.signal.throwIfAborted();
    const owner = identity(exec, getLocale());
    await cleaning.get(owner.taskId);
    const turn = turns.get(String(exec.agent.session?.id ?? exec.agent.id));
    // Provider tool-call ids may repeat in another model response. Native
    // persistent-job deduplication needs the engine-owned turn/step as well.
    if (turn) owner.callId = createHash('sha256').update(JSON.stringify([turn.turn, turn.step, owner.callId])).digest('hex');
    if (action === 'audio_start' || action === 'audio_status' || action === 'audio_stop') {
      const result = await bridge.call(action, args, { ...exec, callId: owner.callId });
      if (action === 'audio_start') track(turn, 'capture', result.captureId, owner);
      return captureResult(result, exec);
    }
    throw new BridgeError('AUDIO_OPERATION_UNKNOWN', message('未知音频工具'));
  }
  return { execute, captureResult, sessionEvent, settle: owner => cleaning.get(String(owner)),
    async dispose() { await Promise.allSettled([...cleaning.values()]); published.clear(); turns.clear(); } };
}

export function installAudioServices(ctx, bridge) {
  const audio = createAudioService({ bridge, attachments: ctx.attachments, getLocale: () => resolveMobileLocale(ctx) });
  ctx.provide('droyAudio', audio);
  ctx.effect(() => () => audio.dispose());
  ctx.on('session/event', (session, event) => audio.sessionEvent(session, event));
  return audio;
}
