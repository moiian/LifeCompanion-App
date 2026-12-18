import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openCircleStore } from '../circle/store.mjs';

const sig = x => createHash('sha256').update(x).digest('hex');
const image = { id:sig('synthetic.png'),mime:'image/png',bytes:100,width:12,height:12 };
function sandbox(t, opts = {}) {
  const home = mkdtempSync(join(tmpdir(),'droy-circle-test-'));
  let time = 1710000000000;
  const store = openCircleStore({ home, now: () => time++, ...opts });
  t.after(()=>{store.close();rmSync(home,{recursive:true,force:true});});
  return { store, home };
}
const code = (expected, fn) => assert.throws(fn, e => e.code === expected);

test('independent SQLite WAL persistent schema, stable pagination and same-origin histories', t => {
  const {store,home} = sandbox(t);
  assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,1);
  const u=store.post({text:'同一分钟',createdAt:123});
  const a=store.post({actor:'actor-a',text:'情绪动态',source:'mood',sourceId:sig('source'),createdAt:123});
  store.post({actor:'actor-a',text:'旧启动动态',source:'startup',sourceId:sig('source2'),createdAt:1});
  assert.equal(store.post({actor:'actor-a',text:'不可重复',source:'mood',sourceId:sig('source'),createdAt:130}).id,a.id);
  const one=store.feed({limit:1});
  const rest=store.feed({limit:2,cursor:one.nextCursor});
  assert.equal(new Set([...one.posts,...rest.posts].map(x=>x.id)).size,3);
  assert.equal(rest.nextCursor,null);
  assert.equal(store.feed({authorId:'actor-a'}).posts[0].id,a.id);
  store.like({postId:a.id});
  assert.equal(store.feed({authorId:'actor-a'}).posts[0].likedByMe,true);
  const second = openCircleStore({home});
  try { assert.equal(second.get(u.id).text,'同一分钟'); } finally {second.close();}
  code('CIRCLE_INVALID_CURSOR',()=>store.feed({cursor:'invalid'}));
  code('CIRCLE_INVALID_LIMIT',()=>store.feed({limit:101}));
});

test('idempotent likes, cross-notices, owner restrictions, user deletion cascade and orphan-safe comments',t=>{
  const {store}=sandbox(t);
  const user=store.post({text:'今天完成一些事'});
  const other=store.post({actor:'actor-a',text:'天气'});
  code('CIRCLE_NOT_OWNER',()=>store.deletePost({postId:other.id}));
  const ai=store.comment({actor:'actor-a',postId:user.id,text:'不错'});
  code('CIRCLE_COMMENT_NOT_FOUND',()=>store.comment({postId:other.id,text:'reply',replyToCommentId:ai.id}));
  store.like({postId:user.id,actor:'actor-a'});store.like({postId:user.id,actor:'actor-a'});
  assert.equal(store.notices().unreadNoticeCount,2);
  store.like({postId:user.id,actor:'actor-a',liked:false});
  assert.equal(store.notices().unreadNoticeCount,1);
  const userC=store.comment({postId:user.id,text:'谢谢',replyToCommentId:ai.id});
  const answer=store.comment({actor:'actor-a',postId:user.id,text:'加油',replyToCommentId:userC.id});
  assert.equal(store.notices().notices[0].type,'reply');
  code('CIRCLE_NOT_OWNER',()=>store.deleteComment({postId:user.id,commentId:ai.id}));
  store.deleteComment({postId:user.id,commentId:userC.id});
  const child=store.get(user.id).comments.find(x=>x.id===answer.id);
  assert.equal(child.parentDeleted,true);assert.equal(child.parentAuthorId,null);
  assert.equal(store.feed().unreadNoticeCount,1);
  assert.equal(store.readNotices().unreadNoticeCount,0);
  assert.ok(store.notices().notices.every(x=>x.readAt!==null));
  store.deletePost({postId:user.id});
  assert.equal(store.notices().notices.length,0);
  assert.equal(store.get(user.id),null);
});

