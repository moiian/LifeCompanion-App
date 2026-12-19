import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCircleHandler} from '../circle/http.mjs';
import {openCircleStore} from '../circle/store.mjs';
import {createCircleMedia} from '../circle/media.mjs';
import {decodePng,encodePng} from '../png.mjs';

const token='synthetic-test-only-circle-token-not-a-secret';
const path='/droy/circle';
const png=encodePng({width:2,height:2,channels:3,pixels:Buffer.alloc(12,193)});
const valid={mime:'image/png',base64:png.toString('base64')};

async function fixture(t) {
  const home=await mkdtemp(join(tmpdir(),'droy-circle-http-'));
  const original=process.env.DROY_WEB_TOKEN;
  process.env.DROY_WEB_TOKEN=token;
  const attachments={compression:{run:fn=>fn()},prepareImage({data}){decodePng(data);return {data};}};
  const media=createCircleMedia({home,attachments});
  let now=1700000000000;
  const members=[{id:'alpha',nickname:'Alpha',avatar:'/droy/companions/alpha/avatar'},
    {id:'beta',nickname:'Beta',avatar:'https://invalid.example/avatar'}];
  const store=openCircleStore({home,media,now:()=>++now,visible:id=>members.some(x=>x.id===id)});
  const runtime={circleStore:store,circleMedia:media,circleMembers:()=>members,locale:()=>'en',
    store:{getUserProfile:async()=>({name:'Local user'})}};
  const server=createServer(createCircleHandler(runtime));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  t.after(async()=>{
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    store.close();
    if(original===undefined)delete process.env.DROY_WEB_TOKEN;else process.env.DROY_WEB_TOKEN=original;
    await rm(home,{recursive:true,force:true});
  });
  function call(method,suffix,{body,raw,auth=true,headers={}}={}) {
    headers={...(auth?{cookie:'droy_session='+token}:{}),...(body!==undefined||raw!==undefined?{'content-type':'application/json'}:{}),...headers};
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,method,path:path+suffix,headers},res=>{
        const chunks=[];
        res.on('data',chunk=>chunks.push(chunk));
        res.on('error',reject);
        res.on('end',()=>{
          const data=Buffer.concat(chunks);
          resolve({status:res.statusCode,headers:res.headers,value:res.headers['content-type']?.includes('json')?JSON.parse(data):data});
        });
      });
      req.on('error',reject);
      if(body!==undefined)req.write(JSON.stringify(body));
      if(raw!==undefined)req.write(raw);
      req.end();
    });
  }
  return {call,store,members,runtime};
}
const expect=(out,status,code)=>{
  assert.equal(out.status,status,JSON.stringify(out.value));
  if(code)assert.deepEqual(out.value,{error:code});
  return out.value;
};
const post=async(call,body)=>expect(await call('POST','/posts',{body}),201).post;

test('all Circle routes require the same local session before parsing or mutation',async t=>{
  const {call,store}=await fixture(t);
  const paths=[['GET','/feed'],['GET','/authors/alpha/posts'],['POST','/posts'],['DELETE','/posts/post'],
    ['POST','/posts/post/like'],['DELETE','/posts/post/like'],['POST','/posts/post/comments'],
    ['DELETE','/posts/post/comments/comment'],['GET','/notices'],['POST','/notices/read'],
    ['GET','/profiles/me'],['PATCH','/profiles/me'],['POST','/uploads'],['GET','/media/'+'a'.repeat(64)],
    ['GET','/settings'],['PATCH','/settings']];
  for(const [method,url] of paths) expect(await call(method,url,{auth:false}),401);
  expect(await call('GET','/feed',{headers:{origin:'https://invalid.example'}}),401);
  expect(await call('GET','/feed',{headers:{cookie:'droy_session='+token+'; droy_session='+token}}),401);
  expect(await call('GET','/feed',{headers:{host:'localhost:80'}}),401);
  assert.equal(store.highWater(),0);
});

test('feed/author keyset paging and hidden members do not disclose author rows or metadata',async t=>{
  const {call,store,members}=await fixture(t);
  const first=await post(call,{text:'first'});
  const peer=store.post({actor:'alpha',text:'visible'});
  store.post({actor:'beta',text:'never expose'});
  members.pop();
  const page=expect(await call('GET','/feed?limit=1'),200);
  assert.deepEqual(page.posts.map(row=>row.id),[peer.id]);
  assert.deepEqual(page.profiles.map(row=>row.id),['me','alpha']);
  assert.equal(page.unreadNoticeCount,0);
  const more=expect(await call('GET','/feed?limit=1&cursor='+page.nextCursor),200);
  assert.deepEqual(more.posts.map(row=>row.id),[first.id]);
  assert.equal(more.nextCursor,null);
  assert.deepEqual(expect(await call('GET','/authors/alpha/posts'),200).posts,[peer]);
  expect(await call('GET','/authors/beta/posts'),404,'CIRCLE_AUTHOR_NOT_FOUND');
  expect(await call('GET','/profiles/beta'),404,'CIRCLE_AUTHOR_NOT_FOUND');
  expect(await call('PATCH','/profiles/beta',{body:{coverPresetId:'x'}}),404,'CIRCLE_AUTHOR_NOT_FOUND');
  for(const limit of ['','0','101','1.5','-1','1e0'])expect(await call('GET','/feed?limit='+limit),400,'CIRCLE_INVALID_LIMIT');
  expect(await call('GET','/feed?cursor=__'),400,'CIRCLE_INVALID_CURSOR');
  expect(await call('GET','/feed?limit=1&limit=2'),400,'CIRCLE_INVALID_QUERY');
  expect(await call('GET','/authors/alpha/posts?actor=me'),400,'CIRCLE_INVALID_QUERY');
});

