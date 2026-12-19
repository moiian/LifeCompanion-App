import {dayAt} from './contract.mjs';
import {updateAchievements} from './achievement.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {join,dirname} from 'node:path';
import {LifeStore} from './store.mjs';
import {applyPlan,applyAction,applyCheckIn,lifeView,setSettings,batchFacts,normalizeRequirements,feedbackDocument,lifeError,normalizePlan,applyReward,normalizeSettings,saveRequirements,patchRequirements,lifeQuery,assertLegacyFeedback} from './contract.mjs';
import {editPlan,editTask,savePreferences,historyPage,taskStatistics,upgradePlan} from './product.mjs';
import {syncPreview,beginSync,finishSync,abandonSync,syncStatus,localFingerprint,publicSyncWrites,visibleLedger,normalizeSyncLedger,syncLedgerDocument,assertSyncLedgerExtension,restoreSyncLedger} from './sync.mjs';
import {isQuietTime} from '../companions/dialogue.mjs';
import {localizedProfile} from '../companions/profiles.mjs';
const KEY='life-check-in';
const nextAt=b=>Math.min(b.expires,Math.max(b.due,b.retry_at??0));
const fail=code=>{throw lifeError(code);};
const digest=doc=>createHash('sha256').update(JSON.stringify(doc)).digest('hex');
const fields=(input,keys)=>{
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k)))fail('LIFE_INVALID_DOCUMENT');
};
export class LifeService {
  constructor(runtime,{store,now=()=>Date.now(),uuid=randomUUID}={}) {
    this.runtime=runtime;this.now=now;this.uuid=uuid;
    this.store=store??new LifeStore(join(dirname(runtime.directory),'droy-life'));this.closed=false;
    // Only claims made in this process can be proven unpublished.
    this.unpublished=new Map();
    runtime.lifeCheckIn=this;
  }
  get hookReady(){return this.runtime.lifeCheckInSupported===true;}
  async view(){
    const s=lifeView(this.store.read(),this.now()),profiles=await this.runtime.store.profiles();
    return {...s,hook_ready:this.hookReady,companions:profiles.map(p=>({id:p.id,name:localizedProfile(p,this.runtime.locale()).name,proactive:p.settings?.proactiveEnabled===true}))};
  }
  preview(input){return normalizePlan(input);}
  mutatePlan(write) {
    const now=this.now();
    return this.store.mutate(s=>{
      const previous=s.plan;
      const active=plan=>{
        if(!plan)return false;
        const today=dayAt(now,plan.zone);
        return plan.start_date<=today&&today<=plan.end_date;
      };
      const wasActive=active(previous);
      if(previous)updateAchievements(s,now);
      const result=write(s);
      const activating=active(s.plan)&&(!wasActive||previous?.sample!==s.plan.sample);
      updateAchievements(s,now,undefined,{activating});
      return result;
    });
  }
  import(input){this.mutatePlan(s=>applyPlan(s,input));this.arm();}
  traceAction(result,positive){
    if(!result.changed)return;
    if(!positive){this.trace('undo');return;}
    const key=result.receipt?'reward:'+result.receipt.id:result.event?.event_id;
    if(key&&this.store.read().batches.some(b=>b.status==='pending'&&b.event_ids.includes(key)))this.trace('eligible');
  }
  mutateEvent(apply,input) {
    const now=this.now(),superseded=[];
    const result=this.store.mutate(state=>{
      if(apply!==applyReward)updateAchievements(state,now);
      const result=apply(state,input,now,this.uuid());
      if(result.changed&&apply!==applyReward)updateAchievements(state,now);
      if(!result.changed||!['complete','redeem'].includes(input.type))return result;
      const key=result.receipt?'reward:'+result.receipt.id:result.event?.event_id;
      for(const next of state.batches) {
        if(next.gift_delivery||next.status!=='pending'||!next.event_ids.includes(key))continue;
        const id=next.companion_id,previous=this.unpublished.get(id);
        const old=state.batches.find(b=>b.id===previous&&b.companion_id===id);
        if(old?.status!=='claimed'||old.gift_delivery||old.message_ids?.length)continue;
        const facts=batchFacts(state,old,now);
        if(!facts.length||facts.length+next.event_ids.length>64)continue;
        // Rotate the claim identity atomically with the event. Stale drafts and
        // late finish callbacks can only ever target the suppressed identity.
        old.status='suppressed';
        next.event_ids.unshift(...facts.map(f=>f.event_id));
        delete next.retry_at;
        superseded.push([id,previous]);
      }
      return result;
    });
    for(const [id,previous] of superseded) {
      this.unpublished.delete(id);
      this.runtime.interruptLifeFeedback?.(id,previous);
    }
    return result;
  }
  beginDelivery(id,batchId) {
    if(!this.validBatch(id,batchId))return false;
    if(this.unpublished.get(id)===batchId)this.unpublished.delete(id);
    return true;
  }
  action(input){const r=this.mutateEvent(applyAction,input);this.traceAction(r,input.type==='complete');this.arm();return r;}
  checkedImport(state,input){
    fields(input,['expectedRevision','plan']);
    if(input.expectedRevision!==(state.plan?.revision??0))fail('LIFE_PLAN_CONFLICT');
    let plan=normalizePlan(input.plan);
    if(state.plan?.schema_version===2&&plan.schema_version===1&&state.plan.sample===plan.sample)plan=upgradePlan(plan);
    applyPlan(state,plan);return state.plan;
  }
  previewChecked(input){return this.checkedImport(this.store.read(),input);}
  importChecked(input){
    this.mutatePlan(s=>this.checkedImport(s,input));this.arm();
  }
  editPlan(input){const r=this.mutatePlan(s=>editPlan(s,input));this.arm();return r;}
  editTask(input){const r=this.mutatePlan(s=>editTask(s,input));this.arm();return r;}
  checkIn(input){const r=this.mutateEvent(applyCheckIn,input);this.traceAction(r,input.type==='complete');this.arm();return r;}
  preferences(input){return this.store.mutate(s=>savePreferences(s,input));}
  history(input){return historyPage(this.store.read(),input,this.now());}
  statistics(input){return taskStatistics(this.store.read(),input,this.now());}
  syncStatus(input){fields(input,['repo_id']);return syncStatus(this.store.read(),input.repo_id);}
  syncPreview(input){
    const preview=syncPreview(this.store.read(),input,this.now()),preview_id=this.uuid();
    this.syncCandidate={preview_id,preview,expires:this.now()+600000};
    // No token, local fingerprint or persistent receipt before user confirms.
    // Exact proposed upload documents are visible for user review; confirm uses the server-side candidate.
    const {expected,writes,baseline,next_plan,next_requirements,restore_ledger,...visible}=preview;
    return {...visible,preview_id,write_count:Object.keys(writes).length,upload_documents:publicSyncWrites(writes),proposed_plan:next_plan,proposed_requirements:next_requirements};
  }
  syncCandidateFor(input){
    const c=this.syncCandidate;
    if(!c||c.preview_id!==input.preview_id||c.expires<=this.now()||!c.preview.ready||
      c.preview.repo_id!==input.repo_id||c.preview.head!==input.head||
      c.preview.expected!==localFingerprint(this.store.read()))fail('LIFE_SYNC_CONFLICT');
    return c.preview;
  }
  syncPrepare(input){
    fields(input,['preview_id','repo_id','head']);
    const p=this.syncCandidateFor(input);return {writes:p.writes};
  }
  syncBegin(input){
    fields(input,['preview_id','repo_id','head','target']);
    const p=this.syncCandidateFor(input);
    const r=this.store.mutate(s=>beginSync(s,p,input.target,this.now()));
    this.syncCandidate=null;return r;
  }
  syncFinish(input){const r=this.store.mutate(s=>finishSync(s,input,this.now()));this.arm();return r;}
  syncAbandon(input){return this.store.mutate(s=>abandonSync(s,input,this.now()));}
  async settings(input){
    const next=normalizeSettings(input),profiles=await this.runtime.store.profiles();
    if(next.companion_ids.some(id=>!profiles.some(p=>p.id===id)))fail('LIFE_COMPANION_NOT_FOUND');
    if(next.enabled&&!this.hookReady)fail('LIFE_HOOK_NOT_READY');
    this.store.mutate(s=>setSettings(s,next));this.arm();
  }
  requirements(input){
    return this.store.mutate(s=>saveRequirements(s,input,this.now()));
  }
  // Called only from the approved narrow companion tool. Stages locally, never uploads.
  async stageRequirements(id,args,sourceIds,stillCurrent=()=>true){
    const legacy=!Object.hasOwn(args??{},'expectedRevision');
    fields(args,legacy?['sourceMessageId','sample','goals','constraints']:['sourceMessageId','sample','expectedRevision','goals','cancelGoalIds','constraints','removeConstraints']);
    if(!sourceIds?.includes(args.sourceMessageId))fail('LIFE_SOURCE_REQUIRED');
    const m=await this.runtime.store.getMessage(id,args.sourceMessageId);
    if(!m||m.role!=='user'||m.contextExcluded||!stillCurrent())fail('LIFE_SOURCE_REQUIRED');
    const {sourceMessageId,...patch}=args;
    return this.store.mutate(s=>{
      if(legacy){
        // v7 callers can only add; changing an existing ID requires a read/CAS.
        if(patch.goals?.some?.(g=>s.requirements?.goals.some(o=>o.id===g.id&&
          (o.title!==g.title||o.details!==g.details))))fail('LIFE_REQUIREMENTS_CONFLICT');
        Object.assign(patch,{expectedRevision:s.requirements?.revision??0,cancelGoalIds:[],removeConstraints:[]});
      }
      return patchRequirements(s,patch,this.now());
    });
  }
  query(input){return lifeQuery(this.store.read(),input,this.now());}
  ledgerPreview(input){
    fields(input,Object.hasOwn(input??{},'remotePlan')?['mode','remote','feedback','remotePlan']:['mode','remote','feedback']);
    const s=this.store.read(),local=syncLedgerDocument(s),remote=input.remote===null?null:normalizeSyncLedger(input.remote);
    if(Object.hasOwn(input,'remotePlan')){
      if(input.mode!=='restore'||!input.remotePlan)fail('LIFE_PLAN_CONFLICT');
      const p=normalizePlan(input.remotePlan),current=s.plan;
      if(p.revision>current.revision||JSON.stringify({...p,revision:1})!==JSON.stringify({...current,revision:1}))fail('LIFE_PLAN_CONFLICT');
    }
    if(input.mode==='upload'){
      if(remote)assertSyncLedgerExtension(remote,local);
      assertLegacyFeedback(input.feedback,local);
      const unchanged=!!remote&&digest({...visibleLedger(remote),revision:1})===digest(visibleLedger(local));
      return {document:{...visibleLedger(local),revision:unchanged?remote.revision:(remote?.revision??0)+1},unchanged};
    }
    if(input.mode!=='restore'||!remote)fail('LIFE_INVALID_DOCUMENT');
    assertLegacyFeedback(input.feedback,remote);
    const expected=digest(local);
    const balance=restoreSyncLedger(s,remote); // only a detached store read
    return {document:visibleLedger(remote),expected,balance};
  }
  ledgerRestore(input){
    fields(input,['document','expected']);
    const result=this.store.mutate(s=>{
      if(input.expected!==digest(syncLedgerDocument(s)))fail('LIFE_LEDGER_CONFLICT');
      return {balance:restoreSyncLedger(s,input.document)};
    });
    this.arm();return result;
  }
  // C may install this anonymous trace sink, never pass titles/IDs/text.
  trace(stage,reason='none',count=1){
    try{this.runtime.traceLifeCheckIn?.({stage,reason,count});}catch{}
  }
  // Called by C after normal chat/work/proactive turns become idle.
  // Keep the existing bounded maintenance retry as a fallback.
  onRuntimeIdle(){
    if(this.closed||this.runtime.closed||this.dispatching||!this.hookReady)return;
    try{
      if(!this.store.read().batches.some(b=>b.status==='pending'))return;
      this.store.mutate(s=>{for(const b of s.batches)if(b.status==='pending')delete b.retry_at;});
      this.arm();
    }catch{this.runtime.ctx.logger.warn('LIFE_CHECK_IN_SCHEDULE_FAILED');}
  }
  reward(input){
    const r=this.mutateEvent(applyReward,input);
    if(r.changed&&(input.type==='redeem'||input.type==='refund')){
      this.traceAction(r,input.type==='redeem');this.arm();
    }
    return r;
  }
  feedback(revision){return feedbackDocument(this.store.read(),revision);}
  validBatch(id,batchId){
    if(this.closed||!this.hookReady||typeof batchId!=='string')return false;
    try {
      const s=this.store.read(),b=s.batches.find(b=>b.id===batchId&&b.companion_id===id);
      return !!b&&['claimed','sent'].includes(b.status)&&b.event_ids.length>0&&batchFacts(s,b,this.now()).length===b.event_ids.length;
    }catch{return false;}
  }
  // One known no-output recovery per claim, never a retry of an uncertain send.
  reserveFeedbackFallback(id,batchId){
    if(this.closed||this.runtime.closed||!this.hookReady)return false;
    return this.store.mutate(s=>{
      const b=s.batches.find(x=>x.id===batchId&&x.companion_id===id);
      if(!b||b.status!=='claimed'||b.fallback_attempted||b.message_ids?.length||
        !b.event_ids.length||batchFacts(s,b,this.now()).length!==b.event_ids.length)return false;
      b.fallback_attempted=true;
      return true;
    });
  }
  recordDelivery(id,batchId,messageIds){
    if(this.closed||!Array.isArray(messageIds)||!messageIds.length)return;
    this.trace('delivered','receipt',messageIds.length);
    this.store.mutate(s=>{
      const b=s.batches.find(b=>b.id===batchId&&b.companion_id===id);
      if(b&&['claimed','sent'].includes(b.status)){
        b.status='sent';b.message_ids=[...new Set([...(b.message_ids??[]),...messageIds])];
      }
    });
  }
  // Called only after the real runtime settles a life turn without a durable
  // reply draft. Never retry a claimed turn on an uncertain outcome.
  finishBatch(id,batchId,outcome){
    if(this.closed||!['quiet','no_reply','failed','completed'].includes(outcome))return;
    this.store.mutate(s=>{
      const b=s.batches.find(x=>x.id===batchId&&x.companion_id===id);
      if(!b||!['claimed','sent'].includes(b.status))return;
      if(b.status==='claimed')b.status=outcome==='completed'?'no_reply':outcome;
      this.trace('settled',outcome);
    });
  }
  cancel(id){
    if(this.closed)return;
    this.store.mutate(s=>{for(const b of s.batches)if(b.companion_id===id&&['pending','claimed','sent'].includes(b.status))b.status='suppressed';});
    this.arm();
  }
  arm(notBefore=0){
    try{this.armInternal(notBefore);}catch{if(!this.closed)this.runtime.ctx.logger.warn('LIFE_CHECK_IN_SCHEDULE_FAILED');}
  }
  armInternal(notBefore=0){
    if(this.closed||this.runtime.closed||this.dispatching)return;
    this.runtime.maintenance.cancelRecovery(KEY);
    if(!this.hookReady)return;
    const now=this.now(),pending=this.store.mutate(s=>{
      for(const b of s.batches){
        if(b.status==='claimed'&&now>=b.expires){b.status='expired';this.trace('suppressed','invalid_or_expired');}
        if(b.status==='pending'){
          const facts=batchFacts(s,b,now);
          if(!facts.length){b.status='suppressed';this.trace('suppressed','invalid_or_expired');}
          else b.event_ids=facts.map(f=>f.event_id);
        }
      }
      return s.batches.filter(b=>b.status==='pending').sort((a,b)=>nextAt(a)-nextAt(b))[0]??null;
    });
    if(!pending)return;
    const at=Math.min(pending.expires,Math.max(now,nextAt(pending),notBefore));
    this.runtime.maintenance.recovery(KEY,at,()=>this.dispatch().catch(()=>{
      if(!this.closed)this.runtime.ctx.logger.warn('LIFE_CHECK_IN_WAKE_FAILED');
    }),{unref:true});
  }
  async dispatch(){
    if(this.closed||this.runtime.closed||!this.hookReady||this.dispatching)return;
    this.dispatching=true;
    let retryAt=0,selectedBatch;
    try {
      const now=this.now(),s=this.store.read();
      const b=s.batches.filter(b=>b.status==='pending'&&nextAt(b)<=now).sort((a,b)=>nextAt(a)-nextAt(b))[0];
      if(!b)return;
      selectedBatch=b.id;
      const id=b.companion_id,rt=this.runtime;
      const settle=(status,reason)=>{this.trace(status,reason);if(!this.closed)this.store.mutate(s=>{const x=s.batches.find(x=>x.id===b.id);if(x?.status==='pending')x.status=status;});};
      if(!batchFacts(s,b,now).length){settle('suppressed','invalid_or_expired');return;}
      if(now<b.due)return;
      const live=rt.state(id);
      if(live.stopPending||live.chatCancelRequested){settle('suppressed','stopped');return;}
      const profile=await rt.profileForUse(id,{requireModel:false}).catch(()=>null);
      if(this.closed)return;
      if(!profile||!profile.settings?.proactiveEnabled){settle('suppressed','not_authorized');return;}
      const clock=await rt.clock();
      if(this.closed)return;
      if(isQuietTime(profile.settings.quietHours,new Date(clock.currentTime),clock.timeZone)){settle('suppressed','quiet_hours');return;}
      // No model calls while waiting. Ordinary chat/work and active proactive
      // turns get priority, and an expiry bounds every retry.
      if(!rt.started||!profile.model||rt.proactiveConsidering||!rt.chatExecution(id).quiescent
        ||live.phase!=='idle'||live.pending.length||live.dispatching||live.proactiveIntent
        ||[...rt.states.values()].some(x=>x.workTasks?.size||x.proactiveIntent||x.pending.length||x.phase==='thinking'||x.phase==='typing')){
        this.trace('queued','busy');retryAt=this.now()+15000;return;
      }
      const saved=await rt.store.getState(id);
      if(this.closed)return;
      if(saved.replyDraft||saved.waitingUntil||saved.pendingIntent||saved.pendingMessageIds?.length){this.trace('queued','pending_native_work');retryAt=this.now()+15000;return;}
      const revision=live.revision;
      const batch=this.store.mutate(s=>{
        const current=s.batches.find(x=>x.id===b.id);
        if(current?.status!=='pending'||current.due>this.now())return null;
        const facts=batchFacts(s,current,this.now());
        if(!facts.length){current.status='suppressed';return null;}
        current.event_ids=facts.map(f=>f.event_id);
        current.status='claimed';
        return {id:current.id,facts};
      });
      if(!batch)return;
      this.unpublished.set(id,batch.id);
      this.trace('claimed','eligible',batch.facts.length);
      // Claim before dispatch. A crash after claim is deliberately NOT replayed:
      // native persisted reply drafts may recover; uncertain new turns never duplicate.
      let dispatched;
      try{
        dispatched=await rt.wake(id,{kind:'life_check_in',lifeBatchId:batch.id,completions:batch.facts,sourceIds:[],
          expectedRevision:revision,expectedMemoryRevision:saved.memoryRevision??0,expectedPersonaRevision:profile.personaRevision??1});
      }catch{
        this.trace('failed','wake_error');
        if(!this.closed)this.store.mutate(s=>{const x=s.batches.find(x=>x.id===batch.id);if(x?.status==='claimed')x.status='failed';});
        return;
      }
      // Contract: only the life-specific wake path returns true after followup.
      // A false/undefined return guarantees no agent dispatch and may be retried.
      if(dispatched===true)this.trace('dispatched','wake',batch.facts.length);
      if(dispatched!==true&&!this.closed){
        this.trace('queued','wake_not_dispatched');
        this.store.mutate(s=>{const x=s.batches.find(x=>x.id===batch.id);if(x?.status==='claimed')x.status='pending';});
        retryAt=this.now()+15000;
      }
    }catch{
      retryAt=this.now()+15000;
      if(!this.closed)this.runtime.ctx.logger.warn('LIFE_CHECK_IN_RETRY');
    }finally{
      this.dispatching=false;
      if(!this.closed){
        // A busy or undispatched recipient backs off independently, not the whole list.
        try{if(retryAt&&selectedBatch)this.store.mutate(s=>{
          const b=s.batches.find(x=>x.id===selectedBatch);if(b?.status==='pending')b.retry_at=retryAt;
        });}catch{this.arm(this.now()+15000);return;}
        this.arm(retryAt&&!selectedBatch?retryAt:0);
      }
    }
  }
  close(){
    if(this.closed)return;this.closed=true;this.runtime.maintenance.cancelRecovery(KEY);
    if(this.runtime.lifeCheckIn===this)delete this.runtime.lifeCheckIn;this.store.close();
  }
}
