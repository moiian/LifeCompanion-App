// Deterministic one-click sync planner and durable local receipt. No network or credentials here.
import {shape,int,bool,id,rev,lifeError,normalizePlan,normalizeRequirements,normalizeLedger,
  applyPlan,ledgerDocument,feedbackDocument,assertLedgerExtension,assertLegacyFeedback,restoreLedger,validInstance,date,timestamp,MAX_DOCUMENT_BYTES} from './contract.mjs';
import {hash,equal,upgradePlan} from './product.mjs';
import {achievementSnapshot,normalizeAchievementSnapshot,restoreAchievementSnapshot} from './achievement-storage.mjs';
const fail=code=>{throw lifeError(code);};
const keys=['plan','requirements','feedback','ledger'];
const sha=x=>{if(typeof x!=='string'||!/^[a-f0-9]{40}$/.test(x))fail('LIFE_INVALID_DOCUMENT');return x;};
const repo=x=>int(x,1,Number.MAX_SAFE_INTEGER);
const checked=doc=>{
  if(new TextEncoder().encode(JSON.stringify(doc)).length>=MAX_DOCUMENT_BYTES)fail('LIFE_FEEDBACK_TOO_LARGE');
  return doc;
};
const domain=s=>s.plan?.sample??s.requirements?.sample??null;
function achievementFingerprint(snapshot){
  if(!hasProgress(snapshot))return null;
  const stable=(rows,key)=>[...rows].sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
  const sample=(row,key)=>(row.sample?'1:':'0:')+key;
  return {version:snapshot.version,
    wishes:stable(snapshot.wishes,r=>sample(r,r.id)),cycles:stable(snapshot.cycles,r=>sample(r,r.key)),
    slots:stable(snapshot.slots,r=>sample(r,r.id)),badges:stable(snapshot.badges,r=>sample(r,r.cycleKey+'-'+r.level))};
}
export function localFingerprint(s){
  const achievements=achievementFingerprint(s.achievements);
  return hash({plan:s.plan,requirements:s.requirements,events:s.events,rewards:s.rewards??[],
    redemptions:s.redemptions??[],refunds:s.refunds??[],...(achievements?{achievements}:{})});
}
function syncState(s){
  return s.sync??={baselines:[],pending:null,last:null};
}
function baselineFor(s,repoId,sample){
  return (s.sync?.baselines??[]).find(x=>x.repo_id===repoId&&x.sample===sample)??null;
}
const docHash=d=>d===null?null:hash(d);
const semantic=d=>{
  if(d===null)return null;
  const {revision,updated_at,...rest}=d;
  return rest;
};
const contentEqual=(a,b)=>equal(semantic(a),semantic(b));
const normalizeFeedback=d=>{
  shape(d,['schema_version','revision','sample','plan_id','plan_revision','events']);
  if(![1,2].includes(d.schema_version)||d.plan_id!=='life'||!Array.isArray(d.events)||d.events.length>1000)fail('LIFE_INVALID_DOCUMENT');
  rev(d.revision);rev(d.plan_revision);bool(d.sample);
  const seen=new Set();
  for(const e of d.events){
    shape(e,['event_id','instance_id','task_id','day','type','at','points']);
    id(e.event_id);id(e.task_id);
    const day=date(e.day),at=timestamp(e.at);int(e.points,-1000,1000);
    if(seen.has(e.event_id)||!validInstance(e.instance_id,e.task_id,day,d.schema_version===2)||
      !['complete','undo'].includes(e.type)||e.type==='complete'&&e.points<0||e.type==='undo'&&e.points>0||at!==e.at)fail('LIFE_INVALID_DOCUMENT');
    seen.add(e.event_id);
  }
  return {schema_version:d.schema_version,revision:d.revision,sample:d.sample,plan_id:d.plan_id,plan_revision:d.plan_revision,
    events:d.events.map(({event_id,instance_id,task_id,day,type,at,points})=>({event_id,instance_id,task_id,day,type,at,points}))};
};
function normalizeRemote(input){
  shape(input,['repo_id','head','sample','docs']);
  repo(input.repo_id);sha(input.head);bool(input.sample);
  shape(input.docs,keys);
  const d=input.docs;
  const docs={plan:d.plan===null?null:normalizePlan(checked(d.plan)),
    requirements:d.requirements===null?null:normalizeRequirements(checked(d.requirements)),
    feedback:d.feedback===null?null:normalizeFeedback(checked(d.feedback)),
    ledger:d.ledger===null?null:normalizeSyncLedger(d.ledger)};
  return {...input,docs};
}
function changedBaseline(old,local,remote){
  return {local:docHash(local)!==old?.local,remote:docHash(remote)!==old?.remote};
}
function remoteInvalid(old,remote){
  if(!old?.remote||!remote)return false;
  return remote.revision<old.remote_revision||
    remote.revision===old.remote_revision&&docHash(remote)!==old.remote;
}
// A first unequal pair is a conflict, not a last-writer-wins timestamp decision.
function chooseDocument(name,local,remote,old,choice){
  if(local===null&&remote===null)return {action:old?.remote?'conflict':'unchanged',reason:old?.remote?'remote_deleted':undefined};
  if(contentEqual(local,remote)&&!remoteInvalid(old,remote))return {action:'unchanged'};
  const invalid=remoteInvalid(old,remote);
  if(choice){
    if(choice==='local'&&local)return {action:'upload',explicit:true};
    if(choice==='remote'&&remote)return {action:'download',explicit:true};
    return {action:'conflict',reason:'choice_unavailable'};
  }
  if(invalid)return {action:'conflict',reason:'remote_revision_conflict'};
  if(!old){
    if(!remote&&local)return {action:'upload'};
    if(!local&&remote)return {action:'download'};
    return {action:'conflict',reason:'no_common_baseline'};
  }
  if(!remote&&old.remote)return {action:'conflict',reason:'remote_deleted'};
  if(!local&&old.local)return {action:'conflict',reason:'local_missing'};
  const changed=changedBaseline(old,local,remote);
  if(changed.local&&!changed.remote&&local)return {action:'upload'};
  if(!changed.local&&changed.remote&&remote)return {action:'download'};
  return {action:'conflict',reason:'both_changed'};
}
const nextRevision=(...docs)=>Math.max(0,...docs.map(x=>x?.revision??0))+1;
function publishPlan(local,remote,base,chosen){
  const next={...chosen,revision:Math.max(chosen.revision,nextRevision(remote,{revision:base?.remote_revision??0})),
    requirements_revision:Math.max(chosen.requirements_revision,local?.requirements_revision??1,remote?.requirements_revision??1)};
  if(local?.schema_version===2||remote?.schema_version===2)return upgradePlan(next);
  return normalizePlan(next);
}
function planChoice(local,remote,base,decision){
  if(decision.action==='upload'){
    let next=publishPlan(local,remote,base,local);
    // If reusing the same local revision changes content, advance it.
    if(local&&next.revision===local.revision&&!contentEqual(local,next))next={...next,revision:nextRevision(local,remote)};
    return {local:next,remote:next,write:next};
  }
  if(decision.action==='download'){
    if(local&&(remote.revision<=local.revision||remote.requirements_revision<local.requirements_revision||
      local.schema_version===2&&remote.schema_version===1)){
      if(!decision.explicit)fail('LIFE_PLAN_CONFLICT');
      const next=publishPlan(local,remote,base,{...remote,revision:nextRevision(local,remote)});
      return {local:next,remote:next,write:next};
    }
    if(decision.explicit&&remoteInvalid(base,remote)){
      const next=publishPlan(local,remote,base,{...remote,revision:nextRevision(local,remote)});
      return {local:next,remote:next,write:next};
    }
    return {local:remote,remote};
  }
  // Same semantic plan, but a higher revision on either side may be required
  // by its immutable check-in records. Never lower an existing version.
  if(local&&remote&&remote.revision>local.revision)return {local:remote,remote};
  if(local&&remote&&local.revision>remote.revision)return {local,remote:local,write:local};
  return {local,remote};
}
function requirementChoice(local,remote,base,decision,epoch){
  if(decision.action==='upload'){
    const next=normalizeRequirements({...local,revision:Math.max(local.revision,nextRevision(remote,{revision:base?.remote_revision??0})),
      updated_at:new Date(epoch).toISOString()});
    return {local,remote:next,write:next};
  }
  if(decision.action==='download'){
    const next=normalizeRequirements({...remote,revision:local?Math.max(remote.revision,local.revision+1):remote.revision});
    if(decision.explicit&&remoteInvalid(base,remote)){
      const write={...next,revision:Math.max(next.revision,nextRevision(remote,{revision:base?.remote_revision??0})),
        updated_at:new Date(epoch).toISOString()};
      return {local:next,remote:write,write};
    }
    return {local:next,remote};
  }
  return {local,remote};
}
// The native Git coordinator copies only existing, fixed Task paths. Keep the
// optional v11 snapshot inside its size-limited, domain-verified ledger blob.
export function normalizeSyncLedger(input){
  checked(input);
  const {achievements,...ledger}=input??{};
  const validated=normalizeLedger(ledger);
  if(achievements===undefined)return validated;
  if(validated.schema_version!==3)fail('LIFE_INVALID_DOCUMENT');
  let snapshot;
  try{snapshot=normalizeAchievementSnapshot(achievements,{sample:validated.sample});}
  catch(e){if(e?.code?.startsWith('LIFE_'))fail('LIFE_INVALID_DOCUMENT');throw e;}
  return checked({...validated,achievements:snapshot});
}
const hasProgress=snapshot=>!!snapshot&&['wishes','cycles','slots','badges'].some(k=>snapshot[k].length);
const withSnapshot=(ledger,snapshot)=>hasProgress(snapshot)?checked({...ledger,schema_version:3,refunds:ledger.refunds??[],achievements:snapshot}):ledger;
export function syncLedgerDocument(state){
  const ledger=ledgerDocument(state);
  return withSnapshot(ledger,achievementSnapshot(state,ledger.sample));
}
// A baseline can prove which side edited mutable rows; it cannot authorize
// loss of already earned badges, frozen cycle rules, or secret bindings.
function retainsAchievement(older,newer,{strict=false}={}){
  if(!hasProgress(older))return true;
  if(!hasProgress(newer))return false;
  const entries=[
    ['wishes',r=>r.id,(a,b)=>!strict||equal(a,b)],
    ['cycles',r=>r.kind+':'+r.key,(a,b)=>equal({...a,closed:null,partners:[]},{...b,closed:null,partners:[]})&&
      a.partners.every((p,i)=>p===null||equal(p,b.partners[i]))&&(!a.closed||equal(a.closed,b.closed))],
    ['slots',r=>r.id,(a,b)=>equal({...a,phase:null,attempt:0,partner:null,binding:null,claimed:null},{...b,phase:null,attempt:0,partner:null,binding:null,claimed:null})&&
      (!a.partner||equal(a.partner,b.partner))&&(!a.binding||equal(a.binding,b.binding))&&(!a.claimed||equal(a.claimed,b.claimed))&&b.attempt>=a.attempt],
    ['badges',r=>r.cycleKey+':'+r.level,(a,b)=>equal(a,b)],
  ];
  return entries.every(([k,key,kept])=>{
    const rows=new Map(newer[k].map(r=>[key(r),r]));
    return older[k].every(a=>rows.has(key(a))&&kept(a,rows.get(key(a))));
  });
}
const sameSnapshot=(a,b)=>equal(hasProgress(a)?a:null,hasProgress(b)?b:null);
const achievementHash=snapshot=>hasProgress(snapshot)?hash(snapshot):null;
function pickSnapshot(local,remote,baseline){
  const a=local.achievements,b=remote?.achievements;
  if(sameSnapshot(a,b))return a;
  if(!hasProgress(b))return a; // legacy v1/v2 cannot erase fitted v11 state
  if(!hasProgress(a))return b;
  const known=baseline&&Object.hasOwn(baseline,'achievements');
  const localChanged=!known||achievementHash(a)!==baseline.achievements;
  const remoteChanged=!known||achievementHash(b)!==baseline.achievements;
  if(known&&localChanged&&remoteChanged)fail('LIFE_LEDGER_CONFLICT');
  if((!known||!localChanged)&&retainsAchievement(a,b,{strict:!known}))return b;
  if((!known||!remoteChanged)&&retainsAchievement(b,a,{strict:!known}))return a;
  fail('LIFE_LEDGER_CONFLICT');
}
export function visibleLedger(ledger){
  const {achievements,...publicFields}=ledger;
  return publicFields;
}
export function publicSyncWrites(writes){
  return writes.ledger?{...writes,ledger:visibleLedger(writes.ledger)}:writes;
}
export function assertSyncLedgerExtension(older,newer){
  assertLedgerExtension(older,newer);
  if(!retainsAchievement(older.achievements,newer.achievements,{strict:true}))fail('LIFE_LEDGER_CONFLICT');
}
export function restoreSyncLedger(state,document,{baselineAccepted=false}={}){
  const remote=normalizeSyncLedger(document),local=syncLedgerDocument(state);
  if(remote.achievements&&!retainsAchievement(local.achievements,remote.achievements,{strict:!baselineAccepted}))
    fail('LIFE_LEDGER_CONFLICT');
  const balance=restoreLedger(state,visibleLedger(remote));
  if(remote.achievements)restoreAchievementSnapshot(state,remote.achievements,remote.sample);
  return balance;
}
function compatibleExtension(a,b){
  try{assertLedgerExtension(a,b);return true;}catch{return false;}
}
function verifyFeedbackPrefix(feedback,ledger){
  assertLegacyFeedback(feedback,ledger);
  if(!feedback)return;
  if(feedback.plan_revision>ledger.plan_revision||feedback.events.length>ledger.events.length)fail('LIFE_LEDGER_CONFLICT');
  for(let i=0;i<feedback.events.length;i++)if(feedback.events[i].event_id!==ledger.events[i].event_id)fail('LIFE_LEDGER_CONFLICT');
}
function ledgerSummary(d){
  if(!d)return null;
  return {revision:d.revision,events:d.events.length,rewards:d.rewards.map(({id,title,cost,enabled})=>({id,title,cost,enabled})),
    redemptions:d.redemptions.length,refunds:(d.refunds??[]).length,
    check_ins:d.events.filter(e=>e.type==='complete').length-d.events.filter(e=>e.type==='undo').length,
    xp:d.events.reduce((n,e)=>n+(e.xp??e.points*10),0),
    wishes:d.achievements?.wishes.length??0,
    achievement_weeks:d.achievements?.cycles.filter(c=>c.kind==='week').length??0,
    achievement_months:d.achievements?.cycles.filter(c=>c.kind==='month').length??0,
    achievement_badges:d.achievements?.badges.length??0,
    achievement_gifts:d.achievements?.slots.filter(s=>s.claimed).length??0,
    balance:d.events.reduce((n,e)=>n+e.points,0)-d.redemptions.reduce((n,e)=>n+e.cost,0)+(d.refunds??[]).reduce((n,e)=>n+e.cost,0)};
}
function versioned(local,remote){
  if(contentEqual(local,remote))return {doc:remote};
  return {doc:checked({...local,revision:(remote?.revision??0)+1}),write:true};
}
function baseDoc(local,remote){return {local:docHash(local),remote:docHash(remote),remote_revision:remote?.revision??0};}
export function syncPreview(state,input,epoch){
  shape(input,['remote'],['choices','scope']);
  const remote=normalizeRemote(input.remote),choices=input.choices??{},scope=input.scope??'all';
  if(!['all',...keys].includes(scope))fail('LIFE_INVALID_DOCUMENT');
  shape(choices,[],['plan','requirements','ledger']);
  for(const [key,value] of Object.entries(choices))
    if(!(key==='ledger'?['keep_separate']:['local','remote']).includes(value))fail('LIFE_INVALID_DOCUMENT');
  if(state.sync?.pending)fail('LIFE_SYNC_PENDING');
  const {repo_id,head,sample,docs}=remote,expected=localFingerprint(state),base=baselineFor(state,repo_id,sample);
  const result={repo_id,head,sample,scope,expected,items:{},writes:{},next_plan:state.plan,next_requirements:state.requirements,
    local_plan:state.plan,remote_plan:docs.plan,local_requirements:state.requirements,remote_requirements:docs.requirements,
    ready:false,requires_restore:false};
  const selected=name=>scope==='all'||scope===name;
  const mark=(name,action,reason)=>{result.items[name]={action,...(reason?{reason}:{})};};
  if(domain(state)!==null&&domain(state)!==sample||Object.values(docs).some(d=>d&&d.sample!==sample)||
    state.requirements&&state.requirements.sample!==sample){
    for(const name of keys)mark(name,'conflict','sample_domain');return result;
  }
  const draft=structuredClone(state),localPlan=state.plan,localRequirements=state.requirements;
  for(const [name,local,selector] of [['plan',localPlan,planChoice],['requirements',localRequirements,requirementChoice]]){
    if(!selected(name)){mark(name,'not_selected');continue;}
    const old=base?.docs?.[name],other=docs[name],decision=chooseDocument(name,local,other,old,choices[name]);
    mark(name,decision.action,decision.reason);
    if(decision.action==='conflict')continue;
    try{
      const picked=selector(local,other,old,decision,epoch);
      if(name==='plan'){
        if(picked.local&&!equal(picked.local,local))applyPlan(draft,picked.local);
        result.next_plan=draft.plan;
      }else{
        draft.requirements=picked.local;result.next_requirements=picked.local;
      }
      if(picked.write){result.writes[name]=checked(picked.write);mark(name,decision.action==='download'?'download_publish':'upload');}
      else if(decision.action==='unchanged'&&!equal(local,picked.local))mark(name,'download');
      result.items[name].remote_result=picked.remote?.revision??null;
    }catch(e){mark(name,'conflict',e?.code??'LIFE_SYNC_CONFLICT');}
  }
  if(Object.values(result.items).some(i=>i.action==='conflict')){
    mark('feedback','blocked','plan_or_requirements');mark('ledger','blocked','plan_or_requirements');return result;
  }
  const finalRemote={...docs,...result.writes};
  if(scope==='plan'||scope==='requirements'){
    mark('ledger','not_selected');mark('feedback','not_selected');
    result.ready=true;
    result.baseline={repo_id,sample,head,docs:{...(base?.docs??{}),
      [scope]:baseDoc(scope==='plan'?draft.plan:draft.requirements,finalRemote[scope])},local_fingerprint:null};
    return result;
  }
  if(scope!=='all'&&(!draft.plan||!docs.plan||!contentEqual(draft.plan,docs.plan)||docs.plan.revision<draft.plan.revision)){
    mark('ledger','conflict','sync_plan_first');mark('feedback','blocked','sync_plan_first');return result;
  }
  let localLedger=null,localFeedback=null;
  if(draft.plan){
    try{localLedger=syncLedgerDocument(draft);localFeedback=checked(feedbackDocument(draft,1));}
    catch(e){mark('ledger','conflict',e?.code??'LIFE_SYNC_CONFLICT');mark('feedback','blocked','ledger');return result;}
  }
  result.local_ledger=ledgerSummary(localLedger);result.remote_ledger=ledgerSummary(docs.ledger);
  const rejectLedger=reason=>{
    mark('ledger','conflict',reason);mark('feedback','blocked',reason);
    if(!['ledger_diverged','achievements_diverged'].includes(reason)||!selected('ledger'))return result;
    result.ledger_choices=['keep_separate'];
    if(choices.ledger!=='keep_separate')return result;
    // Auditable explicit confirmation, not an overwrite or acknowledgement
    // of synchronization. The entire attempt is a no-op for both copies.
    result.writes={};result.next_plan=state.plan;result.next_requirements=state.requirements;
    mark('plan','not_selected');mark('requirements','not_selected');
    mark('ledger','keep_separate',reason);mark('feedback','not_selected');
    result.ready=true;result.keep_separate=true;
    return result;
  };
  const remoteLedger=docs.ledger;
  if(!localLedger&&(remoteLedger||docs.feedback))return rejectLedger('no_compatible_plan');
  if(base?.docs?.ledger?.remote&&!remoteLedger||base?.docs?.feedback?.remote&&!docs.feedback)return rejectLedger('remote_deleted');
  if(remoteInvalid(base?.docs?.ledger,remoteLedger)||remoteInvalid(base?.docs?.feedback,docs.feedback))
    return rejectLedger('remote_revision_conflict');
  if(localLedger){
    if(remoteLedger?.plan_revision>localLedger.plan_revision)return rejectLedger('sync_plan_first');
    let facts=localLedger;
    if(remoteLedger&&!compatibleExtension(remoteLedger,localLedger)){
      if(!compatibleExtension(localLedger,{...remoteLedger,plan_revision:localLedger.plan_revision}))
        return rejectLedger('ledger_diverged');
      facts=remoteLedger;
    }
    try{verifyFeedbackPrefix(docs.feedback,facts);}catch{return rejectLedger('unknown_feedback');}
    const usesRemoteFacts=facts===remoteLedger;
    let effectiveLedger;
    try{
      effectiveLedger=withSnapshot(visibleLedger(facts),pickSnapshot(localLedger,remoteLedger,base?.docs?.ledger));
    }catch{return rejectLedger('achievements_diverged');}
    result.requires_restore=facts!==localLedger||!sameSnapshot(localLedger.achievements,effectiveLedger.achievements);
    if(result.requires_restore&&!selected('ledger')){
      mark('ledger','restore_required');mark('feedback','blocked','restore_required');return result;
    }
    if(result.requires_restore){
      try{
        restoreSyncLedger(draft,effectiveLedger,{baselineAccepted:true});
        result.restore_ledger=effectiveLedger;
        result.restore_summary=ledgerSummary(effectiveLedger);
        localLedger=syncLedgerDocument(draft);
        localFeedback=checked(feedbackDocument(draft,1));
      }catch(e){return rejectLedger(e?.code??'LIFE_SYNC_CONFLICT');}
      mark('ledger','restore');
      if(!selected('feedback'))mark('feedback','not_selected');
      else if(usesRemoteFacts)mark('feedback','unchanged');
      else{
        const v=versioned(localFeedback,docs.feedback);
        if(v.write){result.writes.feedback=v.doc;finalRemote.feedback=v.doc;mark('feedback','upload');}
        else mark('feedback','unchanged');
      }
      // Do not rewrite downloaded history unnecessarily. If the other side
      // has newer facts but lacks a local, safely compatible snapshot append,
      // keep the append in the same confirmed Git commit as other writes.
      if(!sameSnapshot(remoteLedger?.achievements,effectiveLedger.achievements)||!usesRemoteFacts){
        const v=versioned(localLedger,remoteLedger);
        if(v.write){result.writes.ledger=v.doc;finalRemote.ledger=v.doc;}
      }
    }else{
      for(const [name,local] of [['ledger',localLedger],['feedback',localFeedback]]){
        if(!selected(name)){mark(name,'not_selected');continue;}
        const v=versioned(local,docs[name]);
        if(v.write){result.writes[name]=v.doc;finalRemote[name]=v.doc;mark(name,'upload');}
        else mark(name,'unchanged');
      }
    }
  }else{mark('ledger','unchanged');mark('feedback','unchanged');}
  result.ready=true;
  const pairs={plan:[draft.plan,finalRemote.plan],requirements:[draft.requirements,finalRemote.requirements],
    ledger:[localLedger,finalRemote.ledger],feedback:[localFeedback,finalRemote.feedback]};
  result.baseline={repo_id,sample,head,docs:{...(base?.docs??{}),
    ...Object.fromEntries(keys.filter(selected).map(k=>[k,{...baseDoc(...pairs[k]),
      ...(k==='ledger'?{achievements:achievementHash(pairs.ledger[1]?.achievements)}:{})}]))},
    local_fingerprint:scope==='all'?localFingerprint(draft):null};
  return result;
}
export function beginSync(state,preview,target,epoch){
  sha(target);
  const s=syncState(state);
  if(s.pending||!preview.ready||preview.expected!==localFingerprint(state)||
    (Object.keys(preview.writes).length===0)!==(target===preview.head))fail('LIFE_SYNC_CONFLICT');
  s.pending={repo_id:preview.repo_id,sample:preview.sample,parent:preview.head,target,expected:preview.expected,
    next_plan:preview.next_plan,next_requirements:preview.next_requirements,baseline:preview.baseline,
    scope:preview.scope,items:preview.items,requires_restore:preview.requires_restore,
    restore_ledger:preview.restore_ledger,restore_summary:preview.restore_summary,keep_separate:preview.keep_separate,started_at:new Date(epoch).toISOString()};
  return publicPending(s.pending);
}
function publicPending(p){
  return p?{repo_id:p.repo_id,sample:p.sample,parent:p.parent,target:p.target,started_at:p.started_at}:null;
}
export function finishSync(state,input,epoch){
  shape(input,['repo_id','target','head'],['remote_changed']);
  const remoteChanged=input.remote_changed===undefined?false:bool(input.remote_changed);
  const s=syncState(state),p=s.pending;sha(input.head);sha(input.target);
  if(!p||repo(input.repo_id)!==p.repo_id||input.target!==p.target)fail('LIFE_SYNC_CONFLICT');
  // Native coordinator has verified target is reachable from current main.
  // A new local write never rolls back. Its next preview compares fresh state.
  const current=localFingerprint(state)===p.expected;
  const legacyUnresolved=p.requires_restore&&!p.restore_ledger;
  // A later Task edit invalidates downloaded content, even if the previously
  // confirmed commit is reachable. Leave local data intact and re-preview.
  const apply=current&&!p.keep_separate&&!(p.restore_ledger&&remoteChanged);
  if(apply){
    if(p.next_plan&&!equal(state.plan,p.next_plan))applyPlan(state,p.next_plan);
    state.requirements=p.next_requirements;
    if(p.restore_ledger)restoreSyncLedger(state,p.restore_ledger,{baselineAccepted:true});
    const base={...p.baseline,head:p.target,last_success_at:p.scope==='all'&&!legacyUnresolved&&!remoteChanged?
      new Date(epoch).toISOString():baselineFor(state,p.repo_id,p.sample)?.last_success_at??null};
    s.baselines??=[];
    s.baselines=s.baselines.filter(x=>x.repo_id!==p.repo_id||x.sample!==p.sample);
    s.baselines.push(base);if(s.baselines.length>8)s.baselines.shift();
  }
  const status=apply&&!legacyUnresolved&&!remoteChanged?'success':'partial';
  s.last={repo_id:p.repo_id,sample:p.sample,head:p.target,at:new Date(epoch).toISOString(),status,
    scope:p.scope,reason:!current?'local_changed':remoteChanged?'remote_changed':p.keep_separate?'ledger_kept_separate':legacyUnresolved?'restore_required':null,items:p.items,
    ...(p.restore_summary?{restore_summary:p.restore_summary,restored:status==='success'}:{})};
  s.pending=null;
  return s.last;
}
export function abandonSync(state,input,epoch){
  shape(input,['repo_id','target','acknowledged']);
  const s=syncState(state),p=s.pending;
  if(!p||repo(input.repo_id)!==p.repo_id||sha(input.target)!==p.target||input.acknowledged!==true)fail('LIFE_SYNC_CONFLICT');
  // No rollback or remote write. Preserve the uncertainty, force a fresh preview.
  s.last={repo_id:p.repo_id,sample:p.sample,head:p.target,at:new Date(epoch).toISOString(),status:'unknown',reason:'abandoned_unconfirmed',items:p.items};
  s.pending=null;return s.last;
}
export function syncStatus(state,repoId){
  if(repoId!==null)repo(repoId);
  const sample=domain(state)??false,base=baselineFor(state,repoId,sample),s=state.sync??{};
  return {repo_id:repoId,sample,pending:publicPending(s.pending),last:s.last?.repo_id===repoId?s.last:null,
    last_success_at:base?.last_success_at??null,dirty:!base||base.local_fingerprint!==localFingerprint(state)||
      s.last?.repo_id===repoId&&s.last.status!=='success'};
}
