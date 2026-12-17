import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {traceFailureCode,deferChatArchive,fitPlannerSnapshot,textEstimate,pressureThreshold,smallWindowControls,createContextTrace} from '../companions/context-budget.mjs';
import {bindInitialLife,buildLifeFence,CompanionAffectStore} from '../companions/affect-store.mjs';
import {CognitionScheduler} from '../companions/cognition-scheduler.mjs';
import {lifeView} from '../companions/persona-life/index.mjs';

async function temp(t){
  const dir=await mkdtemp(join(tmpdir(),'isolated-hotfix-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('16K complete snapshot shrinks under pressure, preserving protected images and recent user input',()=>{
  const messages=Array.from({length:24},(_,i)=>({id:String(i),role:i%2?'user':'assistant',text:'synthetic '.repeat(80)}));
  messages[1].attachments=[{id:'a'},{id:'b'}];
  const context={messages,events:Array(10).fill({text:'事件'.repeat(180)}),summary:'summary'.repeat(500),coverage:{}};
  const fixed=3626+3020;
  let last=Infinity;
  for(const limit of [5734,pressureThreshold(16384,2048)-fixed-512,1800]){
    const text=fitPlannerSnapshot(context,limit,['1']);
    assert.ok(textEstimate(text)<=limit&&textEstimate(text)<last);
    last=textEstimate(text);
    const view=JSON.parse(text);
    assert.deepEqual(view.messages[0],messages[1]);
    assert.deepEqual(view.messages.at(-1),messages.at(-1));
    assert.ok(view.coverage.gap);
    assert.ok(last+fixed+1024<=14080);
  }
  assert.equal(messages.length,24);
});

test('first binding is projected read-only then committed without crossing any restore or purge boundary',async t=>{
  const directory=await temp(t),db=CompanionAffectStore.open({directory});
  t.after(()=>db.close());
  const companionId='fixture',now=Date.now(),local=buildLifeFence({companionId});
  const space={companionId,memorySpaceId:'space-one',epoch:1,state:'active',initialBinding:true,migration:'complete'};
  const fence=buildLifeFence(space);
  db.checkpointPersonaLife(companionId,{fence:local,now});
  const old=db.readPersonaLife(companionId).lifeState;
  const projected=bindInitialLife(old,fence,space);
  assert.ok(lifeView(projected,{fence,now:now+100}).valid);
  assert.deepEqual(db.readPersonaLife(companionId).lifeState,old);
  for(const patch of [{epoch:2},{state:'purged'},{restoreOperation:'r'},{initialBinding:false},{cloudRestore:true},{companionId:'other'}])
    assert.equal(bindInitialLife(old,fence,{...space,...patch}),old);
  assert.equal(bindInitialLife(old,buildLifeFence({...space,memoryRevision:1}),space),old);
  const result=db.checkpointPersonaLife(companionId,{fence,space,now:now+100});
  assert.equal(result.ok,true);
  assert.equal(result.state.seed,old.seed);
  assert.deepEqual(db.readPersonaLife(companionId).lifeState.fence,fence);
  assert.equal(db.checkpointPersonaLife(companionId,{fence:local,now:now+200}).ok,false);
});

test('scheduled persona keeps supported effort, queues behind Planner and preempts maintenance',async()=>{
  const scheduler=new CognitionScheduler(),backendKey='fixture';
  for(const id of ['high','xhigh']){
    const info={context:{contextWindow:16384},reasoning:{efforts:[{id},{id:'low'}]}};
    assert.deepEqual(smallWindowControls({reasoningEffort:id},info,'scheduled-persona'),{reasoningEffort:id,maxTokens:1024});
  }
  for(const kind of ['planner','memory-learning']){
    const job=scheduler.beginJob({backendKey,kind});
    const first=await scheduler.acquirePhysicalLease({job,backendKey,kind});
    const next=scheduler.acquirePhysicalLease({kind:'scheduled-persona',backendKey,deadline:Date.now()+2000});
    assert.equal(first.controller.signal.aborted,kind==='memory-learning');
    await first.release();
    const lease=await next;
    assert.equal(lease.kind,'scheduled-persona');
    await lease.release();
    scheduler.endJob(job.jobId,'completed');
  }
});

test('diagnostics retain only sanitized learning and pressure outcomes',async t=>{
  const dir=await temp(t);
  await mkdir(join(dir,'logs'));
  await writeFile(join(dir,'logs/context-trace.enabled'),'');
  const trace=createContextTrace(dir);
  for(const event of ['tail-projection','epoch-needed','affect-appraisal','learning-end'])
    trace.emit(event,'private',{affectOutcome:'applied',error:'COMPANION_LEARNING_EVIDENCE_REQUIRED',text:'private'});
  const signal=AbortSignal.abort();
  assert.equal(traceFailureCode(signal.reason),'AbortError');
  trace.emit('learning-end','private',{finish:'aborted',error:traceFailureCode(signal.reason)});
  const log=await readFile(join(dir,'logs/context-trace.jsonl'),'utf8');
  assert.equal(log.trim().split('\n').length,5);
  assert.match(log,/AbortError/);
  assert.doesNotMatch(log,/private|unknown/);
  assert.match(log,/applied/);
});

test('a small settled region can wait only while a whole additional tool step fits',()=>{
  const base={window:16384,cap:2048,estimate:10868,snapshotTokens:1928,history:416};
  assert.ok(deferChatArchive(base));
  for(const delta of [{history:1024},{snapshotTokens:4096},{estimate:12033},{estimate:14368}]){
    assert.equal(deferChatArchive({...base,...delta}),false);
  }
});
