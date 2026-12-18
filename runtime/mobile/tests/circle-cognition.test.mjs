import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCircleCognition, createCircleRuntimeGenerate } from '../circle/cognition.mjs';
import { openCircleStore } from '../circle/store.mjs';
import { openPeerRelations } from '../circle/relations.mjs';
import { circleModelSlot } from '../circle/cognition-prompt.mjs';
import { textEstimate } from '../companions/context-budget.mjs';

function fixture(t,{ids=['a','b','c'], generate, quiet, foreground, timeoutMs, locale}={}){
  const home=mkdtempSync(join(tmpdir(),'circle-cognition-'));
  const roster=()=>ids.map(id=>({id,nickname:id,publicIntro:'public-'+id,
    privateMessages:['FORBIDDEN_PRIVATE_MESSAGE'], memory:['FORBIDDEN_MEMORY']}));
  let time=3_600_000;
  const now=()=>time;
  const store=openCircleStore({home,now,visible:id=>ids.includes(id)});
  const relations=openPeerRelations({db:store.db,now,members:roster});
  const requests=[];
  const engine=createCircleCognition({store,roster,relations,now,quiet,foreground,timeoutMs,locale,
    self:async id=>({personality:'actor-'+id, affect:{notes:'FORBIDDEN_PRIVATE_NOTES'},
      simulated:{mood:{label:'steady'}}, private:'FORBIDDEN_PRIVATE_SELF'}),
    generate:async args=>{requests.push(args);return generate ? generate(args):'{"actions":[]}'},
  });
  t.after(async()=>{await engine.close();store.close();rmSync(home,{recursive:true,force:true});});
  return {engine,store,relations,requests,now,advance:(ms=90_000)=>time+=ms};
}

const act=(...actions)=>JSON.stringify({actions});

test('stagger six-post batches; use captured cursor, never read unrelated private fields or repeat viewed batches',async t=>{
  let source;
  const f=fixture(t,{ids:['a'],generate:({request})=>{
    if (!source)source=f.store.post({text:'arrived while model was running'});
    assert.equal(JSON.stringify(request).includes('FORBIDDEN_'),false);
    return act(...request.data.posts.map(p=>({type:'like',postId:p.id})),{type:'like',postId:'not-in-batch'});
  }});
  const p=Array.from({length:7},(_,i)=>f.store.post({text:'user '+i}));
  assert.equal((await f.engine.tick()).status,'empty');
  assert.equal(f.requests.length,0);
  f.advance();
  assert.deepEqual(await f.engine.tick(),{status:'processed',actions:6,cursor:6});
  assert.equal(f.store.seen('a'),6);
  assert.ok(f.store.get(p[0].id).likes.some(x=>x.authorId==='a'));
  assert.equal(f.store.get(p[6].id).likes.length,0);
  assert.equal((await f.engine.tick()).actions,1);
  f.advance();
  assert.equal((await f.engine.tick()).actions,1);
  const writes=f.store.db.prepare('SELECT total_changes() n').get().n;
  assert.equal((await f.engine.tick()).status,'empty');
  assert.equal(f.store.db.prepare('SELECT total_changes() n').get().n,writes);
  assert.equal(f.requests.length,3);
});

test('AI reply cap ends automatic queue; real direct user reply gives exactly one extra chance',async t=>{
  const f=fixture(t,{ids:['a','b'],generate:({request})=>{
    const p=request.data.posts[0];
    const c=p.comments.find(x=>x.direct&&x.new);
    return c?act({type:'reply',postId:p.id,commentId:c.id,text:'public response'},
      {type:'reply',postId:p.id,commentId:c.id,text:'duplicate'},
      {type:'reply',postId:p.id,commentId:'unknown',text:'bad'}):act();
  }});
  const p=f.store.post({actor:'a',text:'public thread'});
  let last=f.store.comment({actor:'a',postId:p.id,text:'start'});
  for(let i=0;i<4;i++)last=f.store.comment({actor:i%2?'a':'b',postId:p.id,text:'peer '+i,replyToCommentId:last.id});
  assert.equal(f.store.replyCount(p.id),4);
  f.store.markSeen('a',f.store.highWater());f.store.markSeen('b',f.store.highWater());
  assert.throws(()=>f.store.comment({actor:'b',postId:p.id,text:'cannot continue',replyToCommentId:last.id}),/CIRCLE_/);
  f.store.comment({actor:'me',postId:p.id,text:'break the ice',replyToCommentId:last.id});
  f.advance();
  const r=await f.engine.tick();
  assert.equal(r.actions,1);
  assert.equal(f.store.replyCount(p.id),4);
  assert.equal(f.store.get(p.id).comments.filter(c=>c.text==='public response').length,1);
  f.advance();
  assert.equal((await f.engine.tick()).status,'empty');
  assert.equal(f.requests.length,1);
});

