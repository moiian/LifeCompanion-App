import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { after } from 'node:test';
const hooks = registerHooks({
  resolve(specifier,context,next){
    if(specifier==='@droyagent/memory/schema')return {url:new URL('../../memory/schema.mjs',import.meta.url).href,shortCircuit:true};
    if(specifier==='@droyagent/memory/memos')return {url:new URL('../../memory/memos/store.mjs',import.meta.url).href,shortCircuit:true};
    return next(specifier,context);
  },
});
after(()=>hooks.deregister());
const {openCircleStore}=await import('../circle/store.mjs');
const {openPeerRelations}=await import('../circle/relations.mjs');
const {captureCircle,runCircleSync,validateCircleSnapshot}=await import('../circle/sync.mjs');
const {githubClient}=await import('../memory-sync/github.mjs');
const {createNativeMemorySync}=await import('../memory-sync/controller.mjs');

const input = {operation:'circle-sync',repository:'example-owner/synthetic-only',repositoryId:42,confirmed:true};
const fr = x=>JSON.parse(JSON.stringify(x));
const invalid = code=>({code});
function transport(value=null){
  const hub={value,calls:[],id:42,async inspect(options){
    hub.calls.push('inspect');assert.deepEqual(options,{circleOnly:true});return {repositoryId:hub.id};
  },async readCircle(){hub.calls.push('read');return hub.value===null?null:fr(hub.value);},
  async publishCircle(remote,snapshot){hub.calls.push('publish');hub.value=fr(snapshot);return 'f'.repeat(40);}};
  return hub;
}
async function fixture(t,now=()=>1_000){
  const home=await mkdtemp(join(tmpdir(),'circle-sync-test-'));
  const store=openCircleStore({home,now,media:{describe:m=>({...m,missing:true})}});
  const relations=openPeerRelations({db:store.db,now:()=>1_000,members:()=>[{id:'amy'},{id:'bea'}]});
  t.after(async()=>{store.close();await rm(home,{recursive:true,force:true});});
  return {store,relations};
}
function seed({store,relations}){
  const post=store.post({text:'A verified local test',images:[{id:'photo1',mime:'image/png',bytes:100,width:12,height:9}]});
  store.like({actor:'amy',postId:post.id});
  const first=store.comment({actor:'amy',postId:post.id,text:'First'});
  const comment=store.comment({actor:'me',postId:post.id,text:'Parent',replyToCommentId:first.id});
  store.comment({actor:'amy',postId:post.id,text:'Child',replyToCommentId:comment.id});
  store.deleteComment({actor:'me',postId:post.id,commentId:comment.id});
  store.readNotices();
  store.patchProfile('me',{coverPresetId:'sky',signature:'Sign'});
  relations.record({selfId:'amy',targetId:'bea',sourceId:'fixture1',kind:'comment',delta:{affection:-7},emotion:{irritation:.12},at:1_000});
}
test('manual backup and checked empty-device restore keep text, reply tree, notices and peers; no replay or media bytes',async t=>{
  const a=await fixture(t),b=await fixture(t),github=transport();
  seed(a);
  assert.deepEqual(await runCircleSync({store:a.store,github,input}),{status:'uploaded',commit:'f'.repeat(40)});
  assert(!JSON.stringify(github.value).includes('Parent'));
  assert.equal(JSON.parse(github.value.posts[0].images_json)[0].id,'photo1');
  await assert.rejects(runCircleSync({store:b.store,github,input}),invalid('SYNC_RESTORE_CONFIRM_REQUIRED'));
  const {restoreChoice,counts}=await runCircleSync({store:b.store,github,input:{...input,operation:'circle-inspect',confirmed:undefined,choice:undefined}});
  assert.equal(counts.comments,3);assert.equal(counts.peer_relation_events,1);
  assert.deepEqual(await runCircleSync({store:b.store,github,input:{...input,choice:restoreChoice}}),{status:'restored',commit:null});
  assert.deepEqual(captureCircle(a.store),captureCircle(b.store));
  assert.equal(b.store.highWater(),0);
  assert.equal(b.store.feed().posts[0].images[0].missing,true);
  assert.equal((await runCircleSync({store:b.store,github,input})).status,'unchanged');
});
test('bad IDs, no explicit confirmation, secrets, local races and divergent revisions fail closed',async t=>{
  const a=await fixture(t),b=await fixture(t),github=transport();
  seed(a);
  await assert.rejects(runCircleSync({store:a.store,github,input:{...input,repositoryId:undefined}}),invalid('SYNC_INVALID_INPUT'));
  await assert.rejects(runCircleSync({store:a.store,github,input:{...input,confirmed:false}}),invalid('SYNC_INVALID_INPUT'));
  github.id=21;
  await assert.rejects(runCircleSync({store:a.store,github,input}),invalid('SYNC_REPOSITORY_CHANGED'));
  assert.deepEqual(github.calls,['inspect']);
  github.id=42;
  await runCircleSync({store:a.store,github,input});
  const {restoreChoice}=await runCircleSync({store:b.store,github,input:{operation:'circle-inspect',repositoryId:42}});
  b.store.post({text:'Local concurrent edit'});
  await assert.rejects(runCircleSync({store:b.store,github,input:{...input,choice:restoreChoice}}),invalid('SYNC_RESTORE_REFRESH'));
  assert.equal((await runCircleSync({store:b.store,github,input})).status,'conflict');
  for(const snippet of ['Bearer secret-synthetic', 'content://com.example/resource', 'data:image/png;base64,AAA']) {
    const copy=fr(github.value);copy.posts[0].text=snippet;
    assert.throws(()=>validateCircleSnapshot(copy),invalid('SYNC_SENSITIVE_CONTENT'));
  }
  const copy=fr(github.value),images=JSON.parse(copy.posts[0].images_json);
  images[0].path='/tmp/somewhere';copy.posts[0].images_json=JSON.stringify(images);
  assert.throws(()=>validateCircleSnapshot(copy),invalid('SYNC_CIRCLE_SNAPSHOT_INVALID'));
  let faulted=false;
  const original=github.readCircle;
  github.readCircle=async()=>{if(!faulted){faulted=true;a.store.post({text:'Concurrent local edit'});}return original();};
  await assert.rejects(runCircleSync({store:a.store,github,input}),invalid('SYNC_LOCAL_CHANGED'));
});
test('Circle-only GitHub transport is synthetic, refuses concurrent head, and leaves the Memory tree intact',async t=>{
  const a=await fixture(t);seed(a);
  const head='a'.repeat(40),tree='b'.repeat(40),commit='c'.repeat(40);
  const calls=[];let current=head,race=true,count=0;
  const request=async(url,options)=>{
    assert(url.startsWith('https://api.github.com/repos/example-owner/synthetic-only'));
    const path=url.slice('https://api.github.com/repos/example-owner/synthetic-only'.length);
    const body=options.body?JSON.parse(options.body):null;
    calls.push({path,method:options.method,body});
    let value;
    if(path==='')value={private:true,visibility:'private',full_name:input.repository,default_branch:'main',id:42};
    else if(path==='/git/ref/heads/main'){
      if(++count===2&&race)current='e'.repeat(40);
      value={object:{sha:current}};
    }
    else if(path.startsWith('/git/commits/')&&options.method==='GET')value={tree:{sha:tree}};
    else if(path.startsWith('/git/trees/')&&options.method==='GET')value={truncated:false,tree:[{path:'Memory',type:'tree',mode:'040000',sha:'d'.repeat(40)}]};
    else if(path==='/git/blobs')value={sha:createHash('sha1').update(body.content).digest('hex')};
    else if(path==='/git/trees')value={sha:tree};
    else if(path==='/git/commits')value={sha:commit};
    else if(path==='/git/refs/heads/main'){assert.equal(body.force,false);current=body.sha;value={object:{sha:current}};}
    else assert.fail(path);
    return Response.json(value);
  };
  const github=githubClient({repository:input.repository,repositoryId:42,token:'github_pat_'+'z'.repeat(30),request});
  await assert.rejects(runCircleSync({store:a.store,github,input}),invalid('SYNC_REMOTE_CONFLICT'));
  assert(!calls.some(x=>x.method==='PATCH'));
  race=false;current=head;
  assert.equal((await runCircleSync({store:a.store,github,input})).commit,commit);
  const overlay=calls.find(x=>x.path==='/git/trees'&&x.method==='POST');
  assert.equal(overlay.body.base_tree,tree);
  assert.deepEqual(overlay.body.tree.map(x=>x.path),['Circle/snapshot.json']);
});
test('native controller runs only explicitly selected circle operation and bypasses private-memory recovery',async t=>{
  const a=await fixture(t),github=transport();seed(a);
  const runtime={circleStore:a.store,memorySpaces:{list(){assert.fail('not a memory sync');}}};
  const sync=createNativeMemorySync(new Map([['droyCompanions',runtime]]),{clientFactory:()=>github});
  const result=await sync({operation:'circle-inspect',repository:input.repository,repositoryId:42});
  assert.equal(result.direction,'upload');
  assert.equal(github.value,null);
  assert.equal((await sync(input)).status,'uploaded');
});

