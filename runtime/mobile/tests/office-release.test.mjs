import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, lstat } from 'node:fs/promises';
import { parsePatch } from '../../../tools/mobile_profile.mjs';

const modules = new URL('../../generated/dsh/node_modules/', import.meta.url);
const text = name => readFile(new URL(name, modules), 'utf8');
test('Android release has no converter, Office skill, executable or conversion registration', async () => {
  for (const name of ['@deepseek-ai/dsh-office-to-pdf', '@deepseek-ai/dsh-skill-office',
    '@deepseek-ai/libreoffice-kit', '@deepseek-ai/libreoffice-kit-wasm', '.bin/dsoffice']) {
    await assert.rejects(lstat(new URL(name, modules)), {code: 'ENOENT'});
  }
  const web = parsePatch(await text('@deepseek-ai/dsh-web-app/cordis.patch.yml'));
  const sdk = parsePatch(await text('@deepseek-ai/dsh-sdk-app/cordis.patch.yml'));
  assert.doesNotMatch(JSON.stringify([web, sdk]), /dsh-office-to-pdf|dsh-skill-office/);
  assert.match(JSON.stringify(web), /dsh-client-ui-sidebar-documentpreview/);
  assert.doesNotMatch(await text('@deepseek-ai/dsh-api-remotes/lib/types/client/index.js'), /officeToPdfRemote/);
  assert.doesNotMatch(await text('@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js'), /apply\$2\(ctx, config\.office\)/);
});