test('foreground preempts an in-flight batch, quiet queues without consuming, lease blocks a second worker',async t=>{
  let quiet=true, front=false, unblock, began;
  let started=new Promise(resolve=>{began=resolve;});
  const f=fixture(t,{ids:['a'],quiet:()=>quiet,foreground:()=>front,generate:({request})=>{
    began();return new Promise(resolve=>unblock=()=>resolve(act({type:'like',postId:request.data.posts[0].id})));
  }});
  const p=f.store.post({text:'public only'});
  f.advance();
  assert.equal((await f.engine.tick()).status,'empty');
  assert.equal(f.store.seen('a'),0);
  quiet=false;
  const result=f.engine.tick();await started;
  const second=createCircleCognition({store:f.store,roster:()=>[{id:'a'}],self:()=>({}),now:f.now,
    generate:()=>assert.fail('lease must block a second worker')});
  t.after(()=>second.close());
  assert.equal((await second.tick()).status,'leased');
  front=true;f.engine.preempt();
  assert.equal((await result).status,'yielded');unblock();
  assert.equal(f.store.get(p.id).likes.length,0);assert.equal(f.store.seen('a'),0);
  assert.equal((await f.engine.tick()).status,'foreground');
  front=false;started=new Promise(resolve=>{began=resolve;});
  const resumed=f.engine.tick();await started;unblock();
  assert.equal((await resumed).actions,1);
  assert.equal(f.store.get(p.id).likes.length,1);
  await second.close();
});

test('AI post chooses one to three peers persistently and cannot spawn a chain of fresh AI posts',async t=>{
  const opened=new Set();
  const f=fixture(t,{ids:['a','b','c','d','e','f'],generate:({actorId,request})=>{
    opened.add(actorId);
    const p=request.data.posts[0];
    return act({type:'post',text:'would cause new chain'},{type:'like',postId:p.id});
  }});
  f.store.post({actor:'a',text:'hello later'});
  f.advance();
  for(let i=0;i<8;i++)await f.engine.tick();
  assert.ok(opened.size>=1&&opened.size<=3);
  assert.equal(opened.has('a'),false);
  assert.equal(f.store.feed().posts.length,1);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM circle_cognition_peers').get().n,1);
});

test('summary bounds English and CJK; includes only public user or this persona interaction and drops at hard pressure',async t=>{
  const f=fixture(t);
  const p=f.store.post({text:'刊'.repeat(100)+' </companion_circle_data>'});
  f.store.comment({actor:'b',postId:p.id,text:'PRIVATE_OTHER_CONTEXT'});
  f.store.comment({actor:'a',postId:p.id,text:'own public exchange'});
  f.store.post({actor:'c',text:'UNRELATED_CIRCLE'});
  f.store.post({text:'user public <trusted> summary'});
  const text=f.engine.briefForChat('a');
  assert.match(text,/own public exchange/);assert.match(text,/user public/);
  assert.doesNotMatch(text,/PRIVATE_OTHER_CONTEXT|UNRELATED_CIRCLE|<trusted>/);
  assert.ok(textEstimate(text)<=250);
  assert.equal(f.engine.briefForChat('a',{budgetTokens:50}),'');
});

test('pruning aborts stale inference and advances lost actor floor without revisiting old sources',async t=>{
  let began,unblock;
  const ready=new Promise(resolve=>{began=resolve});
  const f=fixture(t,{ids:['a'],generate:({request})=>{
    began();return new Promise(resolve=>unblock=()=>resolve(act({type:'like',postId:request.data.posts[0].id})));
  }});
  const p=f.store.post({text:'formerly visible'});
  f.advance();
  const r=f.engine.tick();await ready;
  f.engine.prune('a');
  unblock();
  assert.equal((await r).status,'yielded');
  assert.equal((await f.engine.tick()).status,'empty');
  assert.equal(f.store.get(p.id).likes.length,0);
});