test('malformed reply references roll back the whole restore; oversized snapshots are rejected',async t=>{
  const a=await fixture(t),b=await fixture(t);seed(a);
  const value=fr(captureCircle(a.store));
  value.comments.find(x=>x.reply_to_comment_id!==null).reply_to_comment_id='missing-parent';
  const github=transport(value);
  const {restoreChoice}=await runCircleSync({store:b.store,github,input:{operation:'circle-inspect',repositoryId:42}});
  await assert.rejects(runCircleSync({store:b.store,github,input:{...input,choice:restoreChoice}}));
  assert.equal(b.store.db.prepare('SELECT count(*) AS n FROM posts').get().n,0);
  assert.equal(b.store.db.prepare('SELECT count(*) AS n FROM peer_relation_events').get().n,0);
  assert.equal(b.store.highWater(),0);
  const big=fr(captureCircle(a.store));
  big.posts=Array.from({length:800},(_,i)=>({...big.posts[0],id:'p'+i,text:'字'.repeat(2000)}));
  assert.throws(()=>validateCircleSnapshot(big),invalid('SYNC_LIMIT'));
});

test('opaque legacy dependency survives backup and restore, only matching author/source is forgotten',async t=>{
  const a=await fixture(t),b=await fixture(t),c=await fixture(t),github=transport();
  const dep='1'.repeat(64),unrelated='2'.repeat(64),sameSourceDifferentActor='3'.repeat(64);
  const row=(actor,label,dependency)=> {
    const origin=createHash('sha256').update(label).digest('hex');
    const post=a.store.post({actor,text:label,source:'mood',sourceId:origin});
    a.store.bindSources(post.id,[dependency]);return post.id;
  };
  const target=row('amy','Only this dynamic is forgotten',dep);
  const other=row('amy','Unrelated dynamic',unrelated);
  const independent=row('bea','Different author scope',sameSourceDifferentActor);
  await runCircleSync({store:a.store,github,input});
  assert.equal(github.value.circle_post_sources.length,3);
  assert.deepEqual(Object.keys(github.value.circle_post_sources[0]).sort(),['post_id','source_id']);
  const malformed=fr(github.value);
  malformed.circle_post_sources[0].source_id='raw-message-id';
  assert.throws(()=>validateCircleSnapshot(malformed),invalid('SYNC_CIRCLE_SNAPSHOT_INVALID'));
  const {restoreChoice}=await runCircleSync({store:b.store,github,input:{operation:'circle-inspect',repositoryId:42}});
  await runCircleSync({store:b.store,github,input:{...input,choice:restoreChoice}});
  b.store.forgetSources('amy',[dep]);
  assert.equal(b.store.get(target),null);
  assert(b.store.get(other));assert(b.store.get(independent));
  assert(!captureCircle(b.store).circle_post_sources.some(x=>x.post_id===target));
  c.store.forgetSources('amy',[dep]);
  await assert.rejects(runCircleSync({store:c.store,github,input:{...input,choice:restoreChoice}}),
    invalid('SYNC_CIRCLE_RESTORE_PRIVACY_CONFLICT'));
  assert.equal(c.store.feed().posts.length,0);
});

