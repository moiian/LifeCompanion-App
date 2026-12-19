import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { CompanionStore } from '../companions/store.mjs';
import { LifeStore } from '../life/store.mjs';
import { LifeService } from '../life/service.mjs';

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

function makeRuntimeFixture(dir, { replyText = 'Great job on your progress!', generateFn = null } = {}) {
  let clockMs = Date.now();
  const handlers = new Map();
  const agents = new Map();
  const ctx = {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
      return () => {};
    },
    emit: (name, ...args) => {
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
      prepareCall: async (model, _sig) => ({
        config: { provider: model.provider, model: model.model, maxTokens: 1024 },
        context: { contextWindow: 32768 },
        stream: async function* (req) {
          const out = generateFn ? await generateFn(req) : replyText;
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
  };
  return {
    ctx,
    agents,
    getClock: () => clockMs,
    advanceMs: ms => { clockMs += ms; },
    todayUtc: () => new Date(clockMs).toISOString().slice(0, 10),
  };
}

test('E integration: simple explicit appointment creates native reminder, generates 2-part persona text, and reconciles due message with 0 extra LLM calls', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-e-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  let modelCalls = 0;
  const fx = makeRuntimeFixture(dir, {
    generateFn: async () => {
      modelCalls++;
      return JSON.stringify({
        confirmation: '好呀，5分钟后我准时叫你喝水。',
        due: '时间到啦，快去喝口温水！',
      });
    },
  });
  const store = await CompanionStore.open({ directory: dir });
  const runtime = new CompanionRuntime({
    ctx: fx.ctx,
    store,
    directory: dir,
    options: { debounceMs: 0, bubbleDelayMs: 0, getClock: () => ({ now: fx.getClock(), timeZone: 'UTC' }) },
  });
  await runtime.initialize();
  t.mock.method(runtime,"queueDynamic",()=>{}); // Count scheduled persona requests independently of startup posts.
  await runtime.start();
  t.after(async () => { await runtime.close(); await store.close(); });
  const kakaId = (await store.profiles())[0].id;

  await store.updateProfile(kakaId, { model: { provider: 'fixture', model: 'synthetic-model' } });

  // A previous Planner is still settling after delivery. Its physical
  // stream must finish before the reminder can run.
  const previous=await runtime.agent(kakaId);
  previous.status='running';
  const key=runtime.scheduler.backendKeyFor('fixture','synthetic-model');
  const lease=await runtime.scheduler.acquirePhysicalLease({kind:'planner',backendKey:key});
  const release=setTimeout(()=>{previous.status='idle';lease.release();},60);
  t.after(()=>clearTimeout(release));
  // Submit explicit simple reminder -> E parses, arms, generates both parts in ONE model call, commits confirmation
  await runtime.submit(kakaId, { clientId: 'rem-u1', text: '5分钟后提醒我喝水' });
  assert.equal(modelCalls, 1, 'Two-part scheduled persona must use a single generation call');

  const afterConfirm = (await store.listMessages(kakaId)).messages;
  assert.ok(afterConfirm.some(m => m.role === 'assistant' && m.text.includes('5分钟后我准时叫你喝水')), 'Persona confirmation must be committed');

  // Advance clock past due time and reconcile -> commits pre-generated due message with ZERO extra model calls!
  fx.advanceMs(6 * 60_000);
  const rec = await runtime.reconcileReminders();
  assert.equal(rec.reconciled, 1);
  assert.equal(modelCalls, 1, 'Due delivery reconciliation must make 0 additional LLM calls');
  const afterDue = (await store.listMessages(kakaId)).messages;
  assert.ok(afterDue.some(m => m.role === 'assistant' && m.text.includes('时间到啦，快去喝口温水')), 'Persona due message must be delivered on reconcile');
});

test('F integration: companion_quiet intercept and finishTurn guarded no-action fallback both recover once via Replyer; unauthorized sample stays silent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-f-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fx = makeRuntimeFixture(dir, { replyText: '太棒了，今天打卡和兑换都安排得明明白白！' });
  const store = await CompanionStore.open({ directory: dir });
  const runtime = new CompanionRuntime({
    ctx: fx.ctx,
    store,
    directory: dir,
    options: { debounceMs: 0, bubbleDelayMs: 0, getClock: () => ({ now: fx.getClock(), timeZone: 'UTC' }) },
  });
  await runtime.initialize();
  await runtime.start();
  t.after(async () => { await runtime.close(); await store.close(); });
  const kakaId = (await store.profiles())[0].id;

  await store.updateProfile(kakaId, {
    model: { provider: 'fixture', model: 'synthetic-model' },
    settings: { proactiveEnabled: true, memoryEnabled: true, quietHours: { enabled: false, start: '22:00', end: '09:00' } },
  });

  const lifeStore = new LifeStore(join(dir, 'droy-life'));
  const life = new LifeService(runtime, { store: lifeStore, now: () => fx.getClock() });
  t.after(() => life.close());
  const today = fx.todayUtc();

  // 1. An active sample plan without an authorized recipient remains silent.
  life.import({
    schema_version: 1, plan_id: 'life', revision: 1, requirements_revision: 1, sample: true,
    title: 'Sample Plan', zone: 'UTC', start_date: '2026-12-01', end_date: '2027-02-28',
    goals: [{ id: 'g1', title: 'Sample', description: 'Sample' }],
    tasks: [{ id: 'ts1', goal_id: 'g1', title: 'Sample Task', description: 'Sample', completion: 'manual', repeat: 'daily', points: 2 }],
  });
  life.action({ type: 'complete', instance_id: `ts1@${today}`, revision: 1, event_id: 'ev-sample-1' });
  fx.advanceMs(60_000);
  const kakaAgent = await runtime.agent(kakaId);
  runtime.state(kakaId).chatObservedIdle.add(kakaAgent);
  await life.dispatch();
  assert.equal(kakaAgent.followups.length, 0, 'Unauthorized check-in must never wake companion');

  await life.settings({ companion_ids: [kakaId], enabled: true });
  // 2. Real plan (sample: false) with check-in + reward redemption -> Planner calls companion_quiet -> intercepted into single Replyer fallback!
  life.import({
    schema_version: 1, plan_id: 'life', revision: 2, requirements_revision: 1, sample: false,
    title: 'Real Plan', zone: 'UTC', start_date: '2026-12-01', end_date: '2027-02-28',
    goals: [{ id: 'g1', title: 'Health', description: 'Health' }],
    tasks: [{ id: 't1', goal_id: 'g1', title: 'Morning walk', description: 'Walk 15m', completion: 'manual', repeat: 'daily', points: 10 }],
  });
  life.action({ type: 'complete', instance_id: `t1@${today}`, revision: 2, event_id: 'ev-real-1' });
  life.reward({ type: 'add', reward_id: 'rw1', title: 'Bubble tea', cost: 5 });
  life.reward({ type: 'redeem', reward_id: 'rw1', redemption_id: 'ev-redeem-1' });
  fx.advanceMs(60_000);
  await life.dispatch();
  assert.equal(kakaAgent.followups.length, 1, 'Real check-in + reward must wake companion');
  const batchId = runtime.state(kakaId).proactiveIntent?.lifeBatchId;
  assert.ok(batchId);

  // Simulate Planner erroneously calling companion_quiet -> must intercept via tryLifeFeedbackReply and deliver ONCE!
  const quietTool = kakaAgent.registeredTools.get('companion_quiet');
  const quietResult = await quietTool.execute({}, { signal: new AbortController().signal, concludeTurn: () => {} });
  assert.equal(quietResult.delivered, true, 'companion_quiet during active life feedback must recover via Replyer');
  const msgsAfterQuiet = (await store.listMessages(kakaId)).messages.filter(m => m.role === 'assistant');
  assert.equal(msgsAfterQuiet.length, 1);

  // Calling fallback again for the same batch must be blocked by durable reserveFeedbackFallback fence
  const secondTry = await runtime.tryLifeFeedbackReply(await store.sessionOwner(kakaAgent.id), batchId, runtime.state(kakaId).revision, new AbortController().signal);
  assert.equal(secondTry, null, 'Fallback must be strictly once-only per claimed batch');
});

test('C3 X8 stale-epoch finishTurn fence: late turn/end from rotated old session must not clobber active new epoch state', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'droy-v9-c3x8-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fx = makeRuntimeFixture(dir);
  const store = await CompanionStore.open({ directory: dir });
  const runtime = new CompanionRuntime({
    ctx: fx.ctx,
    store,
    directory: dir,
    options: { debounceMs: 0, bubbleDelayMs: 0, getClock: () => ({ now: fx.getClock(), timeZone: 'UTC' }) },
  });
  await runtime.initialize();
  await runtime.start();
  t.after(async () => { await runtime.close(); await store.close(); });
  const kakaId = (await store.profiles())[0].id;

  const oldAgent = await runtime.agent(kakaId);
  const oldSessionId = oldAgent.id;
  // Simulate an active new epoch live session with an in-flight turn
  runtime.live.set(kakaId, { id: 'epoch-new-session', status: 'busy' });
  const st = runtime.state(kakaId);
  st.inFlightIds = ['new-msg-1'];
  st.proactiveIntent = { kind: 'proactive', lifeBatchId: 'batch-active' };

  // Late turn/end arrives from oldSessionId -> must be ignored completely!
  const oldOwner = await store.sessionOwner(oldSessionId);
  await runtime.finishTurn(oldOwner, { reason: { kind: 'completed' } });

  assert.deepEqual(st.inFlightIds, ['new-msg-1'], 'Stale epoch finishTurn must NOT clear active epoch inFlightIds');
  assert.equal(st.proactiveIntent?.lifeBatchId, 'batch-active', 'Stale epoch finishTurn must NOT clear active epoch proactiveIntent');
});