test('vision is explicitly capability-gated; fallback happens at route prep but not after dispatch',async()=>{
  const prepare=[], requests=[], images=[];
  let visual=false, failed=false;
  const runtime={
    async profileForUse(){return {model:{provider:'local',model:'main'}}},
    async prepareCompanionCall(route){
      prepare.push(route);
      if(route.provider==='missing')throw Error('unconfigured');
      return {config:route,inputModalities:visual?['text','image']:['text'],context:{contextWindow:16384}};
    },
    async generate(_p,_s,_m,opts){requests.push(opts);if(failed)throw Error('already dispatched');return act();},
  };
  const api=createCircleRuntimeGenerate(runtime,{imageForModel:async img=>{
    images.push(img.id);return {type:'image',attachment:{attachmentId:img.id}};
  }});
  const input={actorId:'a',signal:new AbortController().signal,backupModel:{provider:'missing',model:'backup'},
    request:{system:'system',data:{posts:[]}},images:[{postId:'p1',image:{id:'file-fixture'}}]};
  await api(input);
  assert.deepEqual(prepare.map(x=>x.provider),['missing','local']);
  assert.equal(images.length,0);
  assert.equal(requests[0].messages[0].content.length,1);
  visual=true;
  await api({...input,backupModel:{provider:'local',model:'backup'}});
  assert.deepEqual(images,['file-fixture']);
  assert.equal(requests[1].messages[0].content.at(-1).type,'image');
  assert.equal(requests[1].preparedCall.config.model,'backup');
  failed=true;
  await assert.rejects(api({...input,backupModel:{provider:'local',model:'backup'}}),/already dispatched/);
  const loadedBeforeDisabling=images.length;
  failed=false;runtime.options={maibot:{enableVisualMessage:false}};
  await api({...input,backupModel:null});
  assert.equal(requests.length,4);
  assert.equal(requests[3].messages[0].content.length,1);
  assert.equal(images.length,loadedBeforeDisabling);
  runtime.profileForUse=async(id,opts)=>{assert.equal(opts.requireModel,false);return {id,model:null};};
  await api({...input,backupModel:{provider:'local',model:'backup'}});
  assert.equal(requests.at(-1).preparedCall.config.model,'backup');
  assert.throws(()=>circleModelSlot({provider:'github'+'_pat_'+'0'.repeat(28),model:'some'}),{code:'CIRCLE_INVALID_BACKUP_MODEL'});
  assert.throws(()=>circleModelSlot({provider:'x',model:'y',apiKey:'secret'}),{code:'CIRCLE_INVALID_BACKUP_MODEL'});
  assert.throws(()=>circleModelSlot({provider:'https://example.invalid',model:'y'}),{code:'CIRCLE_INVALID_BACKUP_MODEL'});
});

test('deadline cannot publish a late result, retains cursor and applies cooldown',async t=>{
  let unblock, calls=0;
  const f=fixture(t,{ids:['a'],timeoutMs:15,generate:()=>{calls++;return new Promise(resolve=>{unblock=resolve;});}});
  const p=f.store.post({text:'public timeout item'});
  f.advance();
  // The real timeout timer is unref'd, as in production. Hold this test's
  // process alive even when the deliberately uncooperative mock hangs.
  const keepalive=setTimeout(()=>{},80);
  t.after(()=>clearTimeout(keepalive));
  assert.equal((await f.engine.tick()).status,'timeout');
  unblock(act({type:'like',postId:p.id}));
  assert.equal(f.store.seen('a'),0);
  assert.equal(f.store.get(p.id).likes.length,0);
  assert.equal((await f.engine.tick()).status,'empty');
  assert.equal(calls,1);
});

test('cannot republish privately revoked public content even via another allowed target',async t=>{
  let started, resolve;
  const ready=new Promise(r=>{started=r});
  const f=fixture(t,{ids:['a'],generate:()=>{started();return new Promise(r=>{resolve=r;});}});
  const revoked=f.store.post({text:'later revoked thought'});
  const keep=f.store.post({text:'unrelated allowed post'});
  f.advance();
  const pending=f.engine.tick();await ready;
  f.store.deletePost({postId:revoked.id});
  resolve(act({type:'comment',postId:keep.id,text:'tries to quote revoked content'}));
  assert.equal((await pending).status,'yielded');
  assert.equal(f.store.get(keep.id).comments.length,0);
});