test('publish, likes, threaded comments, notices and deletion obey ownership',async t=>{
  const {call,store}=await fixture(t);
  const own=await post(call,{text:'你好'});
  const peer=store.post({actor:'alpha',text:'Peer'});
  expect(await call('POST','/posts',{body:{actor:'alpha',text:'spoof'}}),400,'CIRCLE_INVALID_FIELDS');
  expect(await call('POST','/posts',{body:{text:'🌸'.repeat(2001)}}),400,'CIRCLE_INVALID_TEXT');
  expect(await call('DELETE','/posts/'+peer.id),403,'CIRCLE_NOT_OWNER');
  const like='/posts/'+peer.id+'/like';
  expect(await call('POST',like,{body:{actor:'beta'}}),400,'CIRCLE_INVALID_FIELDS');
  assert.equal(expect(await call('POST',like),200).post.likedByMe,true);
  assert.equal(expect(await call('DELETE',like),200).post.likedByMe,false);
  const comment='/posts/'+own.id+'/comments';
  expect(await call('POST',comment,{body:{text:'🌸'.repeat(501)}}),400,'CIRCLE_INVALID_TEXT');
  expect(await call('POST',comment,{body:{actor:'alpha',text:'spoof'}}),400,'CIRCLE_INVALID_FIELDS');
  const seed=store.comment({actor:'alpha',postId:own.id,text:'Peer starts the thread'});
  const first=expect(await call('POST',comment,{body:{text:'My comment',replyToCommentId:seed.id}}),201).comment;
  const reply=store.comment({actor:'alpha',postId:own.id,text:'Peer reply',replyToCommentId:first.id});
  assert.equal(reply.parentAuthorId,'me');
  expect(await call('POST','/posts/'+peer.id+'/comments',{body:{text:'wrong post',replyToCommentId:first.id}}),404,'CIRCLE_COMMENT_NOT_FOUND');
  expect(await call('DELETE',comment+'/'+reply.id),403,'CIRCLE_NOT_OWNER');
  const notices=expect(await call('GET','/notices?limit=1'),200);
  assert.ok(notices.unreadNoticeCount>0);
  assert.equal(notices.notices[0].authorId,'alpha');
  assert.equal(notices.notices[0].commentId,reply.id);
  assert.deepEqual(expect(await call('POST','/notices/read'),200),{unreadNoticeCount:0});
  assert.notEqual(expect(await call('GET','/notices'),200).notices[0].readAt,null);
  assert.deepEqual(expect(await call('DELETE',comment+'/'+first.id),200),{deleted:true});
  assert.equal(store.get(own.id).comments.find(row=>row.id===reply.id).parentDeleted,true);
  assert.deepEqual(expect(await call('DELETE','/posts/'+own.id),200),{deleted:true});
  assert.deepEqual(expect(await call('GET','/notices'),200).notices,[]);
});

test('bodyless mutations accept a legacy form header; actual entities still require bounded JSON',async t=>{
  const {call,store}=await fixture(t);
  const own=await post(call,{text:'fixture'});
  store.comment({actor:'alpha',postId:own.id,text:'notice fixture'});
  const postPath='/posts/'+own.id,like=postPath+'/like',headers={'content-type':'application/x-www-form-urlencoded'};
  assert.equal(expect(await call('POST',like,{headers}),200).post.likedByMe,true);
  assert.deepEqual(expect(await call('POST','/notices/read',{headers}),200),{unreadNoticeCount:0});
  assert.equal(expect(await call('DELETE',like,{headers}),200).post.likedByMe,false);
  for(const url of [like,'/notices/read']) {
    expect(await call('POST',url,{headers,raw:'{}'}),415,'CIRCLE_JSON_REQUIRED');
    expect(await call('POST',url,{headers:{'content-type':''},raw:'{}'}),415,'CIRCLE_JSON_REQUIRED');
  }
  for(const length of [{}, {'content-length':'32769'}])
    expect(await call('POST',like,{headers:{...headers,...length},raw:'x'.repeat(32769)}),413,'CIRCLE_REQUEST_TOO_LARGE');
  assert.equal(store.get(own.id).likedByMe,false);
  assert.deepEqual(expect(await call('DELETE',postPath,{headers}),200),{deleted:true});
});