test('4 AI replies on each post plus one targeted user interjection; double replies cannot consume twice',t=>{
  const {store,home}=sandbox(t);
  const p=store.post({actor:'actor-a',text:'试试'});
  const competitor=openCircleStore({home});
  try {
    let c=store.comment({actor:'actor-b',postId:p.id,text:'开始'});
    const first=c;
    for(let i=0;i<4;i++) c=(i%2?store:competitor).comment({
      actor:i%2?'actor-b':'actor-a',postId:p.id,text:'边界',replyToCommentId:c.id
    });
    assert.equal(store.replyCount(p.id),4);
    assert.equal(competitor.canReply('actor-a',p.id,c.id),false);
    code('CIRCLE_REPLY_LIMIT',()=>competitor.comment({actor:'actor-a',postId:p.id,text:'第五次',replyToCommentId:c.id}));
    const user=store.comment({postId:p.id,text:'我来劝和',replyToCommentId:first.id});
    assert.equal(store.canReply('actor-b',p.id,user.id),true);
    code('CIRCLE_USER_REPLY_NOT_GRANTED',()=>competitor.comment({actor:'actor-a',postId:p.id,text:'不相关',replyToCommentId:user.id}));
    const response=store.comment({actor:'actor-b',postId:p.id,text:'好',replyToCommentId:user.id,sourceId:'someAction'});
    assert.equal(competitor.comment({actor:'actor-b',postId:p.id,text:'retry',replyToCommentId:user.id,sourceId:'someAction'}).id,response.id);
    code('CIRCLE_DUPLICATE_REPLY',()=>competitor.comment({actor:'actor-b',postId:p.id,text:'重发',replyToCommentId:user.id}));
    assert.equal(store.replyCount(p.id),4);
  } finally {competitor.close();}
});

test('bounded per-AI reads advance by observed prefix, not by writes during inference',t=>{
  const {store}=sandbox(t);
  const posts = Array.from({length:8},(_,i)=>store.post({text:'第'+(i+1)+'条'}));
  const first=store.pending('actor-a',{eligiblePost:(p)=>p.id===posts[2].id?'defer':true});
  assert.equal(first.posts.length,2);store.markSeen('actor-a',first.cursor);
  const second=store.pending('actor-a');assert.equal(second.posts.length,6);
  const later=store.comment({postId:posts[0].id,text:'模型推理过程中来的评论'});
  store.markSeen('actor-a',second.cursor);
  const third=store.pending('actor-a');
  assert.equal(third.posts.length,1);assert.equal(third.events[0].commentId,later.id);
  store.markSeen('actor-a',third.cursor);
  assert.deepEqual(store.pending('actor-a').posts,[]);
  assert.equal(store.pending('actor-b').posts.length,6);
  assert.throws(()=>store.tx(()=>{store.post({text:'应当回滚'});throw Error('stop');}),/stop/);
  assert.equal(store.feed().posts.some(p=>p.text==='应当回滚'),false);
});

