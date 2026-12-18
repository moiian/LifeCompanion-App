import { readFile } from 'node:fs/promises';
import { requireMobileSession } from './auth.mjs';

const empty = Object.freeze([]);
/** Always present for the maintenance fence; never creates work or opens profile files. */
export function installPetGeneration(ctx) {
  const retired = ['/droy/pets', '/droy/pets/create', '/droy/pets/generate', '/droy/pets/retry', '/droy/pets/status', '/droy/pets/asset'];
  for (const path of retired) ctx.webServer.register({ kind: 'exact', path, handler(req, res) {
    if (!requireMobileSession(req, res)) return;
    res.writeHead(410, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: { code: 'PETS_RETIRED' } }));
  } });
  ctx.webServer.register({ kind: 'exact', path: '/droy/branding/logo', async handler(req, res) {
    if (!requireMobileSession(req, res)) return;
    if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET' }); res.end(); return; }
    // Never interpret a former pet ID as a file path or open a user's draft.
    const logo = await readFile(new URL('./assets/brand-logo.png', import.meta.url));
    res.writeHead(200, { 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    res.end(logo);
  } });
  return Object.freeze({ pendingWork: () => empty });
}
