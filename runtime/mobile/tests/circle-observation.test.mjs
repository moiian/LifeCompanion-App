import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { CompanionStore } from '../companions/store.mjs';

const installed = createRequire(new URL('../../dsh/package.json', import.meta.url));
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@droyagent/memory/schema') return { url: new URL('../../memory/schema.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/memos') return { url: new URL('../../memory/memos/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/store') return { url: new URL('../../memory/store.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('@deepseek-ai/')) return { url: pathToFileURL(installed.resolve(specifier)).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const { CompanionRuntime } = await import('../companions/runtime.mjs');
const { createCompanionHandler } = await import('../companions/host.mjs');
const { installCircle } = await import('../circle/service.mjs');
const { createCircleHandler } = await import('../circle/http.mjs');
const { importCircleDynamics, circleDynamicDependency } = await import('../circle/dynamics.mjs');

function makeIntegratedFixture(dir, { replyText = 'First bubble\n<<<BUBBLE>>>\nSecond bubble', generateFn = null, initialClockMs = Date.parse('2026-12-16T10:00:00Z') } = {}) {
  let clockMs = initialClockMs;
  const handlers = new Map();
  const agents = new Map();
  const emitted = [];
  let llmCalls = 0;

  const ctx = {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
      return () => {};
    },
    emit: (name, ...args) => {
      emitted.push({ name, args });
      for (const fn of handlers.get(name) ?? []) fn(...args);
    },
    get: () => null,
    provide: () => () => {},
    workingDirectory: { defaultDirectory: join(dir, 'default-ws') },
    workspaceRegistry: {
      list: () => [{ id: 'default-ws', path: join(dir, 'default-ws') }],
      get: id => ({ id, setTitle: async () => {}, attachSession: async () => {} }),
      create: async (path, title) => ({ id: 'ws-' + Math.random().toString(36).slice(2, 8), path, title, setTitle: async () => {}, attachSession: async () => {} }),
      initializeDefault: async () => ({ id: 'default-ws', setTitle: async () => {} }),
    },
    sessionController: {
      create: async () => ({}), prompt: async () => ({}), fork: async () => ({}),
      selectModel: async () => ({}), rename: async () => ({}), cancel: async () => ({}), updateQueue: async () => ({}),
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'synthetic-model' }) },
    llm: {
      resolveModelInfo: async () => ({ context: { contextWindow: 32768 }, defaultMaxTokens: 2048 }),
      prepareCall: async model => ({
        config: { provider: model.provider, model: model.model, maxTokens: 1024 },
        context: { contextWindow: 32768 },
        stream: async function* (req) {
          llmCalls++;
          const out = generateFn ? await generateFn(req, llmCalls) : replyText;
          yield { type: 'text-delta', text: out };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      }),
    },
    agents: {
      get: id => agents.get(id),
      create: async ({ sessionId, setup }) => {
        const registeredTools = new Map();
        const agent = {
          id: sessionId,
          status: 'idle',
          followups: [],
          registeredTools,
          inbox: { nextTurn: [], nextStep: [], hasPending: false, clear: () => {} },
          whenIdle: async () => {},
          cancel: () => {},
          followup: msg => agent.followups.push(msg),
          steer: msg => agent.followups.push(msg),
          session: { id: sessionId, snapshotEvents: () => [] },
          ctx: {
            on: () => () => {},
            get: () => null,
            effect: () => {},
            systemPrompt: { context: () => {} },
            tools: {
              schemas: () => [],
              restrict: () => {},
              guard: () => {},
              get: name => registeredTools.get(name),
              register: tool => registeredTools.set(tool.name, tool),
            },
          },
        };
        agents.set(sessionId, agent);
        await setup?.(null, agent);
        return { agent, dispose: async () => { agents.delete(sessionId); } };
      },
      resume: async ({ resumeSessionId, setup }) => ctx.agents.create({ sessionId: resumeSessionId, setup }),
    },
    tools: {
      list: () => [],
      get: () => null,
      register: () => () => {},
      execute: async () => ({ content: [] }),
    },
    systemPrompt: { contribute: () => () => {} },
    settings: { get: () => ({}), mutate: async () => ({}) },
    i18n: { locale: () => 'zh' },
    config: { locale: 'zh' },
  };

  return {
    ctx,
    emitted,
    get llmCalls() { return llmCalls; },
    setClock: ms => { clockMs = ms; },
    now: () => clockMs,
    getClock: async () => ({ now: clockMs, currentTime: new Date(clockMs).toISOString(), timeZone: 'Asia/Shanghai' }),
    agents,
  };
}

