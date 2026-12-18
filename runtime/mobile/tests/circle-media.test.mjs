import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCircleMedia, CIRCLE_MAX_IMAGE_BYTES } from '../circle/media.mjs';
import { decodePng, encodePng } from '../png.mjs';

const installed = createRequire(new URL('../../dsh/package.json', import.meta.url));
const attachmentsUrl = new URL('../attachments.mjs', import.meta.url).href;
const hook = registerHooks({resolve(specifier, context, next) {
  if (specifier.startsWith('@deepseek-ai/')) return {url:pathToFileURL(installed.resolve(specifier)).href,shortCircuit:true};
  if (context.parentURL === attachmentsUrl && specifier === './publish.mjs')
    return {url:new URL('./fixtures/host-publish.mjs',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const { Context } = await import('@deepseek-ai/cordis');
const { default: MobileAttachments } = await import('../attachments.mjs');
hook.deregister();

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(),'droy-circle-media-'));
  const ctx = new Context();
  await ctx.plugin(MobileAttachments,{dshHome:home});
  t.after(async () => { await ctx.fiber.dispose(); await rm(home,{recursive:true,force:true}); });
  return {home,ctx,media:createCircleMedia({home,attachments:ctx.attachments})};
}
const png = (color = 0xff, width = 6, height = 4) => encodePng({width,height,channels:3,pixels:Buffer.alloc(width*height*3,color)});
const body = (data = png(), mime = 'image/png') => ({mime,base64:data.toString('base64')});
const expect = (code,status) => error => error.code === code && error.status === status;

test('uploads share only normalized Circle PNGs and deduplicate concurrent identical uploads', async t => {
  const {home,media} = await fixture(t);
  const refs = await Promise.all(Array.from({length:4},() => media.upload(body())));
  const [ref] = refs;
  assert.match(ref.id,/^[a-f0-9]{64}$/);
  assert.deepEqual(ref,{id:ref.id,mime:'image/png',width:6,height:4,bytes:png().length,missing:false});
  assert.ok(refs.every(value => value.id === ref.id));
  assert.deepEqual(await readdir(join(home,'circle-media')),[ref.id + '.png']);
  assert.deepEqual(await media.read(ref.id),{...ref,data:png()});
  assert.deepEqual(media.describe({...ref,path:'/untrusted'}),ref);
});

test('bad base64, active types, fake declared MIME, and oversized bytes/pixels fail before decode', async t => {
  const {media} = await fixture(t);
  await assert.rejects(media.upload({mime:'image/png',base64:'AAAA===='}),expect('CIRCLE_IMAGE_ENCODING',422));
  await assert.rejects(media.upload(body(Buffer.from('<svg/>'),'image/svg+xml')),expect('CIRCLE_IMAGE_TYPE',415));
  await assert.rejects(media.upload(body(png(),'image/jpeg')),expect('CIRCLE_IMAGE_TYPE',415));
  await assert.rejects(media.upload(body(Buffer.alloc(CIRCLE_MAX_IMAGE_BYTES+1))),expect('CIRCLE_IMAGE_TOO_LARGE',413));
  const huge = png();
  huge.writeUInt32BE(999_999,16);
  await assert.rejects(media.upload(body(huge)),expect('CIRCLE_IMAGE_TOO_LARGE',413));
});

test('nine distinct files allowed; duplicate/unknown IDs and paths do not enter post metadata', async t => {
  const {media} = await fixture(t);
  const refs = [];
  for (let i=0;i<10;i++) refs.push(await media.upload(body(png(i))));
  assert.deepEqual(await media.resolveImages(refs.slice(0,9).map(r=>r.id)),refs.slice(0,9));
  await assert.rejects(media.resolveImages(refs.map(r=>r.id)),expect('CIRCLE_IMAGE_REFS',422));
  await assert.rejects(media.resolveImages([refs[0].id,refs[0].id]),expect('CIRCLE_IMAGE_REFS',422));
  await assert.rejects(media.resolveImages(['../private-image']),expect('CIRCLE_IMAGE_REFS',422));
  await assert.rejects(media.resolveImages(['a'.repeat(64)]),expect('CIRCLE_IMAGE_MISSING',422));
});

test('sync/cleaned images describe a placeholder without reading private chat or writing a file', async t => {
  const {home,ctx,media} = await fixture(t);
  const privateRef = await ctx.attachments.saveImage({data:png(17),mediaType:'image/png'});
  const remote = {id:privateRef.attachmentId.slice(7),mime:'image/png',bytes:privateRef.bytes,width:privateRef.width,height:privateRef.height};
  assert.deepEqual(media.describe(remote),{...remote,missing:true});
  assert.equal(await media.read(remote.id),null);
  assert.equal(await media.imageForModel(remote),null);
  await assert.rejects(readdir(join(home,'circle-media')),error => error.code === 'ENOENT');
  assert.equal(await media.read('../attachment'),null);
});

test('symbolic links in the media namespace never become authenticated photos', async t => {
  const {home,media} = await fixture(t);
  const ref = await media.upload(body());
  const root = join(home,'circle-media'), outside = join(home,'private.png'), name = join(root,ref.id+'.png');
  await writeFile(outside,png());
  await rm(name);
  await symlink(outside,name);
  assert.equal(media.describe(ref).missing,true);
  assert.equal(await media.read(ref.id),null);
  assert.equal(await media.imageForModel(ref),null);
  await media.upload(body());
  assert.deepEqual(await readFile(outside),png(),'replacement must not modify symlink target');
  await rm(root,{recursive:true});
  const other = join(home,'not-circle');
  await mkdir(other);
  await symlink(other,root);
  await assert.rejects(media.upload(body()),expect('CIRCLE_MEDIA_STORAGE',500));
  assert.deepEqual(await readdir(other),[]);
});

test('read checks digest and images for vision use a bounded DSH-compatible PNG reference', async t => {
  const {home,ctx,media} = await fixture(t);
  const ref = await media.upload(body(png(139,800,600)));
  assert.equal(await media.imageForModel({...ref,width:1}),null);
  const block = await media.imageForModel(ref);
  assert.equal(block.type,'image');
  assert.match(block.attachment.attachmentId,/^sha256:[a-f0-9]{64}$/);
  assert.ok(block.attachment.bytes <= 512*1024);
  const result = await ctx.attachments.readImageRequest(block.attachment,{width:96,height:96,maxBytes:8192});
  const decoded = decodePng(result.data);
  assert.equal(decoded.width,96);
  assert.equal(decoded.height,72);
  assert.equal(decoded.pixels[0],139);
  const data = Buffer.from((await media.read(ref.id)).data);
  data[data.length-1] ^= 1;
  await writeFile(join(home,'circle-media',ref.id+'.png'),data);
  assert.equal(await media.read(ref.id),null);
  assert.equal(await media.imageForModel(ref),null);
});