test('a second check-in during Replyer aborts the unsent draft and commits one combined bubble', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'life-interrupt-'));
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const requests=[];
  const fx=makeRuntimeFixture(dir,{generateFn:async req=>{
    requests.push(req);
    if(requests.length===1){started.resolve(req.signal);await release.promise;return 'stale';}
    return 'Walking and reading!\n<<<BUBBLE>>>\nA good day.';
  }});
  const store=await CompanionStore.open({directory:dir});
  const runtime=new CompanionRuntime({ctx:fx.ctx,store,directory:dir,options:{
    getClock:async()=>({now:fx.getClock(),timeZone:'UTC'}),bubbleDelayMs:0,
  }});
  await runtime.initialize();
  t.mock.method(runtime,'queueDynamic',()=>{});
  await runtime.start();
  const life=new LifeService(runtime,{store:new LifeStore(join(dir,'life')),now:fx.getClock});
  t.after(async()=>{release.resolve();life.close();await runtime.close();await store.close();await rm(dir,{recursive:true,force:true});});
  const {id}=(await store.profiles())[0],today=fx.todayUtc();
  await store.updateProfile(id,{model:{provider:'fixture',model:'synthetic-model'},settings:{
    proactiveEnabled:true,quietHours:{enabled:false,start:'22:00',end:'09:00'},
  }});
  const agent=await runtime.agent(id);
  runtime.state(id).chatObservedIdle.add(agent);
  await life.settings({companion_ids:[id],enabled:true});
  life.import({schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:false,
    title:'Activities',zone:'UTC',start_date:today,end_date:today,goals:[{id:'g',title:'Day',description:''}],
    tasks:['Walking','Reading'].map(title=>({id:title,goal_id:'g',title,description:'',completion:'manual',repeat:'daily',points:1}))});
  const complete=key=>life.action({type:'complete',instance_id:key+'@'+today,revision:1,event_id:'ev-'+key});
  const reply=()=>agent.registeredTools.get('companion_reply').execute({msg_id:'',reply_reference:'Encourage'},
    {signal:new AbortController().signal,concludeTurn(){}});
  complete('Walking');await life.dispatch();
  const pending=reply(),signal=await started.promise;
  fx.advanceMs(570);complete('Reading');
  assert.equal(signal.aborted,true);
  release.resolve();
  assert.equal((await pending).superseded,true);
  await runtime.finishTurn(await store.sessionOwner(agent.id),{data:{reason:{kind:'completed'}}});
  await life.dispatch();
  assert.equal(runtime.state(id).proactiveIntent.completions.length,2);
  assert.equal((await reply()).delivered,true);
  assert.match(JSON.stringify(requests.at(-1).messages),/Walking/);
  assert.match(JSON.stringify(requests.at(-1).messages),/Reading/);
  const messages=(await store.listMessages(id)).messages;
  assert.equal(messages.length,1);
  assert.doesNotMatch(messages[0].text,/stale|BUBBLE/);
});