test('text codepoints, profile patch restrictions, metadata and hidden projection boundaries',t=>{
  const hidden = new Set();
  const {store}=sandbox(t,{visible:id=>!hidden.has(id),media:{describe:meta=>({...meta,missing:true})}});
  const photo=store.post({images:[image]});assert.equal(photo.images[0].missing,true);
  code('CIRCLE_INVALID_IMAGES',()=>store.post({images:[{...image,mime:'text/html'}]}));
  code('CIRCLE_INVALID_IMAGES',()=>store.post({images:[image,image]}));
  code('CIRCLE_INVALID_TEXT',()=>store.post({text:'🙂'.repeat(2001)}));
  store.post({text:'🙂'.repeat(2000)});
  code('CIRCLE_INVALID_TEXT',()=>store.comment({postId:photo.id,text:'🙂'.repeat(501)}));
  store.patchProfile('me',{signature:'🙂'.repeat(80),coverMedia:image});
  code('CIRCLE_INVALID_TEXT',()=>store.patchProfile('me',{signature:'🙂'.repeat(81)}));
  code('CIRCLE_NOT_OWNER',()=>store.patchProfile('actor-a',{signature:'foreign'}));
  store.patchProfile('actor-a',{coverPresetId:'clouds'});
  assert.equal(store.profile('me').coverMedia.missing,true);
  assert.deepEqual(store.settings(),{backupModel:null});
  assert.deepEqual(store.patchSettings({backupModel:{provider:'openai',model:'model-v1'}}),{backupModel:{provider:'openai',model:'model-v1'}});
  code('CIRCLE_INVALID_MODEL',()=>store.patchSettings({backupModel:{provider:'openai',model:'https://private.example'}}));
  code('CIRCLE_INVALID_MODEL',()=>store.patchSettings({backupModel:{provider:'openai',model:'one',apiKey:'do-not-store'}}));
  const secret=store.post({actor:'actor-a',text:'hidden content'});
  store.comment({actor:'actor-a',postId:photo.id,text:'hidden comment'});
  store.like({actor:'actor-a',postId:photo.id});
  hidden.add('actor-a');
  assert.equal(store.get(secret.id),null);assert.equal(store.feed().unreadNoticeCount,0);
  assert.deepEqual(store.get(photo.id).comments,[]);assert.deepEqual(store.get(photo.id).likes,[]);
  assert.ok(store.profiles().every(x=>x.ownerId!=='actor-a'));
});

test('archive uses stable hashed source dependencies and does not re-import forgotten mood posts',t=>{
  const {store}=sandbox(t);
  const sourceId=sig('mood'),dep=sig('synthetic-private-origin-label');
  const [p]=store.reconcileDynamics('actor-a',[{text:'可公开的动态',createdAt:1,source:'mood',sourceId,deps:[dep]}]);
  assert.ok(p);
  assert.equal(store.reconcileDynamics('actor-a',[{text:'重复',createdAt:2,source:'mood',sourceId,deps:[dep]}])[0].id,p.id);
  store.reconcileDynamics('actor-a',[]); // The 30-day legacy window naturally rolls forward.
  assert.equal(store.get(p.id).id,p.id);
  store.forgetSources('actor-a',[dep]);
  assert.equal(store.get(p.id),null);
  assert.deepEqual(store.reconcileDynamics('actor-a',[{text:'不应复活',createdAt:1,source:'mood',sourceId,deps:[dep]}]),[]);
  const a=store.post({text:'still safe'});
  store.comment({actor:'actor-a',postId:a.id,text:'forget me'});
  store.forgetActor('actor-a');
  assert.deepEqual(store.get(a.id).comments,[]);
  assert.equal(store.get(a.id).text,'still safe');
});

test('text snapshot roundtrip retains tombstones and unread state with no fake new feed events',t=>{
  const {store}=sandbox(t);
  const {store:newStore}=sandbox(t,{media:{describe:meta=>({...meta,missing:true})}});
  const a=store.post({text:'new phone',images:[image]});
  store.like({actor:'actor-a',postId:a.id});
  const parent=store.comment({postId:a.id,text:'comment'});
  const target=store.post({actor:'actor-a',text:'mood',source:'mood',sourceId:sig('source')});
  store.deleteComment({postId:a.id,commentId:parent.id});
  store.forgetSource('actor-a',sig('source'));
  const snap=store.exportData();
  for(const rows of Object.values(snap)) assert.ok(Array.isArray(rows));
  newStore.tx(()=>newStore.restoreData(snap,{inTransaction:true}));
  assert.equal(newStore.feed().unreadNoticeCount,1);
  assert.equal(newStore.get(a.id).images[0].missing,true);
  assert.equal(newStore.get(target.id),null);
  assert.equal(newStore.post({actor:'actor-a',text:'block',source:'mood',sourceId:sig('source')}),null);
  assert.equal(newStore.highWater(),0);
  const corrupt=structuredClone(snap);corrupt.comments[0].reply_to_comment_id=parent.id;
  code('CIRCLE_INVALID_SNAPSHOT',()=>newStore.restoreData(corrupt));
  assert.deepEqual(newStore.exportData(),snap);
});