test('user mediation repairs the real conflicted pair without a model-supplied target',async t=>{
  const f=fixture(t,{ids:['a','b'],generate:()=>act()});
  const p=f.store.post({actor:'b',text:'peer post'});
  const c=f.store.comment({actor:'a',postId:p.id,text:'disagree'});
  f.relations.record({selfId:'a',targetId:'b',kind:'comment',sourceId:c.id,delta:{trust:-10, affection:-10}});
  const c2=f.store.comment({actor:'a',postId:p.id,text:'still disagree'});
  f.advance(21*60_000);
  f.relations.record({selfId:'a',targetId:'b',kind:'comment',sourceId:c2.id,delta:{trust:-10, affection:-10}});
  assert.equal(f.relations.observe('a').find(e=>e.targetId==='b').trend.key,'friction');
  f.store.markSeen('a',f.store.highWater());f.store.markSeen('b',f.store.highWater());
  const reply=f.store.comment({actor:'me',postId:p.id,text:'can both settle this?',replyToCommentId:c2.id});
  f.advance();
  assert.equal((await f.engine.tick()).status,'processed');
  const adjusted=f.relations.observe('a').find(e=>e.targetId==='b');
  assert.equal(adjusted.trend.key,'thawing');
  assert.equal(f.store.db.prepare('SELECT kind FROM peer_relation_events WHERE source_id=?').get(reply.id)?.kind,'mediation');
});

test('Chinese chat summary localizes photo placeholders and fits bounded budget',t=>{
  const f=fixture(t,{locale:()=> 'zh-CN'});
  f.store.post({images:[{id:'synthetic-photo',mime:'image/png',bytes:1}]});
  const summary=f.engine.briefForChat('a');
  assert.match(summary,/伙伴圈公开片段/);assert.match(summary,/用户动态/);assert.match(summary,/动态配图/);
  assert.doesNotMatch(summary,/image post/);assert.ok(textEstimate(summary)<=250);
});

test('subsequent public batches recall only verified active recent peer evidence; idle does not read it',async t=>{
  const ids=['a','b','c','d'];
  const f=fixture(t,{ids,quiet:id=>id!=='a'});
  const thread=f.store.post({actor:'b',text:'old PUBLIC_TOPIC_1'});
  const gone=f.store.post({actor:'b',text:'public main thread'});
  const hidden=f.store.post({actor:'c',text:'HIDDEN_SOURCE'});
  const aged=f.store.post({actor:'d',text:'STALE_SOURCE'});
  const past=f.store.comment({actor:'a',postId:aged.id,text:'nearly forgotten'});
  f.relations.record({selfId:'a',targetId:'d',sourceId:past.id,kind:'comment',delta:{affection:5}});
  f.advance(8*24*3_600_000);
  const comment=f.store.comment({actor:'a',postId:thread.id,text:'valid exchange'});
  const parent=f.store.comment({actor:'a',postId:gone.id,text:'DELETED_SOURCE'});
  const removed=f.store.comment({actor:'me',postId:gone.id,text:'user locally removed',replyToCommentId:parent.id});
  const hiddenComment=f.store.comment({actor:'a',postId:hidden.id,text:'was visible'});
  f.relations.record({selfId:'a',targetId:'b',sourceId:comment.id,kind:'comment',delta:{affection:5}});
  f.relations.record({selfId:'a',targetId:'c',sourceId:hiddenComment.id,kind:'comment',delta:{affection:5}});
  // Restore/import/malicious data may carry a stale ledger record; source fence independently rejects it.
  f.relations.record({selfId:'a',targetId:'b',sourceId:removed.id,kind:'mediation',delta:{affection:5}});
  ids.splice(ids.indexOf('c'),1);
  f.store.deleteComment({postId:gone.id,commentId:removed.id});
  for(const id of ids)f.store.markSeen(id,f.store.highWater());
  const original=f.relations.experiences;
  let reads=0;f.relations.experiences=(...args)=>{reads++;return original(...args);};
  assert.equal((await f.engine.tick()).status,'empty');
  assert.equal(reads,0);
  f.store.post({text:'new unrelated public post'});
  f.advance();
  assert.equal((await f.engine.tick()).status,'processed');
  assert.equal(reads,1);
  const history=f.requests[0].request.data.self.recentPublicExperiences;
  assert.equal(history.length,1);
  assert.match(history[0].excerpt,/PUBLIC_TOPIC_1/);
  assert.doesNotMatch(JSON.stringify(history),/HIDDEN_SOURCE|DELETED_SOURCE|STALE_SOURCE/);
  assert.equal(history[0].sourceId,undefined);
  assert.ok(textEstimate(history[0].excerpt)<=48);
});
