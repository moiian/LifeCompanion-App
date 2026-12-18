// Native may request host shutdown as soon as it persists the purge. Let the
// exact originating request flush (or disconnect) before closing the host.
const responses = new Map();

export const validRetainedPurgeId = value => typeof value === 'string' &&
  /^memory-management-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

export function trackRetainedPurgeResponse(response, operationId) {
  if (!validRetainedPurgeId(operationId) || responses.has(operationId) ||
    response.destroyed || response.writableFinished) return;
  let release;
  responses.set(operationId, new Promise(resolve => { release = resolve; }));
  const done = () => {
    response.off('finish', done);
    response.off('close', done);
    responses.delete(operationId);
    release();
  };
  response.once('finish', done);
  response.once('close', done);
}

export function waitForRetainedPurgeResponse(operationId) {
  return responses.get(operationId);
}