test('post heads do not hydrate interactions; cognition loads bounded recent rows plus exact old parent',t=>{
  const {store}=sandbox(t);
  const p=store.post({text:'long-lived post',createdAt:1000});
  const old=store.comment({actor:'actor-old',postId:p.id,text:'early comment'});
  const latest=store.comment({postId:p.id,text:'important old reply',replyToCommentId:old.id});
  for(let i=0;i<80;i++){
    const actor='actor-'+i;
    store.comment({actor,postId:p.id,text:'comment '+i});
    store.like({actor,postId:p.id,includePost:false});
  }
  assert.equal(store.feed().posts[0].comments.length,82);
  assert.equal(store.feed().posts[0].likes.length,80);
  const [head]=store.postHeads('me');
  assert.equal(head.id,p.id);assert.equal(head.source,'user');
  assert.equal('comments' in head,false);assert.equal('likes' in head,false);
  assert.deepEqual(store.postHeads('me',{beforeAt:999}),[]);
  const bounded=store.cognitionPost(p.id,{commentIds:[latest.id]});
  assert.equal(bounded.comments.length,48);assert.equal(bounded.likes.length,24);
  assert.ok(bounded.comments.some(c=>c.id===latest.id));
  assert.ok(bounded.comments.some(c=>c.id===old.id));
  assert.equal(store.hasTopLevelComment(p.id,'actor-0'),true);
  assert.equal(store.hasLike(p.id,'actor-0'),true);
  assert.equal(store.hasTopLevelComment(p.id,'me'),false);
  const batch=store.pending('actor-reader');
  assert.ok(batch.events.length<=6);
  assert.ok(batch.posts[0].comments.some(c=>c.id===latest.id));
  assert.ok(batch.posts[0].comments.some(c=>c.id===old.id));
  assert.ok(batch.cursor<store.highWater());
});

test('trusted public signatures expire or are source-retracted without touching profile covers and user signature',t=>{
  let now=100;
  const {store}=sandbox(t,{now:()=>now});
  store.patchProfile('me',{signature:'only mine'});
  store.patchProfile('actor-a',{coverPresetId:'clouds'});
  const signature='🍂'.repeat(81), origin=sig('old-public-signature-event'), dep=sig('actual-origin');
  assert.equal(store.setPublicSignature('actor-a',{signature,expiresAt:200,origin,sourceDeps:[dep]}),true);
  const fetched=store.profile('actor-a');
  assert.equal([...fetched.signature].length,80);
  assert.equal(fetched.coverPresetId,'clouds');
  assert.equal(store.profile('me').signature,'only mine');
  const before=store.db.prepare('SELECT total_changes() AS n').get().n;
  now=200;
  assert.equal(store.profile('actor-a').signature,'');
  assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n,before);
  assert.equal(store.setPublicSignature('actor-a',{signature:'公开一句',expiresAt:300,origin,sourceDeps:[dep]}),true);
  store.forgetSources('actor-other',[dep]);
  assert.equal(store.profile('actor-a').signature,'公开一句');
  store.forgetSources('actor-a',[dep]);
  assert.equal(store.profile('actor-a').signature,'');
  assert.equal(store.setPublicSignature('actor-a',{signature:'不应复活',expiresAt:300,origin,sourceDeps:[dep]}),false);
  const another=sig('different-public-signature');
  store.setPublicSignature('actor-a',{signature:'重新写下的公开签名',expiresAt:300,origin:another});
  assert.equal(store.withdrawPublicSignature('actor-a',origin),false);
  assert.equal(store.profile('actor-a').signature,'重新写下的公开签名');
  assert.equal(store.withdrawPublicSignature('actor-a',another),true);
  assert.equal(store.profile('actor-a').coverPresetId,'clouds');
  assert.equal(store.profile('actor-a').signature,'');
  code('CIRCLE_NOT_OWNER',()=>store.setPublicSignature('me',{signature:'spoof',expiresAt:300,origin}));
  code('CIRCLE_INVALID_SOURCE',()=>store.setPublicSignature('actor-a',{signature:'no',expiresAt:300,origin:'raw-private-id'}));
});