test('a local change during remote publish is not acknowledged by the snapshot receipt',async t=>{
  const a=await fixture(t),github=transport();seed(a);
  const publish=github.publishCircle;
  github.publishCircle=async (...args)=>{
    const result=await publish(...args);
    a.store.post({text:'Changed while CAS was in flight'});
    github.publishCircle=publish;
    return result;
  };
  assert.equal((await runCircleSync({store:a.store,github,input})).status,'uploaded');
  assert.equal(github.value.posts.length,1);
  const inspect=await runCircleSync({store:a.store,github,input:{operation:'circle-inspect',repositoryId:42}});
  assert.equal(inspect.direction,'upload');
  assert.equal((await runCircleSync({store:a.store,github,input})).status,'uploaded');
  assert.equal(github.value.posts.length,2);
  assert.equal((await runCircleSync({store:a.store,github,input})).status,'unchanged');
});

test('public AI signature backup keeps absolute expiry, opaque fences, and user signature separate',async t=>{
  let targetTime=1100;
  const a=await fixture(t),b=await fixture(t,()=>targetTime),c=await fixture(t),github=transport();
  const origin='4'.repeat(64),dep='5'.repeat(64);
  a.store.setPublicSignature('amy',{signature:'Public persona signature',expiresAt:1200,origin,sourceDeps:[dep]});
  a.store.patchProfile('amy',{coverPresetId:'sky'});
  a.store.patchProfile('me',{signature:'User signature'});
  await runCircleSync({store:a.store,github,input});
  const sig=github.value.circle_public_signatures[0];
  assert.equal(sig.expires_at,1200);
  assert.deepEqual(JSON.parse(sig.source_deps_json),[dep]);
  for(const mutation of [s=>s.owner_id='me',s=>s.origin='raw-id',s=>s.source_deps_json=JSON.stringify([dep,dep])]){
    const bad=fr(github.value);mutation(bad.circle_public_signatures[0]);
    assert.throws(()=>validateCircleSnapshot(bad),invalid('SYNC_CIRCLE_SNAPSHOT_INVALID'));
  }
  const {restoreChoice}=await runCircleSync({store:b.store,github,input:{operation:'circle-inspect',repositoryId:42}});
  await runCircleSync({store:b.store,github,input:{...input,choice:restoreChoice}});
  assert.equal(b.store.profile('amy').signature,'Public persona signature');
  assert.equal(b.store.profile('amy').coverPresetId,'sky');
  assert.equal(b.store.profile('me').signature,'User signature');
  targetTime=1200;
  assert.equal(b.store.profile('amy').signature,'');
  assert.equal(b.store.profile('amy').coverPresetId,'sky');
  c.store.forgetSources('amy',[dep]);
  await assert.rejects(runCircleSync({store:c.store,github,input:{...input,choice:restoreChoice}}),
    invalid('SYNC_CIRCLE_RESTORE_PRIVACY_CONFLICT'));
  b.store.withdrawPublicSignature('amy',origin);
  await runCircleSync({store:b.store,github,input});
  assert.deepEqual(github.value.circle_public_signatures,[]);
  assert.equal(b.store.profile('me').signature,'User signature');
});
test('withdrawing the sole backed-up public signature publishes an empty remote snapshot',async t=>{
  const a=await fixture(t),github=transport(),origin='6'.repeat(64);
  a.store.setPublicSignature('amy',{signature:'To be withdrawn',expiresAt:2000,origin});
  await runCircleSync({store:a.store,github,input});
  a.store.withdrawPublicSignature('amy',origin);
  assert.equal((await runCircleSync({store:a.store,github,input})).status,'uploaded');
  assert.deepEqual(github.value.circle_public_signatures,[]);
  assert.equal((await runCircleSync({store:a.store,github,input})).status,'unchanged');
});