const DAY=86_400_000;
const EPOCH=Date.parse('2026-12-16T04:00:00Z');
let tokenSeq=0;
async function h(t,{circles=true,clock=EPOCH,generateFn}={}){
  const dir=await mkdtemp(join(tmpdir(),'circle-observation-'));
  await mkdir(join(dir,'default-ws'));
  const fx=makeIntegratedFixture(dir,{initialClockMs:clock,generateFn});
  const store=await CompanionStore.open({directory:dir});
  const runtime=new CompanionRuntime({ctx:fx.ctx,store,directory:dir,options:{getClock:fx.getClock,circleNow:()=>fx.now(),...(circles?{circleHome:dir}:{})}});
  await runtime.initialize();
  const [a]=await store.profiles();
  await store.createProfile({requestId:'circle-b-fixture',templateId:'kaka',name:'Second synthetic persona'});
  const b=(await store.profiles()).find(profile=>profile.id!==a.id);
  await store.updateProfile(a.id,{model:{provider:'fixture',model:'synthetic-model'}});
  t.after(async()=>{await runtime.close();await store.close();await rm(dir,{recursive:true,force:true});});
  return {dir,fx,store,runtime,a:a.id,b:b.id};
}
const dynamic = (body,id) => ({type:'dynamic',action:'publish',visibility:'persona-home',body,sourceIds:[id]});
const source=(f,id,text='sensitive sentinel phrase')=>f.store.appendMessage(f.a,{
  id,role:'user',type:'text',text,status:'received',createdAt:new Date(EPOCH).toISOString(),
});
function post(f,body,id,root='archive-'+id,at=EPOCH){
  return f.runtime.applyTurnPublicExpressions(f.a,{root,at,allowedSourceIds:[id],requiredSourceIds:[id],proposals:dynamic(body,id)});
}

test('the production startup import preserves the durable authorized v9 public dynamic beyond 30 days and never operates through GET',async t=>{
  const f=await h(t,{circles:false,clock:EPOCH-40*DAY});
  await source(f,'private-old');
  const prior=await post(f,'An authorized legacy moment','private-old','real-legacy',EPOCH-40*DAY);
  assert.equal(prior?.appliedCount,1);
  f.fx.setClock(EPOCH);
  const priorView=await f.runtime.getAffectObservation(f.a,{now:EPOCH});
  assert.equal(priorView.dynamic,null,'old page TTL no longer shows it');
  await installCircle(f.runtime,f.dir);
  const circle=f.runtime.circleStore;
  const first=circle.feed({authorId:f.a}).posts;
  assert.equal(first.length,1);
  assert.equal(first[0].text,'An authorized legacy moment');
  assert.ok(!JSON.stringify(first).includes('private-old'));
  const durable=circle.db.prepare('SELECT source_id FROM posts WHERE id=?').get(first[0].id).source_id;
  assert.match(durable,/^[a-f0-9]{64}$/);
  assert.ok(circle.db.prepare('SELECT 1 FROM circle_post_sources WHERE post_id=? AND source_id=?').get(first[0].id,circleDynamicDependency(f.a,'private-old')));
  await importCircleDynamics(f.runtime,f.a);
  assert.equal(circle.feed({authorId:f.a}).posts.length,1);
  const before=circle.db.prepare('SELECT total_changes() n').get().n;
  const seen=await f.runtime.getAffectObservation(f.a,{now:EPOCH});
  assert.equal(seen.dynamic?.body,first[0].text);
  assert.equal(seen.dynamic.circlePostId,first[0].id);
  assert.equal(seen.dynamic.expiresAt,null);
  assert.equal(circle.db.prepare('SELECT total_changes() n').get().n,before);
  assert.equal(f.fx.llmCalls,0);
  await f.runtime.invalidate(f.a,['private-old'],{reset:false});
  await importCircleDynamics(f.runtime,f.a);
  assert.equal(circle.feed({authorId:f.a}).posts.length,0);
  assert.equal((await f.runtime.getAffectObservation(f.a,{now:EPOCH})).dynamic,null);
  assert.equal(circle.db.prepare('SELECT text FROM posts WHERE id=?').get(first[0].id).text,'');
});

