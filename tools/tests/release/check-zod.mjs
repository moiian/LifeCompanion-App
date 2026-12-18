import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { join, isAbsolute } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = process.argv[2], modules = join(root, 'node_modules');
const names = fs.readFileSync(join(root, 'zod-links-v1.txt'), 'utf8').trim().split('\n');
assert.ok(names.length > 1);
assert.equal(fs.existsSync(join(root, 'mobile')), false);
let esmCanonical, cjsCanonical;
for (const [index, name] of names.entries()) {
  const parent = pathToFileURL(join(modules, '@deepseek-ai', name, 'package.json')), req = createRequire(parent);
  const local = fileURLToPath(new URL('node_modules/zod', parent));
  assert.equal(fs.lstatSync(local).isSymbolicLink(), index !== 0);
  if (index) assert.equal(isAbsolute(fs.readlinkSync(local)), false);
  assert.equal(req('zod/package.json').version, '4.4.3');
  const esmURL = import.meta.resolve('zod', parent), cjsPath = req.resolve('zod');
  assert.ok(esmURL.startsWith(pathToFileURL(fs.realpathSync(local) + '/').href));
  assert.ok(cjsPath.startsWith(fs.realpathSync(local) + '/'));
  const esm = await import(esmURL), cjs = req('zod');
  esmCanonical ??= esm; cjsCanonical ??= cjs;
  assert.equal(esm.ZodError, esmCanonical.ZodError); assert.equal(cjs.ZodError, cjsCanonical.ZodError);
  assert.ok(esm.string().safeParse(1).error instanceof esmCanonical.ZodError);
  assert.ok(cjs.string().safeParse(1).error instanceof cjsCanonical.ZodError);
}
const consumer = pathToFileURL(join(modules, '@deepseek-ai/dsh-working-directory/package.json'));
const req = createRequire(consumer);
assert.equal(req('zod/package.json').version, '4.6.7');
assert.ok(req.resolve('zod').startsWith(join(modules, 'zod') + '/'));
assert.ok(import.meta.resolve('zod', consumer).startsWith(pathToFileURL(join(modules, 'zod')+'/').href));
console.log('PASS: ' + names.length + ' zod@4.4.3 consumers; both resolvers, shared errors, root zod@4.6.7');
