// The archive stores the ordinary directory once. Directory symlinks in staging
// are usable by the host tests; os.walk(followlinks=False) omits them from ZIP.
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function inventory(dir, prefix = '') {
  const rows = [];
  for (const name of (await readdir(dir)).sort()) {
    const path = join(dir, name), key = prefix + name, stat = await lstat(path);
    if (stat.isDirectory()) rows.push(['d', key], ...await inventory(path, key + '/'));
    else if (stat.isFile()) rows.push(['f', key, stat.size, digest(await readFile(path))]);
    else throw new Error('Unsupported zod package entry: ' + key);
  }
  return rows;
}
export async function deduplicateZod(staging, lock) {
  const pattern = /^node_modules\/@deepseek-ai\/(dsh-[a-z0-9-]+)\/node_modules\/zod$/;
  const entries = Object.entries(lock.packages).filter(([key, pkg]) => pattern.test(key) && pkg.version === '4.4.3').sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  if (entries.length !== 50 || lock.packages['node_modules/zod'].version !== '4.6.7') throw new Error('Review zod layout for the new lockfile');
  let original, expected;
  const names = [];
  for (const [key] of entries) {
    const path = join(staging, key), owner = dirname(dirname(path));
    // Whole packages deliberately excluded from the Android distribution have no alias.
    if (!await lstat(owner).catch(e => { if (e.code !== 'ENOENT') throw e; return null; })) continue;
    const stat = await lstat(path);
    const name = key.match(pattern)[1];
    names.push(name);
    if (original && stat.isSymbolicLink()) {
      if (await readlink(path) !== relative(dirname(path), original)) throw new Error('Unexpected staged zod link: ' + name);
      continue;
    }
    if (!stat.isDirectory() || JSON.parse(await readFile(join(path,'package.json'))).version !== '4.4.3') throw new Error('Unexpected zod package: ' + name);
    const actual = JSON.stringify(await inventory(path));
    if (!original) { original = path; expected = actual; continue; }
    if (actual !== expected) throw new Error('Non-identical pinned zod payload: ' + name);
    await rm(path, { recursive: true });
    await symlink(relative(dirname(path), original), path, 'dir');
  }
  if (names.length < 2) throw new Error('No deduplicable zod packages found');
  await writeFile(join(staging,'zod-links-v1.txt'), names.join('\n') + '\n');
}