test('current cold-start public generation cannot read private excerpts and writes the exact Circle post projected by the authenticated stage',async t=>{
  let generation;
  const f=await h(t,{generateFn:req=>{generation=req;return 'A narrow public mood summary.';}});
  await source(f,'private-v10','PRIVATE_BODY_DO_NOT_LEAK');
  await f.runtime.writeDynamic(f.a,'startup');
  assert.equal(f.fx.llmCalls,1);
  const projection=JSON.stringify(generation);
  assert.ok(!projection.includes('PRIVATE_BODY_DO_NOT_LEAK'));
  assert.ok(!projection.includes('private-v10'));
  const circle=f.runtime.circleStore;
  const [startup]=circle.feed({authorId:f.a}).posts;
  assert.equal(startup.source,'startup');
  assert.equal(startup.text,'A narrow public mood summary.');
  const target=circle.post({actor:f.b,source:'circle_ai',text:'Peer moment',createdAt:EPOCH});
  f.runtime.circleRelations.record({selfId:f.a,targetId:f.b,sourceId:target.id,kind:'reply',
    delta:{affection:8},emotion:{warmth:.22},at:EPOCH});
  const key='circle-host-token-fixture-'+(++tokenSeq)+'-synthetic-only';
  const oldToken=process.env.DROY_WEB_TOKEN; process.env.DROY_WEB_TOKEN=key;
  const server=http.createServer(createCompanionHandler({ctx:f.fx.ctx,runtime:f.runtime,store:f.store}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve)); if(oldToken===undefined)delete process.env.DROY_WEB_TOKEN;else process.env.DROY_WEB_TOKEN=oldToken;});
  const endpoint='http://127.0.0.1:'+server.address().port+'/droy/companions/'+f.a+'/affect';
  assert.equal((await fetch(endpoint)).status,401);
  const response=await fetch(endpoint,{headers:{cookie:'droy_session='+key}});
  assert.equal(response.status,200);
  const observed=await response.json();
  assert.equal(observed.dynamic.circlePostId,startup.id);
  assert.equal(observed.simulated.peerRelations.find(x=>x.targetId===f.b)?.affection,48);
  assert.ok(observed.simulated.activeEmotions.some(x=>x.key==='warmth'));
  assert.ok(!f.runtime.affectStore.readState(f.a,{now:EPOCH}).state.emotions.warmth);
  const fallbackOldId=f.runtime.affectStore.readPersonaLife(f.a).publicState.dynamics[0].id;
  await f.runtime.applyTurnPublicExpressions(f.a,{root:'withdraw-public-test',at:EPOCH,proposals:{
    type:'dynamic',action:'withdraw',visibility:'persona-home',targetId:fallbackOldId,
  }});
  assert.equal(circle.feed({authorId:f.a}).posts.length,0);
  await importCircleDynamics(f.runtime,f.a);
  assert.equal(circle.feed({authorId:f.a}).posts.length,0);
});