test('profile policy, authenticated photos, stored references and backup setting shape',async t=>{
  const {call}=await fixture(t);
  expect(await call('GET','/profiles/me'),200);
  expect(await call('PATCH','/profiles/alpha',{body:{signature:'spoof'}}),403,'CIRCLE_NOT_OWNER');
  expect(await call('PATCH','/profiles/me',{body:{signature:'🌸'.repeat(81)}}),400,'CIRCLE_INVALID_TEXT');
  assert.equal(expect(await call('PATCH','/profiles/me',{body:{signature:'这是我'}}),200).signature,'这是我');
  assert.equal(expect(await call('PATCH','/profiles/alpha',{body:{coverPresetId:'cover01'}}),200).coverPresetId,'cover01');
  assert.equal(expect(await call('GET','/profiles/beta'),200).avatar,null);
  expect(await call('POST','/uploads',{body:{...valid,filename:'../../secret'}}),400,'CIRCLE_INVALID_FIELDS');
  expect(await call('POST','/uploads',{body:{...valid,mime:'image/jpeg'}}),415,'CIRCLE_IMAGE_TYPE');
  const image=expect(await call('POST','/uploads',{body:valid}),201).media;
  const url='/media/'+image.id;
  const bytes=await call('GET',url);
  assert.equal(bytes.headers['content-type'],'image/png');
  assert.equal(bytes.headers['x-content-type-options'],'nosniff');
  assert.deepEqual(expect(bytes,200),png);
  expect(await call('GET',url,{auth:false}),401);
  assert.deepEqual(expect(await call('GET','/media/'+'f'.repeat(64)),404),{error:'CIRCLE_MEDIA_MISSING',missing:true});
  expect(await call('GET','/media/xyz'),400,'CIRCLE_INVALID_MEDIA_ID');
  expect(await call('PATCH','/profiles/me',{body:{coverMediaId:image.id,coverPresetId:'x'}}),400,'CIRCLE_INVALID_PROFILE');
  assert.deepEqual(expect(await call('PATCH','/profiles/alpha',{body:{coverMediaId:image.id}}),200).coverMedia,image);
  const created=await post(call,{imageIds:[image.id]});
  assert.deepEqual(created.images,[image]);
  expect(await call('POST','/posts',{body:{text:'photo',imageIds:[image]}}),422,'CIRCLE_IMAGE_REFS');
  expect(await call('POST','/posts',{body:{text:'photo',imageIds:['f'.repeat(64)]}}),422,'CIRCLE_IMAGE_MISSING');
  assert.deepEqual(expect(await call('GET','/settings'),200),{backupModel:null});
  expect(await call('PATCH','/settings',{body:{backupModel:{provider:'p',model:'m',token:'no'}}}),400,'CIRCLE_INVALID_FIELDS');
  expect(await call('PATCH','/settings',{body:{backupModel:{provider:'p',model:'https://invalid.example'}}}),400,'CIRCLE_INVALID_MODEL');
  const setting={backupModel:{provider:'online',model:'path/name'}};
  assert.deepEqual(expect(await call('PATCH','/settings',{body:setting}),200),setting);
  assert.deepEqual(expect(await call('GET','/settings'),200),setting);
  assert.deepEqual(expect(await call('PATCH','/settings',{body:{backupModel:null}}),200),{backupModel:null});
});

test('route shape, valid methods, parsing failures, chunked limits and shutdown errors',async t=>{
  const {call,runtime}=await fixture(t);
  const wrong=await call('GET','/uploads');
  expect(wrong,405,'CIRCLE_METHOD_NOT_ALLOWED');
  assert.equal(wrong.headers.allow,'POST');
  expect(await call('GET','/posts/x/wat'),404,'CIRCLE_ROUTE_NOT_FOUND');
  expect(await call('GET','/not-a-endpoint'),404,'CIRCLE_ROUTE_NOT_FOUND');
  for(const segment of ['%2e%2e','%2fetc','%5cetc','%00','%',''])expect(await call('GET','/media/'+segment),400,'CIRCLE_INVALID_PATH');
  expect(await call('GET','/settings?limit=1'),400,'CIRCLE_INVALID_QUERY');
  expect(await call('POST','/posts',{raw:'{'}),400,'CIRCLE_INVALID_JSON');
  expect(await call('POST','/posts',{raw:Buffer.from([0xff])}),400,'CIRCLE_INVALID_JSON');
  expect(await call('POST','/posts',{body:{text:'hi'},headers:{'content-type':'text/plain'}}),415,'CIRCLE_JSON_REQUIRED');
  expect(await call('POST','/posts',{raw:'x'.repeat(32769)}),413,'CIRCLE_REQUEST_TOO_LARGE');
  runtime.closed=true;
  expect(await call('GET','/feed'),503,'CIRCLE_UNAVAILABLE');
});