test('V11 A3: real companion route privately prepares a gift, then one explicit claim wakes and sends one bounded native DM', async t=>{
  const {createGiftAi}=await import('../life/gift-ai.mjs');
  const {enqueueGiftFeedback}=await import('../life/gift-feedback.mjs');
  const {achievementOverview,claimAchievement,editWish}=await import('../life/achievement.mjs');
  const dir=await mkdtemp(join(tmpdir(),'life-v11-gift-native-'));
  const requests=[],timers=new Set(), secondGeneration=Promise.withResolvers(), releaseSecond=Promise.withResolvers();
  let generationCount=0;
  const fx=makeRuntimeFixture(dir,{generateFn:async req=>{
    requests.push(req);
    if(req.sessionId?.startsWith('life-gift:')){
      if(++generationCount===2){secondGeneration.resolve(req.signal);await releaseSecond.promise;}
      return JSON.stringify({
        choice:0,teaser:'warm',revealMessage:'You’ve made time for what matters.',fulfillment:'companion',
      });
    }
    return 'A bedtime story starts with a forest clearing.';
  }});
  const store=await CompanionStore.open({directory:dir});
  const rt=new CompanionRuntime({ctx:fx.ctx,store,directory:dir,options:{
    getClock:async()=>({now:fx.getClock(),timeZone:'UTC'}),bubbleDelayMs:0,
  }});
  await rt.initialize();
  t.mock.method(rt,'queueDynamic',()=>{});
  await rt.start();
  const svc=new LifeService(rt,{store:new LifeStore(join(dir,'life')),now:fx.getClock});
  t.mock.method(svc,'arm',()=>{});
  const ai=createGiftAi(svc,{setTimer(fn){timers.add(fn);return fn;},clearTimer(fn){timers.delete(fn);}});
  svc.giftAi=ai;
  t.after(async()=>{releaseSecond.resolve();ai.close();svc.close();await rt.close();await store.close();await rm(dir,{recursive:true,force:true});});
  const {id}=(await store.profiles())[0],today=fx.todayUtc();
  await store.updateProfile(id,{model:{provider:'fixture',model:'synthetic-model'},settings:{
    proactiveEnabled:true,quietHours:{enabled:false,start:'22:00',end:'09:00'},
  }});
  const agent=await rt.agent(id);
  rt.state(id).chatObservedIdle.add(agent);
  svc.import({schema_version:1,plan_id:'life',revision:1,requirements_revision:1,sample:false,
    title:'Synthetic',zone:'UTC',start_date:today,end_date:today,goals:[{id:'g',title:'Day',description:''}],
    tasks:['one','two','three'].map(key=>({id:key,goal_id:'g',title:key,description:'',completion:'manual',repeat:'daily',points:1}))});
  const privateTitle='Dusk Forest Fixture';
  const secretDesc='🪴'.repeat(150)+'a'.repeat(150);
  svc.store.mutate(s=>editWish(s,{type:'add',id:'wish-private',title:privateTitle,icon:'🎁',tier:'weekly_small',description:secretDesc},fx.getClock()));
  const at=new Date(fx.getClock()), hour=at.getUTCHours();
  const asHour=h=>String(h%24).padStart(2,'0')+':00';
  await store.updateProfile(id,{settings:{quietHours:{enabled:true,start:asHour(hour),end:asHour(hour+1)}}});
  ai.arm();
  const quietCallback=[...timers].at(-1);
  quietCallback();
  for(let i=0;i<100&&[...timers].at(-1)===quietCallback;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(requests.length,0,'Do not call a model during the partner’s quiet hours');
  assert.ok(svc.store.read().achievements.slots.every(slot=>slot.attempt===0));
  await store.updateProfile(id,{settings:{quietHours:{enabled:false,start:'22:00',end:'09:00'}}});
  ai.arm();
  [...timers].at(-1)();
  let week;
  for(let i=0;i<100;i++){
    week=achievementOverview(svc.store.read(),fx.getClock()).week;
    if(week?.slots[0].partner&&week.slots[0].preparing===false)break;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.equal(requests.length,1);
  assert.ok(requests[0].sessionId.startsWith('life-gift:'));
  assert.equal(requests[0].provider,'fixture');
  const observation=await rt.getAffectObservation(id), stage=await ai.projection(id);
  assert.equal(stage?.primaryBadge?.key,observation.simulated?.primaryBadge?.key);
  assert.equal(stage?.mood?.key,observation.simulated?.mood?.key);
  assert.doesNotMatch(JSON.stringify(stage),/peerRelations|wish-private|Dusk Forest Fixture/);
  assert.doesNotMatch(JSON.stringify(week),/Dusk Forest Fixture|wish-private|made time|UNBOUNDED-SENTINEL/);
  assert.equal((await store.listMessages(id)).messages.length,0);
  for(const task of ['one','two','three'])svc.action({type:'complete',instance_id:task+'@'+today,revision:1,event_id:'ev-'+task});
  const slotId=week.slots[0].slotId;
  const claim=()=>svc.store.mutate(s=>{
    const result=claimAchievement(s,fx.getClock(),slotId);
    if(result.newClaim)enqueueGiftFeedback(s,result.gift,fx.getClock());
    return result;
  });
  assert.equal(claim().gift.wishTitle,privateTitle);
  assert.equal(claim().newClaim,false);
  await svc.dispatch();
  assert.equal(agent.followups.length,1);
  const intent=rt.state(id).proactiveIntent;
  assert.equal(intent.completions[0].kind,'achievement_gift');
  assert.equal([...intent.completions[0].description].length,300);
  assert.doesNotMatch(JSON.stringify(agent.followups),/UNBOUNDED-SENTINEL|wish-private/);
  const reply=await agent.registeredTools.get('companion_reply').execute({msg_id:'',reply_reference:'Respond to the gift acceptance.'},
    {signal:new AbortController().signal,concludeTurn(){}});
  assert.equal(reply.delivered,true);
  const messages=(await store.listMessages(id)).messages;
  assert.equal(messages.length,1);
  assert.match(messages[0].text,/forest clearing/);
  assert.equal(svc.store.read().batches.filter(b=>b.gift_delivery).length,1);
  await svc.dispatch();
  assert.equal(agent.followups.length,1);

  // Opening a different companion's foreground lane cancels a physical gift
  // stream with no persistence from its eventual stale output.
  await rt.finishTurn(await store.sessionOwner(agent.id),{data:{reason:{kind:'completed'}}});
  ai.arm();
  [...timers].at(-1)();
  const signal=await Promise.race([secondGeneration.promise,new Promise((_,reject)=>{
    setTimeout(()=>reject(Error('missing synthetic generation')),2000).unref();
  })]);
  const endChat=rt.beginChat('different-companion-fixture');
  assert.equal(signal.aborted,true);
  releaseSecond.resolve();endChat();
  for(let i=0;i<100;i++){
    week=achievementOverview(svc.store.read(),fx.getClock()).week;
    if(week.slots[1].status==='failed')break;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.equal(week.slots[1].status,'failed');
  assert.equal(generationCount,2);
  assert.doesNotMatch(JSON.stringify(week.slots[1]),/Dusk Forest Fixture|wish-private|made time/);
  const readAffect=t.mock.method(rt,'getAffectObservation');
  await store.updateConversation(id,{action:'hide'});
  assert.equal(await ai.projection(id),null);
  assert.equal(readAffect.mock.callCount(),0);
  assert.equal(rt.lifeGiftPartnerVisible(id,svc.store.read().batches.find(b=>b.gift_delivery).id),false);
  assert.equal(claim().gift.partner.id,id,'Hiding does not rewrite the historical donor');
});
