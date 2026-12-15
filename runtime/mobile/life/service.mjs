import {randomUUID} from 'node:crypto';
import {join,dirname} from 'node:path';
import {LifeStore} from './store.mjs';
import {applyPlan,applyAction,lifeView,setSettings,batchFacts,normalizeRequirements,feedbackDocument,lifeError,normalizePlan,applyReward,normalizeSettings} from './contract.mjs';
import {isQuietTime} from '../companions/dialogue.mjs';
import {localizedProfile} from '../companions/profiles.mjs';
const KEY='life-check-in';
const nextAt=b=>Math.min(b.expires,Math.max(b.due,b.retry_at??0));
const fail=code=>{throw lifeError(code);};
const fields=(input,keys)=>{
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k)))fail('LIFE_INVALID_DOCUMENT');
};
export class LifeService {
  constructor(runtime,{store,now=()=>Date.now(),uuid=randomUUID}={}) {
    this.runtime=runtime;this.now=now;this.uuid=uuid;
    this.store=store??new LifeStore(join(dirname(runtime.directory),'droy-life'));this.closed=false;
    runtime.lifeCheckIn=this;
  }
  get hookReady(){return this.runtime.lifeCheckInSupported===true;}
  async view(){
    const s=lifeView(this.store.read(),this.now()),profiles=await this.runtime.store.profiles();
    return {...s,hook_ready:this.hookReady,companions:profiles.map(p=>({id:p.id,name:localizedProfile(p,this.runtime.locale()).name,proactive:p.settings?.proactiveEnabled===true}))};
  }
  preview(input){return normalizePlan(input);}
  import(input){this.store.mutate(s=>applyPlan(s,input));this.arm();}
  action(input){const r=this.store.mutate(s=>applyAction(s,input,this.now(),this.uuid()));this.arm();return r;}
  async settings(input){
    const next=normalizeSettings(input),profiles=await this.runtime.store.profiles();
    if(next.companion_ids.some(id=>!profiles.some(p=>p.id===id)))fail('LIFE_COMPANION_NOT_FOUND');
    if(next.enabled&&!this.hookReady)fail('LIFE_HOOK_NOT_READY');
    this.store.mutate(s=>setSettings(s,next));this.arm();
  }
  requirements(input){
    const doc=normalizeRequirements(input);
    this.store.mutate(s=>{s.requirements=doc;});
    return doc;
  }
  // Called only from the approved narrow companion tool. Stages locally, never uploads.
  async stageRequirements(id,args,sourceIds){
    fields(args,['sourceMessageId','sample','goals','constraints']);
    if(!sourceIds?.includes(args.sourceMessageId))fail('LIFE_SOURCE_REQUIRED');
    const m=await this.runtime.store.getMessage(id,args.sourceMessageId);
    if(!m||m.role!=='user'||m.contextExcluded)fail('LIFE_SOURCE_REQUIRED');
    return this.requirements({schema_version:1,revision:1,sample:args.sample,updated_at:new Date(this.now()).toISOString(),goals:args.goals,constraints:args.constraints});
  }
  reward(input){this.store.mutate(s=>applyReward(s,input,this.now()));}
  feedback(revision){return feedbackDocument(this.store.read(),revision);}
  validBatch(id,batchId){
    if(this.closed||!this.hookReady||typeof batchId!=='string')return false;
    try {
      const s=this.store.read(),b=s.batches.find(b=>b.id===batchId&&b.companion_id===id);
      return !!b&&['claimed','sent'].includes(b.status)&&b.event_ids.length>0&&batchFacts(s,b,this.now()).length===b.event_ids.length;
    }catch{return false;}
  }
  recordDelivery(id,batchId,messageIds){
    if(this.closed||!Array.isArray(messageIds)||!messageIds.length)return;
    this.store.mutate(s=>{
      const b=s.batches.find(b=>b.id===batchId&&b.companion_id===id);
      if(b&&['claimed','sent'].includes(b.status)){
        b.status='sent';b.message_ids=[...new Set([...(b.message_ids??[]),...messageIds])];
      }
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
      for(const b of s.batches)if(b.status==='pending'&&!batchFacts(s,b,now).length)b.status='suppressed';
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
      const settle=status=>{if(!this.closed)this.store.mutate(s=>{const x=s.batches.find(x=>x.id===b.id);if(x?.status==='pending')x.status=status;});};
      if(!batchFacts(s,b,now).length){settle('suppressed');return;}
      if(now<b.due)return;
      const live=rt.state(id);
      if(live.stopPending||live.chatCancelRequested){settle('suppressed');return;}
      const profile=await rt.profileForUse(id,{requireModel:false}).catch(()=>null);
      if(this.closed)return;
      if(!profile||!profile.settings?.proactiveEnabled){settle('suppressed');return;}
      const clock=await rt.clock();
      if(this.closed)return;
      if(isQuietTime(profile.settings.quietHours,new Date(clock.currentTime),clock.timeZone)){settle('suppressed');return;}
      // No model calls while waiting. Ordinary chat/work and active proactive
      // turns get priority, and an expiry bounds every retry.
      if(!rt.started||!profile.model||rt.proactiveConsidering||!rt.chatExecution(id).quiescent
        ||live.phase!=='idle'||live.pending.length||live.dispatching||live.proactiveIntent
        ||[...rt.states.values()].some(x=>x.workTasks?.size||x.proactiveIntent||x.pending.length||x.phase==='thinking'||x.phase==='typing')){
        retryAt=this.now()+15000;return;
      }
      const saved=await rt.store.getState(id);
      if(this.closed)return;
      if(saved.replyDraft||saved.waitingUntil||saved.pendingIntent||saved.pendingMessageIds?.length){retryAt=this.now()+15000;return;}
      const revision=live.revision;
      const batch=this.store.mutate(s=>{
        const current=s.batches.find(x=>x.id===b.id);
        if(current?.status!=='pending'||current.due>this.now())return null;
        const facts=batchFacts(s,current,this.now());
        if(!facts.length){current.status='suppressed';return null;}
        current.status='claimed';
        return {id:current.id,facts};
      });
      if(!batch)return;
      // Claim before dispatch. A crash after claim is deliberately NOT replayed:
      // native persisted reply drafts may recover; uncertain new turns never duplicate.
      let dispatched;
      try{
        dispatched=await rt.wake(id,{kind:'life_check_in',lifeBatchId:batch.id,completions:batch.facts,sourceIds:[],
          expectedRevision:revision,expectedMemoryRevision:saved.memoryRevision??0,expectedPersonaRevision:profile.personaRevision??1});
      }catch{
        if(!this.closed)this.store.mutate(s=>{const x=s.batches.find(x=>x.id===batch.id);if(x?.status==='claimed')x.status='failed';});
        return;
      }
      // Contract: only the life-specific wake path returns true after followup.
      // A false/undefined return guarantees no agent dispatch and may be retried.
      if(dispatched!==true&&!this.closed){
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
