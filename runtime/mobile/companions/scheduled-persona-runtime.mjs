import { generateScheduledPersona, scheduledFallbackDue, scheduledFallbackConfirmation, appendAlarmCaveat } from './scheduled-persona.mjs';
import { formatMissedReminderBody } from './reminders.mjs';
import { localizedProfile, profileName } from './profiles.mjs';
import { isQuietTime } from './dialogue.mjs';

const fail = code => { throw Object.assign(new Error(code), {code}); };
const terminal = row => ['cancelled','blocked','failed'].includes(row.state);

/** Dedicated reminder coordinator. Call using the existing CompanionRuntime as
 * this (see integration instructions). No second timer, store or model service. */
export const scheduledAppointmentMethods = {
  reminderMutation(operation) {
    const run=(this.reminderReconciling??Promise.resolve()).catch(()=>{}).then(operation);
    this.reminderReconciling=run;return run;
  },
  async registerReminderNative(record,signal) {
    if(record.nativeRegistered===true)return record;
    if(typeof this.options.reminders==='function') {
      const response=await this.syncNativeReminder('upsert',{reminder:record},signal);
      if(response?.reminder) {
        const native=response.reminder;
        if(native.reminderId!==record.reminderId||native.companionId!==record.companionId||
            native.messageId!==record.messageId||native.generation!==record.generation||
            !['armed','due_committed','expired'].includes(native.state))fail('COMPANION_REMINDER_REGISTER_FAILED');
        if(native.state==='armed'&&!['exact','inexact'].includes(response.alarmMode))fail('COMPANION_REMINDER_REGISTER_FAILED');
        this.reminders.applyNativeRecords([native]);
      } else if(!['exact','inexact'].includes(response?.alarmMode)) {
        fail('COMPANION_REMINDER_REGISTER_FAILED');
      }
      return this.reminders.updateAlarmMeta(record.reminderId,{generation:record.generation,nativeRegistered:true,
        alarmMode:response.alarmMode??record.alarmMode,exactAllowed:response.exactAllowed??record.exactAllowed});
    }
    if(record.replacesReminderId)this.reminders.cancel({companionId:record.companionId,reminderId:record.replacesReminderId});
    return this.reminders.updateAlarmMeta(record.reminderId,{generation:record.generation,nativeRegistered:true,alarmMode:'process'});
  },
  async createAndArmReminder(id,profile,{reminderId,sourceMessageId,requestedAtUtc,dueAtUtc,elapsedDue,bootCount,timeZone,topic,mode,appointmentKind,completeSourceOnConfirmation=true,signal}={}) {
    return this.reminderMutation(async()=>{
      const locale=this.locale();
      const {record}=this.reminders.upsert({
        reminderId,companionId:id,companionName:profileName(profile,locale),sourceMessageId,requestedAtUtc,dueAtUtc,elapsedDue,bootCount,timeZone,
        topic,mode,appointmentKind,completeSourceOnConfirmation,personaPending:true,
        text:scheduledFallbackDue({topic,appointmentKind,locale}),quietHours:profile.settings?.quietHours??null,
      });
      try {
        if(terminal(record))fail('COMPANION_REMINDER_CANCELLED');
        const armed=await this.registerReminderNative(record,signal);
        this.contextTrace.emit('reminder',id,{reminderStage:'created',alarmMode:armed.alarmMode,exactAllowed:armed.exactAllowed,latenessMs:0});
        return armed;
      } finally {this.armReminderTimer();}
    });
  },
  async validAppointmentSource(record) {
    const id=record.companionId;
    if(this.closed||this.memoryManagement.has(id)||!await this.store.getProfile(id).catch(()=>null))return false;
    if(!record.sourceMessageId)return true;
    const source=await this.store.getMessage(id,record.sourceMessageId);
    const saved=await this.store.getState(id);
    const cursor=source?await this.store.getMessageCursor(id,record.sourceMessageId):null;
    return !!source&&!source.contextExcluded&&!(saved.forgottenMessageIds??[]).includes(record.sourceMessageId)&&
      !!cursor&&Number(cursor.slice(4))>Number((saved.forgottenThrough??'seq:0').slice(4));
  },
  async commitScheduledConfirmation(record,now) {
    if(record.confirmationCommittedAtUtc)return true;
    if(!record.confirmationMessageId||!record.nativeRegistered||terminal(record))return false;
    const id=record.companionId;
    if(!await this.validAppointmentSource(record)||this.states.get(id)?.stopPending)return false;
    const source=record.sourceMessageId?await this.store.getMessage(id,record.sourceMessageId):null;
    const locale=this.locale(), current=record.state==='armed'&&now<record.dueAtUtc;
    const body=current&&record.contentState==='persona'?record.confirmationText:scheduledFallbackConfirmation(record,now,locale);
    if(!await this.store.getMessage(id,record.confirmationMessageId)){
      await this.store.appendMessage(id,{id:record.confirmationMessageId,role:'assistant',type:'text',
        text:current?appendAlarmCaveat(body,record.alarmMode,locale):body,status:'sent',
        ...(source?{replyTo:source.id,contextSourceIds:[source.id]}:{})},{notification:false});
      this.emit(id,'message');
    }
    if(source&&record.completeSourceOnConfirmation!==false){
      await this.store.completeInputs(id,[source.id]);
      await this.store.updateState(id,old=>Date.parse(old.lastUserAt??'')>Date.parse(source.createdAt??'')?{}:
        {lastUserAt:source.createdAt??new Date().toISOString(),proactiveUnansweredCount:0});
    }
    this.reminders.markConfirmationCommitted(record.reminderId,record.generation,now);
    this.state(id).lastReplyAt=Date.now();
    return true;
  },
  async completeScheduledAppointment(id,profile,record,source,signal,{contextual=false}={}) {
    if(record.confirmationCommittedAtUtc)return true;
    const state=this.state(id),controller=new AbortController();
    const busy=[...this.states.entries()].some(([other,live])=>other===id?
      (live.pending.length||live.dispatching||live.chatOperations.size>1||this.live.get(other)?.status==='running'):
      (live.pending.length||live.dispatching||live.chatOperations.size||this.live.get(other)?.status==='running'));
    const canGenerate=record.contentState==='pending'&&!this.scheduledPersonaGenerating&&
      (contextual||!busy)&&!state.stopPending&&!!profile.model;
    let pair={kind:'fallback'};
    if(canGenerate){
      this.scheduledPersonaGenerating=true;
      if(!contextual)state.replyAbort=controller;
      const finishScheduled=this.maintenance?.begin?.('scheduled-persona',id);
      try {
        const dueDeadline=Math.min(Date.now()+20000,Math.max(Date.now()+2000,record.dueAtUtc-2000));
        pair=await generateScheduledPersona({record,persona:localizedProfile(profile,this.locale()),sourceText:source.text??source.transcript,
          locale:this.locale(),signal:AbortSignal.any([signal??this.lifetime.signal,this.lifetime.signal,controller.signal]),
          generate:async({system,input},modelSignal)=>{
            if(!contextual)await this.preemptBackgroundLearning(profile.model);
            modelSignal.throwIfAborted();
            return this.generate(profile,system,input,{signal:modelSignal,kind:'scheduled-persona',deadline:dueDeadline});
          }});
      } finally {
        finishScheduled?.();
        if(state.replyAbort===controller)state.replyAbort=null;
        this.scheduledPersonaGenerating=false;
      }
    }
    return this.reminderMutation(async()=>{
      try {
        let current=this.reminders.get(record.reminderId);
        if(!current||current.generation!==record.generation||!await this.validAppointmentSource(current))return false;
        const now=(await this.rawClock(this.lifetime.signal)).now;
        if(current.state==='armed'&&current.contentState==='pending'&&now<current.dueAtUtc){
          const update={reminderId:current.reminderId,companionId:id,generation:current.generation,
            confirmation:pair.kind==='persona'?pair.confirmation:scheduledFallbackConfirmation(current,now,this.locale()),
            due:pair.kind==='persona'?pair.due:current.text,kind:pair.kind==='persona'?'persona':'fallback'};
          if(typeof this.options.reminders==='function'){
            const response=await this.syncNativeReminder('personalize',update,this.lifetime.signal).catch(()=>null);
            if(response?.reminder)this.reminders.applyNativeRecords([response.reminder]);
            else {
              const synced=await this.syncNativeReminder('sync',{},this.lifetime.signal).catch(()=>null);
              if(Array.isArray(synced?.records))this.reminders.applyNativeRecords(synced.records);
              else return false;
            }
          } else this.reminders.personalize(update,now);
          current=this.reminders.get(record.reminderId);
        }
        if(!current||current.generation!==record.generation)return false;
        return await this.commitScheduledConfirmation(current,(await this.rawClock(this.lifetime.signal)).now);
      } finally {this.armReminderTimer();}
    });
  },
  async cancelReminders(id,options={}) {
    if(!this.reminders)return [];
    return this.reminderMutation(async()=>{
      try {return await this.cancelAppointmentRows(id,options);}
      finally {this.armReminderTimer();}
    });
  },
  async cancelAppointmentRows(id,{reminderId,sourceMessageId,reason='cancelled',signal=this.lifetime.signal}={}) {
    const rows=this.reminders.list(id).filter(row=>(!reminderId||row.reminderId===reminderId)&&
      (!sourceMessageId||row.sourceMessageId===sourceMessageId)&&
      (['armed','claimed'].includes(row.state)||(reason==='blocked'&&['due_committed','expired'].includes(row.state)&&!row.chatCommittedAtUtc)));
    const cancelled=[];
    for(const row of rows){
      if(typeof this.options.reminders==='function'){
        const response=await this.syncNativeReminder('cancel',{companionId:id,reminderId:row.reminderId,generation:row.generation,reason},signal);
        if(!response?.cancelled&&reason!=='blocked'){
          const synced=await this.syncNativeReminder('sync',{},signal);
          if(Array.isArray(synced?.records))this.reminders.applyNativeRecords(synced.records);
          if(row.nativeRegistered!==false)continue;
        }
      }
      cancelled.push(...this.reminders.cancel({companionId:id,reminderId:row.reminderId,reason}));
    }
    return cancelled;
  },
  armReminderTimer() {
    clearTimeout(this.reminderTimer);this.reminderTimer=null;
    if(this.closed||!this.reminders)return;
    const next=this.reminders.nextArmed();
    const recover=this.reminders.pendingConfirmations().length||this.reminders.listAllPendingReconcile().length;
    if(!next&&!recover)return;
    const delay=Math.max(1000,Math.min(2147483647,next?next.dueAtUtc-Date.now():15000,recover?15000:2147483647));
    this.reminderTimer=setTimeout(()=>{
      this.reminderTimer=null;
      this.reconcileReminders().catch(error=>{if(!this.closed)this.ctx.logger.warn('COMPANION_REMINDER_FIRE_FAILED: '+(error.code||error.name));});
    },delay);
    this.reminderTimer.unref?.();
  },
  reconcileReminders(signal=this.lifetime.signal,recovery=false) {
    if(this.closed||!this.reminders)return Promise.resolve({reconciled:0});
    return this.reminderMutation(async()=>{
      try {
        if(this.closed||!this.reminders)return {reconciled:0};
        const clockRaw=await this.rawClock(signal),native=typeof this.options.reminders==='function';
        if(native){
          const synced=await this.syncNativeReminder('sync',{now:clockRaw.now},signal);
          const rows=synced?.records??synced?.items;
          if(!Array.isArray(rows))return {reconciled:0};
          this.reminders.applyNativeRecords(rows);
        } else this.reminders.claimDue(clockRaw.now);
        for(let item of this.reminders.pendingConfirmations()){
          if(!await this.validAppointmentSource(item)){
            await this.cancelAppointmentRows(item.companionId,{reminderId:item.reminderId,reason:'blocked',signal});continue;
          }
          if(item.nativeRegistered===false)item=await this.registerReminderNative(item,signal);
          if(recovery||!this.scheduledPersonaGenerating||item.contentState!=='pending'||item.state!=='armed'||clockRaw.now>=item.dueAtUtc)
            await this.commitScheduledConfirmation(item,clockRaw.now);
        }
        let reconciled=0;
        for(const item of this.reminders.listAllPendingReconcile()){
          const id=item.companionId;
          if(!await this.validAppointmentSource(item)){
            await this.cancelAppointmentRows(id,{reminderId:item.reminderId,reason:'blocked',signal});continue;
          }
          if(this.states.get(id)?.stopPending)continue;
          const profile=await this.store.getProfile(id);
          const inQuiet=isQuietTime(profile.settings?.quietHours,new Date(clockRaw.now),clockRaw.timeZone);
          const shouldNotify=!native&&!inQuiet&&!item.missed;
          if(!await this.store.getMessage(id,item.messageId)){
            const body=item.missed||item.state==='expired'?
              (item.appointmentKind==='contact'?(this.locale()==='en'?'I missed our scheduled chat.':'刚才约好的聊天错过了时间。'):
                formatMissedReminderBody({topic:item.topic,locale:this.locale()})):
              item.text||scheduledFallbackDue({...item,locale:this.locale()});
            await this.store.appendMessage(id,{id:item.messageId,role:'assistant',type:'text',text:body,status:'sent',
              contextSourceIds:item.sourceMessageId?[item.sourceMessageId]:[]},{notification:shouldNotify});
            this.emit(id,'message');
          }
          this.reminders.markChatReconciled(item.reminderId,{generation:item.generation,chatCommittedAtUtc:clockRaw.now,
            noticeOutcome:item.noticeOutcome??(shouldNotify?'delivered':inQuiet?'quiet_suppressed':'none')});
          if(!item.missed&&item.state!=='expired') {
            try {
              await this.recordSettledLifeReceipt?.(id,{
                root:item.reminderId,
                kind:'reminder',
                receiptId:item.messageId,
                at:clockRaw.now,
                sourceIds:item.sourceMessageId?[item.sourceMessageId]:[],
              });
            } catch {}
          }
          if(native)await this.syncNativeReminder('reconciled',{reminderId:item.reminderId,generation:item.generation},signal).catch(()=>{});
          if(shouldNotify)await this.deliverNotifications(id,{alertMessageId:item.messageId});
          this.contextTrace.emit('reminder',id,{reminderStage:item.missed?'expired':'reconciled',alarmMode:item.alarmMode,
            exactAllowed:item.exactAllowed,latenessMs:Math.max(0,(item.firedAtUtc??clockRaw.now)-item.dueAtUtc)});
          reconciled++;
        }
        return {reconciled};
      } finally {this.armReminderTimer();}
    });
  },
};