test('an accepted Circle-AI public moment appears in the stage; hidden target is absent in both projections',async t=>{
  const f=await h(t);
  const circle=f.runtime.circleStore;
  const {id}=circle.post({actor:f.a,source:'circle_ai',text:'Public Circle post, no private source',createdAt:EPOCH});
  const before=circle.db.prepare('SELECT total_changes() n').get().n;
  for(let n=0;n<12;n++){
    const resp=await f.runtime.getAffectObservation(f.a,{now:EPOCH});
    assert.equal(resp.dynamic.circlePostId,id);
    assert.ok(resp.timeline.items.some(item=>item.kind==='dynamic'&&item.body==='Public Circle post, no private source'));
    assert.ok(resp.simulated.peerRelations.some(x=>x.targetId===f.b));
  }
  assert.equal(circle.db.prepare('SELECT total_changes() n').get().n,before);
  assert.equal(f.fx.llmCalls,0);
  await f.store.updateConversation(f.b,{action:'hide'});
  assert.ok(!(await f.runtime.getAffectObservation(f.a,{now:EPOCH})).simulated.peerRelations.some(x=>x.targetId===f.b));
});

test('authorized persona-public signature syncs through production publish, expiry, withdrawal and forget but never overwrites owner fields',async t=>{
  const f=await h(t);
  const circle=f.runtime.circleStore;
  circle.patchProfile('me',{signature:'My own signature'});
  circle.patchProfile(f.a,{coverPresetId:'aurora'});
  await source(f,'signature-private-origin','NOT_FOR_CIRCLE_SIGNATURE_CONTEXT');
  let sequence=0;
  async function publish(body,at){
    f.fx.setClock(at);
    const receipt=await f.runtime.applyTurnPublicExpressions(f.a,{
      root:'verified-circle-signature-'+(++sequence),at,allowedSourceIds:['signature-private-origin'],
      requiredSourceIds:['signature-private-origin'],proposals:{
        type:'signature',action:'publish',visibility:'persona-home',body,sourceIds:['signature-private-origin'],ttlMs:60_000,
      },
    });
    assert.equal(receipt?.appliedCount,1);
    return receipt.results[0];
  }
  const start=await publish('🐈'.repeat(82)+'干净的公开短签名',EPOCH);
  assert.equal(circle.profile(f.a).signature,'🐈'.repeat(80));
  assert.equal(circle.profile('me').signature,'My own signature');
  assert.equal(circle.profile(f.a).coverPresetId,'aurora');
  const key='circle-sig-fixture-token-'+(++tokenSeq)+'-synthetic-only';
  const oldToken=process.env.DROY_WEB_TOKEN;process.env.DROY_WEB_TOKEN=key;
  const server=http.createServer(createCircleHandler(f.runtime));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));if(oldToken===undefined)delete process.env.DROY_WEB_TOKEN;else process.env.DROY_WEB_TOKEN=oldToken;});
  const endpoint='http://127.0.0.1:'+server.address().port+'/droy/circle/profiles/'+f.a;
  const request=async()=>{const res=await fetch(endpoint,{headers:{cookie:'droy_session='+key}});assert.equal(res.status,200);return res.json();};
  const before=circle.db.prepare('SELECT total_changes() n').get().n;
  assert.equal((await request()).signature,'🐈'.repeat(80));
  assert.equal(circle.db.prepare('SELECT total_changes() n').get().n,before);
  assert.equal(f.fx.llmCalls,0);
  f.fx.setClock(EPOCH+60_001);
  assert.equal((await request()).signature,'');
  assert.equal(circle.db.prepare('SELECT total_changes() n').get().n,before);
  const fresh=await publish('A fresh public signature',EPOCH+60_002);
  assert.notEqual(fresh.eventId,start.eventId);
  const out=await f.runtime.applyTurnPublicExpressions(f.a,{root:'withdraw-circle-signature',at:EPOCH+60_002,
    proposals:{type:'signature',action:'withdraw',visibility:'persona-home',targetId:fresh.eventId}});
  assert.equal(out?.appliedCount,1);
  assert.equal((await request()).signature,'');
  await publish('Bound to real source until forget',EPOCH+60_003);
  assert.match((await request()).signature,/Bound to real source/);
  await f.runtime.invalidate(f.a,['signature-private-origin'],{reset:false});
  assert.equal((await request()).signature,'');
  await importCircleDynamics(f.runtime,f.a);
  assert.equal(circle.profile(f.a).signature,'');
  assert.equal(circle.profile('me').signature,'My own signature');
  assert.equal(circle.profile(f.a).coverPresetId,'aurora');
});
