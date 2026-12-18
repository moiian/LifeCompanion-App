import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { installPetGeneration } from '../pet-generation.mjs';

test('retired pet routes cannot write or block user tasks; canonical brand logo remains authenticated', async t => {
  const routes = new Map(), old = process.env.DROY_WEB_TOKEN;
  process.env.DROY_WEB_TOKEN = 'fictional-retirement-validation-token';
  t.after(() => { if (old === undefined) delete process.env.DROY_WEB_TOKEN; else process.env.DROY_WEB_TOKEN = old; });
  const owner = installPetGeneration({ webServer: { register: ({path, handler}) => routes.set(path, handler) } });
  assert.deepEqual(Object.keys(owner), ['pendingWork']);
  assert.ok(Object.isFrozen(owner.pendingWork()));
  assert.deepEqual(owner.pendingWork(), []);
  assert.equal(owner.pendingWork(), owner.pendingWork());
  const request = async (path, method, auth, query = '') => {
    const res = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } };
    await routes.get(path)({ method, url:path+query, headers: {host:'127.0.0.1:1234', cookie:auth ? 'droy_session='+process.env.DROY_WEB_TOKEN : ''} }, res);
    return res;
  };
  for (const path of routes.keys()) {
    assert.equal((await request(path, 'GET', false)).status, 401);
    if (path.startsWith('/droy/pets')) assert.equal((await request(path, 'POST', true)).status, 410);
  }
  assert.equal((await request('/droy/branding/logo','POST',true)).status,405);
  const response = await request('/droy/branding/logo','GET',true,'?petId=..%2Fprivate');
  assert.equal(response.status,200); assert.equal(response.headers['Content-Type'],'image/png');
  assert.deepEqual(response.body, await readFile(new URL('../assets/brand-logo.png',import.meta.url)));
});
