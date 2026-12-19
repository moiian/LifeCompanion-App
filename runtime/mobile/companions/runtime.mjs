import { installCircle, startCircleWorker } from '../circle/service.mjs';
import { traceFailureCode, fitPlannerSnapshot, pressureThreshold, jsonEstimate } from './context-budget.mjs';
import { createContextTrace, installPlannerAdmission, createFinalAdmissionGuard, historyBudget, smallWindowControls, summaryReasoningEffort, requestStats, hardPressure, chatReplyReceipt, replyImageIds, requiredReplyImageIds, unifiedInputBudget, textEstimate, plannerContextText, compactionErrorCode, replyVisualCapability } from './context-pressure.mjs';
import { companionReplyText, parseReplyBubbles } from './reply-text.mjs';
import { inputBatchDelay } from './input-timing.mjs';
import { buildProactiveContext,proactiveDecisionPrompt,parseProactiveDecision,proactiveNextCheckAt } from './proactive-policy.mjs';
import { CompanionReminders } from './reminders.mjs';
import { parseExplicitAppointment } from './scheduled-persona.mjs';
import { scheduledAppointmentMethods } from './scheduled-persona-runtime.mjs';
import { lifeFeedbackInstruction, lifeFeedbackReplyRequirements } from '../life/feedback-prompts.mjs';
import { CognitionScheduler } from './cognition-scheduler.mjs';
import { CompanionAffectStore, buildLifeFence } from './affect-store.mjs';
import { narrowAppraisal, formatAffectPrompt, ALLOWED_TRAIT_KEYS, GROWTH_LIMITS } from './affect-engine.mjs';
import { buildPersonaObservation, queryPersonaChanges, queryPersonaTimeline, moodSemanticKey } from './affect-observe.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage,createAssistantMessage } from '@deepseek-ai/dsh-llm';
import { applyWebSearchTool,applyWebFetchTool } from '@deepseek-ai/dsh-tool-web';
import { CompanionMemory } from './memory.mjs';
import { CompanionMemorySpaces } from './memory-spaces.mjs';
import { consumeCompanionMemoryAuthorization } from './memory-management.mjs';
import { CompanionLearning } from './learning.mjs';
import { installCompanionMaintenance } from './maintenance-runtime.mjs';
import { OnlineStickerService } from './online-stickers.mjs';
import { stickerCatalog,stickerContext,readSharedAttachment,replyAttachment } from './media.mjs';
import { prepareReply,publishReply } from './delivery.mjs';
import { localizedProfile, profileName } from './profiles.mjs';
import { dialoguePrompts } from './dialogue-prompts.mjs';
import { buildDynamicPrompt,buildPlannerPrompt,buildReplyerRequest,buildWaitReminder,renderMaiBotPrompt,replyToolDescriptions } from './maibot-prompts.mjs';
import { selectExpressions } from './maibot-expression.mjs';
import { isQuietTime, localTimeContext, withoutSources, sharedContext } from './dialogue.mjs';
import { resolveMobileLocale } from '../locale.mjs';
import { translateBackendText } from '../backend-i18n.mjs';
import { assertUserCreate } from '../task-ownership.mjs';
import { MOBILE_PROMPT_SECTION, COMPANION_PROMPT_SECTION } from '../prompt.mjs';

export const COMPANION_TOOLS = new Set(['web_search','web_fetch','companion_reply','companion_wait',
  'companion_quiet','companion_work','companion_recall','companion_remember','companion_forget','companion_attachment',
  'companion_life_requirements','companion_life_query','companion_reminder_set','companion_reminder_cancel','companion_reminder_list',
  'companion_stickers','companion_emoji','companion_sticker_search','companion_sticker_download']);
const LIFE_CHECK_IN_TOOLS=new Set(['companion_reply','companion_quiet','companion_recall','companion_stickers']);
const CHAT_ONLY_TOOLS=new Set(['companion_wait','companion_quiet','companion_work','companion_stickers','companion_emoji',
  'companion_life_requirements','companion_life_query','companion_reminder_set','companion_reminder_cancel','companion_reminder_list',
  'companion_sticker_search','companion_sticker_download']);
const legacyStepError=error=>error?.name==='SessionPersistenceCorruptionError'
  &&error.cause?.name==='SessionFormatError'
  &&error.cause.message==='system/message does not match an open turn and step';
const executionObservers=['cancel','markRead','syncReadNotifications','deliverNotifications'];
function explicitUserPrompt(record) {
  if(!record||record.role!=='user'||record.contextExcluded)return false;
  if(record.attachments?.length||record.voice)return true;
  const text=String(record.text??record.transcript??'').trim();
  if(!text)return false;
  if(/[?？]/u.test(text))return true;
  if(/(?:吗|么|呢|什么|怎么|怎样|为什么|为何|多少|几个|哪里|哪儿|哪个|谁|能否|能不能|可以吗|好不好|行不行|是不是|有没有|帮我|帮忙|告诉我|解释一下|查一下|看看|提醒我)/u.test(text))return true;
  if(/^(?:请|麻烦)/u.test(text))return true;
  if(/\b(?:what|how|why|when|where|who|which|can you|could you|would you|will you|do you|did you|is it|are you|tell me|help me|explain|please|show me|check|remind me)\b/iu.test(text))return true;
  return false;
}
function plannerEmittedSilentText(agent, turn) {
  const events=agent?.session?.snapshotEvents?.();
  if(!Array.isArray(events)||!events.length)return false;
  let lastAssistant=null;
  for(let i=events.length-1;i>=0;i--) {
    const ev=events[i];
    if(turn!==undefined&&ev.data?.turn!==undefined&&ev.data.turn!==turn) {
      if(ev.type==='turn/start'||ev.type==='turn/end')break;
      continue;
    }
    if(ev.type==='assistant/message'){lastAssistant=ev;break;}
  }
  if(!lastAssistant)return false;
  const msg=agent.session.deriveEventMessage?.(lastAssistant)??lastAssistant.data?.message??lastAssistant.data;
  const content=Array.isArray(msg?.content)?msg.content:[];
  const hasToolCall=content.some(b=>b?.type==='tool-call');
  const hasText=content.some(b=>b?.type==='text'&&typeof b.text==='string'&&b.text.trim().length>0);
  return hasText&&!hasToolCall;
}
// Describe objects to the model only. Tool execution keeps permissive JSON
// so a bad optional proposal cannot invalidate a valid delivery.
export function replyParameters(parameters,locale) {
  const descriptions=replyToolDescriptions(locale),schema=structuredClone(parameters);
  const result=schema.properties??schema;
  const string={type:'string'},sourceIds={type:'array',items:string};
  const scores=names=>({type:'object',properties:Object.fromEntries(names.split(' ').map(k=>[k,{type:'number'}]))});
  if(result.appraisal)result.appraisal={type:'object',properties:{sourceIds,
    addressedToPersona:{type:'boolean'},quotedOrFictional:{type:'boolean'},
    cues:scores('praise warmth blameSelf unfairness loss worry bashful'),relation:scores('affection intimacy trust')}};
  for(const [key,schema] of Object.entries(result))if(descriptions[key])schema.description=descriptions[key];
  for(const [key,schema] of Object.entries(result.expression_intent?.properties??{}))schema.description=descriptions[key];
  if(result.attach_pic) {
    result.attach_pic.items.properties.msg_id.description=descriptions.picture_msg_id;
    result.attach_pic.items.properties.index.description=descriptions.picture_index;
  }
  return schema;
}
const fail = code => { throw Object.assign(new Error(code), {code}); };
const textBlocks = value => (value ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
const message = text => createUserMessage({content:[{type:'text',text}],source:{kind:'user'}});
const jsonOutput = {schema:{type:'json'},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]};
const isAborted=reason=>['aborted','cancelled'].includes(reason?.kind);
const memorySourceIds=(id,records)=>records.flatMap(record=>[
  'memory:'+record.recordId,'memory:'+record.recordId+':'+record.revisionId,
  ...(record.sourceRefs??[]).filter(source=>source.startsWith('im:'+id+':')).map(source=>source.slice(('im:'+id+':').length)),
]);

export class CompanionRuntime {
  get lifeCheckInSupported(){return true;}
  constructor({ctx,store,directory,stickerLibrary,onlineStickers,options = {},notify = () => {}}) {
    this.ctx = ctx; this.store = store; this.directory = directory; this.notify = notify; this.stickerLibrary=stickerLibrary;
    this.onlineStickers=onlineStickers??(stickerLibrary?new OnlineStickerService({library:stickerLibrary}):undefined);
    this.options = {historyMessages:80,learningMessages:6,
      proactiveIntervalMs:1800000,proactiveIdleMs:900000,...options};
    this.owners = new Map(); this.live = new Map(); this.memories = new Map(); this.states = new Map();
    this.listeners = new Set(); this.activityListeners = new Set(); this.handles = new Map(); this.routes = new WeakMap(); this.closed = false;
    this.lifetime=new AbortController();this.background=new Set();this.decorated=new WeakSet();
    this.restrictedAgents=new Map();
    this.memoryManagement=new Set();
    this.notificationDeliveries=new Map();
    this.workspaceStarts=new Map();this.instanceStarts=new Map();
    this.contextSources=new Map();this.learningSignals=new Map();this.learningRoutes=new Map();this.learningPending=new Set();this.turnMemories=new Map();this.turnProfiles=new Map();this.plannerRevisions=new WeakMap();
    this.reminderTimer=null;
    this.scheduledPersonaGenerating=0;
    this.epochNeeded=new Map();this.epochRotating=new Set();
    this.scheduler=new CognitionScheduler({now:()=>Date.now()});
    this.affectStore=null;
    this.contextTrace=createContextTrace();
    const journalProxy={
      get:(...args)=>this.affectStore?.journalAdapter().get(...args)??null,
      save:(...args)=>this.affectStore?.journalAdapter().save(...args),
      delete:(...args)=>this.affectStore?.journalAdapter().delete(...args),
      clear:(...args)=>this.affectStore?.journalAdapter().clear(...args),
    };
    this.learner=new CompanionLearning({store,memoryFor:id=>this.memory(id),
      generate:(profile,system,input,options)=>this.generate(profile,system,input,{...options,kind:options?.kind??'memory-learning'}),
      getProfile:id=>this.profileForUse(id,{requireModel:false}),
      getLearningWindow:async(profile,signal)=>{
        try {
          const resolved=profile?.model?profile:await this.profileForUse(profile?.id,{requireModel:false});
          const model=resolved?.model;
          if(!model||typeof this.ctx.llm?.resolveModelInfo!=='function')return 16384;
          const info=await this.ctx.llm.resolveModelInfo(model.provider,model.model,signal);
          return info?.context?.contextWindow??16384;
        } catch { return 16384; }
      },
      getLocale:()=>this.locale(),getStickers:()=>this.catalog(),journal:journalProxy,
      options:{learningUserMessages:this.options.learningMessages,factLearningUserMessages:this.options.factLearningMessages??1}});
    this.maintenance=installCompanionMaintenance(this);
  }
  traceLifeCheckIn({stage,reason,count}={}) {
    this.contextTrace.emit('life-check-in',undefined,{lifeStage:stage,lifeReason:reason,lifeCount:count});
  }
  locale() { return resolveMobileLocale(this.ctx); }
  copy() { return dialoguePrompts[this.locale()]; }
  emit(companionId,kind='message',extra=null) {
    const event={...(extra&&typeof extra==='object'?extra:{}),companionId,kind,...(companionId?{status:this.status(companionId)}:{})};
    if(companionId)this.state(companionId).publishedExecution=JSON.stringify(event.status.execution);
    for (const listener of this.listeners) listener(event);
  }
  executionChanged(id) {
    const state=id?this.states.get(id):undefined;
    if(!state||this.closed||state.publishedExecution===undefined)return;
    if(state.publishedExecution!==JSON.stringify(this.execution(id)))this.emit(id,'status');
  }
  status(id) {
    const state=this.state(id);
    return {phase:state.phase,...(state.error?{error:this.copy().generationFailed}:{}),chatExecution:this.chatExecution(id),execution:this.execution(id)};
  }
  execution(id) {
    const state=this.state(id);
    return {quiescent:this.chatExecution(id).quiescent&&!state.stopPending&&!state.stopUnconfirmed
      &&!state.workTasks.size&&!state.workIdleObservers.size&&!this.maintenance.active(id,executionObservers).length,
    cancelRequested:state.chatCancelRequested};
  }
  activity() {
    return {busy:!this.closed&&(this.maintenance?.active().length>0||[...this.states.values()].some(state=>
      state.pending.length||state.workTasks.size||state.chatWaitScheduled||state.chatRecoveryScheduled||state.stopPending||state.stopUnconfirmed)
      ||[...this.live.values()].some(agent=>agent.status==='running'))};
  }
  activityChanged() { for(const listener of this.activityListeners)listener(this.activity()); }
  subscribeActivity(listener) { this.activityListeners.add(listener);return ()=>this.activityListeners.delete(listener); }
  hasBusyForegroundChat() {
    for(const [otherId,live] of this.states??[]) {
      if(live.pending?.length||live.dispatching||live.chatOperations?.size||live.phase==='thinking'||live.phase==='typing')return true;
      const agent=this.live?.get(otherId);
      if(agent&&agent.status==='running')return true;
    }
    return false;
  }
  scheduleIdleEdges(id) {
    if(this.closed)return;
    queueMicrotask(()=>{
      if(this.closed)return;
      this.lifeCheckIn?.onRuntimeIdle?.();
      if(!this.hasBusyForegroundChat())for(const [target,live] of this.states) {
        if(live.dynamicPending)this.flushDynamic(target);
      }
      if(!this.learningPending?.size||this.hasBusyForegroundChat())return;
      const targetId=id&&this.learningPending.has(id)?id:this.learningPending.values().next().value;
      if(!targetId)return;
      const state=this.state(targetId);
      if(state.learningPromise||state.stopPending||state.chatCancelRequested||!this.chatExecution(targetId).quiescent)return;
      const task=this.learn(targetId);this.background.add(task);
      task.catch(error=>{if(!this.closed)this.ctx.logger.warn('COMPANION_LEARNING_FAILED: '+(error.code||error.message));})
        .finally(()=>this.background.delete(task));
    });
  }
  observeWorkIdle(id,agent) {
    const state=this.state(id);
    if(state.workIdleObservers.has(agent))return;
    if(typeof agent.whenIdle!=='function'){state.stopUnconfirmed=true;this.activityChanged();return;}
    const finish=this.maintenance.begin('work-idle',id);
    const pending=Promise.resolve().then(async()=>{
      try {await agent.whenIdle();}
      catch(error) {state.stopUnconfirmed=true;this.ctx.logger.warn('COMPANION_STOP_UNCONFIRMED: '+(error.code||error.name));}
      finally {state.workIdleObservers.delete(agent);finish();if(!this.closed){this.emit(id,'status');this.scheduleIdleEdges(id);}}
    });
    state.workIdleObservers.set(agent,pending);this.background.add(pending);
    pending.finally(()=>this.background.delete(pending));
  }
  chatExecution(id) {
    const state=this.state(id),agents=new Set([this.live.get(id)].filter(Boolean));
    for(const owner of this.owners.values())if(owner.companionId===id&&owner.kind==='chat') {
      const agent=this.ctx.agents.get(owner.sessionId);if(agent)agents.add(agent);
    }
    // This confirms only the companion chat, not its independent work tasks or
    // background memory learning. An aborted signal alone is never settlement.
    return {quiescent:!state.chatOperations.size&&!state.pending.length&&!state.chatWaitScheduled&&!state.chatRecoveryScheduled
      &&!state.chatStopUnconfirmed&&[...agents].every(agent=>agent.status==='idle'&&state.chatObservedIdle.has(agent)),
    cancelRequested:state.chatCancelRequested};
  }
  beginChat(id) {
    this.circleCognition?.preempt();
    this.lifeCheckIn?.giftAi?.preempt();
    const state=this.state(id),operation={};state.chatOperations.add(operation);
    const settled=this.maintenance.begin('chat',id);
    return ()=>{
      state.chatOperations.delete(operation);
      settled();
      if(!this.closed&&this.chatExecution(id).quiescent){this.emit(id,'status');this.scheduleIdleEdges(id);}
    };
  }
  observeChatIdle(id,agent) {
    const state=this.state(id);
    if(state.chatIdleObservers.has(agent))return;
    state.chatObservedIdle.delete(agent);
    // Public status also reports idle during maintenance. Only whenIdle proves
    // the current driver and its replacement/maintenance activity have drained.
    if(typeof agent.whenIdle!=='function'){state.chatStopUnconfirmed=true;return;}
    const finish=this.beginChat(id);
    const pending=Promise.resolve().then(async()=>{
      try {await agent.whenIdle();state.chatObservedIdle.add(agent);}
      catch(error) {
        state.chatStopUnconfirmed=true;
        this.ctx.logger.warn('COMPANION_STOP_UNCONFIRMED: '+(error.code||error.name));
      } finally {state.chatIdleObservers.delete(agent);finish();}
    });
    state.chatIdleObservers.set(agent,pending);this.background.add(pending);
    pending.finally(()=>this.background.delete(pending));
  }
  async clock(signal=this.lifetime.signal) {
    const current=this.options.getClock?await this.options.getClock(signal):{now:Date.now(),timeZone:(await this.store.getSettings()).timeZone};
    return localTimeContext(new Date(current.now),current.timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone);
  }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  state(id) {
    if (!this.states.has(id)) this.states.set(id,{phase:'idle',revision:0,pending:[],admitted:new Set(),inboxBatches:new Map(),delivered:0,
      steeredIds:new Set(),quietSources:new Set(),handledSources:new Set(),publishingDraftId:null,publishAbort:null,
      chatOperations:new Set(),chatObservedIdle:new WeakSet(),chatIdleObservers:new Map(),chatCancelRequested:false,chatCancelRevision:0,
      workTasks:new Map(),workIdleObservers:new Map(),workReplyAborts:new Map(),stopPending:false,stopUnconfirmed:false});
    return this.states.get(id);
  }
  ownsSession(id) { return this.owners.has(String(id)); }
  isRestrictedAgent(agent) { return !!agent && this.ownsSession(agent.id) && this.decorated.has(agent); }
  isRestrictedSession(id) { return this.isRestrictedAgent(this.restrictedAgents.get(String(id))); }
  async initialize() {
    this.memorySpaces=await CompanionMemorySpaces.open({directory:this.directory});
    this.reminders=CompanionReminders.open({directory:this.directory});
    this.affectStore=CompanionAffectStore.open({directory:this.directory});
    if((await this.memorySpaces.list()).some(meta=>meta.cloudRestorePending)) {
      const {recoverCloudRestores}=await import('../memory-sync/snapshot.mjs');
      await recoverCloudRestores(this);
    }
    if(this.options.circleHome)await installCircle(this,this.options.circleHome);
    await this.recoverMemoryManagement();
    const profiles=await this.store.profiles(),managed=new Set(profiles.map(profile=>profile.workspaceId).filter(Boolean));
    if(!this.ctx.workspaceRegistry.list().some(workspace=>!managed.has(workspace.id))) {
      const path=this.ctx.workingDirectory.defaultDirectory,title=translateBackendText('默认空间',this.locale());
      await mkdir(path,{recursive:true});
      let created=false;
      const workspace=await this.ctx.workspaceRegistry.initializeDefault(()=>{created=true;return path;});
      if(!workspace||managed.has(workspace.id))await this.ctx.workspaceRegistry.create(path,title);
      else if(created)await workspace.setTitle(title);
    }
    for (const profile of profiles) {
      if(this.memoryManagement.has(profile.id))continue;
      if(profile.workspaceId||!profile.id.startsWith('companion-'))await this.prepareWorkspace(profile.id);
      for (const owner of await this.store.listSessions(profile.id)) this.owners.set(owner.sessionId,owner);
    }
    this.installOwnership();
    this.finalAdmissionGuard=createFinalAdmissionGuard({ctx:this.ctx,getAgent:id=>this.restrictedAgents.get(id),trace:this.contextTrace});
    const existingFinal=this.ctx?.get?.('droyFinalAdmission');
    if(existingFinal&&typeof existingFinal==='object'&&existingFinal._droyDelegate) {
      existingFinal.current=this.finalAdmissionGuard;
      this._finalAdmissionDelegate=existingFinal;
    } else if(typeof this.ctx?.provide==='function') {
      const delegate={_droyDelegate:true,current:this.finalAdmissionGuard,admit:(...args)=>delegate.current?.admit?.(...args)};
      this._finalAdmissionDelegate=delegate;
      this.ctx.provide('droyFinalAdmission',delegate);
    } else if(this.ctx&&typeof this.ctx==='object'&&!Object.isFrozen(this.ctx)) {
      this._previousFinalAdmission=this.ctx.droyFinalAdmission;
      this.ctx.droyFinalAdmission=this.finalAdmissionGuard;
    }
    this.plannerAdmission=installPlannerAdmission(this.ctx,id=>this.restrictedAgents.get(id),this.contextTrace,{
      scheduler:this.scheduler,
      getLocale:()=>this.locale(),
      onEpochNeeded:(agent,meta)=>this.markEpochNeeded(agent,meta),
    });
    this.ctx.on('agent/created',async ({agent}) => {
      return this.maintenance.run('agent-created',async()=>{
        const owner = this.owners.get(agent.id) ?? await this.store.sessionOwner(agent.id);
        if (owner) {
          this.owners.set(agent.id,owner);await this.decorate(agent,owner);
          if(owner.kind==='chat')this.observeChatIdle(owner.companionId,agent);
        }
      });
    });
    this.ctx.on('agent/status',({agent,status}) => {
      if (this.ownsSession(agent.id)) {
        this.maintenance.changed();
        const owner = this.owners.get(agent.id);
        if (owner.kind === 'chat') {
          if(status==='running'){this.state(owner.companionId).phase='thinking';this.observeChatIdle(owner.companionId,agent);}
          this.emit(owner.companionId,'status');
        } else if(status==='running')this.observeWorkIdle(owner.companionId,agent);
        this.activityChanged();
      }
    });
    this.ctx.on('session/event',(session,event) => {
      if(!this.ownsSession(session.id))return;
      if(this.contextTrace.enabled()&&['compaction/start','compaction/end'].includes(event.type)) {
        const agent=this.restrictedAgents.get(session.id);
        this.contextTrace.emit(event.type,session.id,{nativeEstimate:agent?.ctx.get('tokenMeter')?.measure(session).totalTokens,
          ...(event.data.error?{error:compactionErrorCode(event.data.error)}:{})});
      }
      if(event.type!=='turn/end')return;
      this.finishTurn(this.owners.get(session.id),event).catch(error=>this.report(this.owners.get(session.id).companionId,error));
    });
    return this;
  }
  async start() {
    if(this.started||this.closed)return;this.started=true;
    await this.reconcileReminders(this.lifetime.signal,true).catch(error=>{if(!this.closed)this.ctx.logger.warn('COMPANION_REMINDER_RECONCILE_FAILED: '+(error.code||error.name));});
    for(const profile of await this.store.profiles())if(!this.memoryManagement.has(profile.id))await this.startInstance(profile.id);
    this.armReminderTimer();
    startCircleWorker(this);
    for(const {id} of await this.store.profiles())this.queueDynamic(id,'startup');
  }
  prepareWorkspace(id) {
    if(this.workspaceStarts.has(id))return this.workspaceStarts.get(id);
    const opening=(async()=>{
      const profile=await this.store.getProfile(id),path=join(this.directory,id,'work');
      let workspace=profile.workspaceId?this.ctx.workspaceRegistry.get(profile.workspaceId):null;
      if(profile.workspaceId&&!workspace)fail('COMPANION_WORKSPACE_NOT_FOUND');
      await mkdir(path,{recursive:true});await mkdir(join(this.directory,id,'chat'),{recursive:true});
      if(!workspace) {
        workspace=await this.ctx.workspaceRegistry.create(path,profileName(profile,this.locale()));
        await this.store.updateProfile(id,{workspaceId:workspace.id});
      }
      return workspace.id;
    })();
    this.workspaceStarts.set(id,opening);
    opening.catch(()=>this.workspaceStarts.delete(id));
    return opening;
  }
  startInstance(id) {
    if(this.closed)return Promise.resolve();
    if(this.instanceStarts.has(id))return this.instanceStarts.get(id);
    const state=this.state(id),cancelRevision=state.chatCancelRevision;
    const starting=(async()=>{
      const profile=await this.store.getProfile(id);
      const saved=await this.store.getState(id);
      this.contextTrace?.emit('restore',profile.chatSessionId??id,{pending:saved.pendingMessageIds?.length??0,recovery:!!saved.chatNeedsReset||!!saved.replyDraft});
      if(state.chatCancelRevision!==cancelRevision||state.stopPending)return;
      const recoveringWait=saved.waitingUntil&&saved.pendingIntent?.kind==='wait'&&!saved.replyDraft;
      if((saved.chatNeedsReset&&!recoveringWait)||saved.replyDraft)await this.store.updateProfile(id,{chatSessionId:null});
      state.pending=await this.activePending(id,[...(saved.pendingMessageIds??[]),...(await this.store.pendingMessages(id)).map(item=>item.id)]);
      if(state.chatCancelRevision!==cancelRevision||state.stopPending){state.pending=[];return;}
      for(const message of state.pending)state.admitted.add(message.id);
      await this.store.updateState(id,{pendingMessageIds:state.pending.map(item=>item.id)});
      if(state.chatCancelRevision!==cancelRevision||state.stopPending)return;
      const covered=new Set(saved.replyDraft?.sourceMessageIds??[]);
      const partial=await this.hasPublishedPart(id,saved.replyDraft);
      if(recoveringWait) {
        state.phase='waiting';this.scheduleWait(id,saved);
      } else if((saved.replyDraft?.sourceMessageIds?.length||saved.replyDraft?.proactive)&&(partial||state.pending.every(item=>covered.has(item.id)))) {
        state.chatRecoveryScheduled=true;
        state.timer=this.maintenance.recovery('chat:'+id,Date.now()+(this.options.debounceMs??0),()=>{state.chatRecoveryScheduled=false;return this.recoverReply(id).catch(error=>this.report(id,error));});
      } else {
        if(saved.replyDraft)await this.store.updateState(id,{replyDraft:null});
        if(state.pending.length)state.timer=this.maintenance.recovery('chat:'+id,Date.now()+(this.options.debounceMs??0),()=>this.flush(id).catch(error=>this.report(id,error)));
        else this.scheduleWait(id,saved);
      }
      this.scheduleProactive(id,saved.proactiveNextAt);
      state.workRecoveryTimers??=new Set();
      for(const owner of await this.store.listSessions(id,{kind:'work'})) {
        const taskMessage=await this.store.getMessage(id,owner.taskId);
        if(state.chatCancelRevision!==cancelRevision||state.stopPending)break;
        if(!taskMessage?.contextExcluded&&['running','queued','cancelling'].includes(taskMessage?.task?.state)) {
          state.workTasks.set(owner.taskId,owner.sessionId);
          const timer=this.maintenance.recovery('work:'+owner.sessionId,Date.now()+(this.options.debounceMs??0),()=>{
            state.workRecoveryTimers.delete(timer);
            const operation=this.resumeWork(owner);this.background.add(operation);
            operation.catch(error=>this.report(id,error)).finally(()=>this.background.delete(operation));
            return operation;
          },{unref:true});if(timer)state.workRecoveryTimers.add(timer);
        }
      }
      const read=await this.store.notificationReadState(id);
      if(read.throughSequence>0)await this.syncReadNotifications(id,read);
      await this.deliverNotifications(id);
    })();
    this.instanceStarts.set(id,starting);
    starting.catch(()=>this.instanceStarts.delete(id));
    return starting;
  }
  installOwnership() {
    const controller = this.ctx.sessionController;
    const originals = {};
    const workingDirectory=this.ctx.get('workingDirectory'),ensure=workingDirectory?.ensure;
    if(ensure) {
      const runtime=this;
      workingDirectory.ensure=function(agent,signal) {
        if(!runtime.isRestrictedAgent(agent))return ensure.call(this,agent,signal);
        signal?.throwIfAborted();
        // The product already created this private directory. Reading its
        // session metadata must not start the Root filesystem executor.
        return Promise.resolve(this.get(agent.session));
      };
    }
    for (const name of ['create','prompt','fork','selectModel','rename','cancel','updateQueue']) {
      originals[name] = controller[name];
      if (typeof originals[name] !== 'function') continue;
      const runtime = this;
      const wrapped = async function(request,...args) {
        if(runtime.ctx.get('droyLifecycle')?.stopping)fail('DROY_STOPPING');
        if (name === 'create') {
          await assertUserCreate(runtime.ctx,request,runtime);
        } else if (runtime.ownsSession(request.sessionId)) fail('COMPANION_SESSION_MANAGED');
        if(runtime.ctx.get('droyLifecycle')?.stopping)fail('DROY_STOPPING');
        return originals[name].call(this,request,...args);
      };
      controller[name] = wrapped;
    }
    this.restoreController = () => {
      for (const [name,original] of Object.entries(originals)) if (original) controller[name] = original;
      if(ensure)workingDirectory.ensure=ensure;
    };
  }
  async memory(id) {
    if(this.closed)fail('COMPANION_CLOSED');
    if(this.memoryManagement.has(id))fail('COMPANION_MEMORY_MANAGEMENT_IN_PROGRESS');
    const profile=await this.store.getProfile(id);
    if(this.memoryManagement.has(id))fail('COMPANION_MEMORY_MANAGEMENT_IN_PROGRESS');
    if(this.closed)fail('COMPANION_CLOSED');
    if (!this.memories.has(id)) {
      const opening = CompanionMemory.open({directory:this.directory,companionId:id,profile,
        spaces:this.memorySpaces,embed:this.options.embed,validateSources:async(sources,binding)=>{
          const saved=await this.store.getState(id),boundary=Math.max(Number((binding.sourceCaptureBoundary??'seq:0').slice(4)),Number((saved.forgottenThrough??'seq:0').slice(4)));
          for(const source of sources) {
            if(!source.startsWith('im:'+id+':'))continue;
            const messageId=source.slice(('im:'+id+':').length),cursor=await this.store.getMessageCursor(id,messageId);
            if(!cursor||Number(cursor.slice(4))<=boundary||(saved.forgottenMessageIds??[]).includes(messageId))fail('MEMORY_SOURCE_FORGOTTEN');
          }
        }});
      this.memories.set(id,opening);
      opening.catch(()=>this.memories.delete(id));
    }
    return this.memories.get(id);
  }
  async identityForAgent(agent) {
    const owner = this.owners.get(agent.id);
    if (!owner) return null;
    const profile=localizedProfile(await this.store.getProfile(owner.companionId),this.locale());
    return {...profile,displayName:profile.name,appearanceId:profile.templateId??profile.id};
  }
  async profileForUse(id,{requireModel=true}={}) {
    const saved=await this.store.getProfile(id),profile={...saved,name:profileName(saved,this.locale())};
    const model=profile.model??this.ctx.agentDefaultModel?.currentSelection();
    if(!model&&!requireModel)return profile;
    if(!model?.provider?.trim()||!model?.model?.trim())fail('COMPANION_MODEL_REQUIRED');
    return {...profile,model:structuredClone(model)};
  }
  async contextBudget(id,signal) {
    if(typeof this.ctx.llm?.resolveModelInfo!=='function')return undefined;
    const profile=await this.profileForUse(id,{requireModel:false}),model=profile.model;
    if(!model)return undefined;
    const info=await this.ctx.llm.resolveModelInfo(model.provider,model.model,signal);
    return historyBudget(info?.context?.contextWindow,model.maxTokens??info?.defaultMaxTokens??2048);
  }
  prepareCompanionCall(model,signal,kind,summaryAttempt=0,learningMaxTokens) {
    return this.ctx.llm.prepareCall(model,signal,(controls,info)=>{
      const adjusted=smallWindowControls(controls,info,kind,summaryAttempt);
      if(kind==='memory-learning'||kind==='persona-dynamic'||kind==='circle-cognition'||kind==='life-achievement-claim') {
        const window=info?.context?.contextWindow;
        const cap=Number.isSafeInteger(learningMaxTokens)&&learningMaxTokens>0
          ?(Number.isSafeInteger(window)&&window>0?Math.min(learningMaxTokens,Math.floor(window/4)):learningMaxTokens)
          :undefined;
        const reasoning=summaryReasoningEffort(info);
        const next={...adjusted};
        if(cap!==undefined)next.maxTokens=Math.min(next.maxTokens??cap,cap);
        if(reasoning)next.reasoningEffort=reasoning;
        return next;
      }
      return adjusted;
    });
  }
  preemptBackgroundLearning(targetModel) {
    for(const [otherId,controller] of [...this.learningSignals]) {
      const route=this.learningRoutes.get(otherId);
      const sameBackend=!targetModel?.provider||!route?.provider||route.provider===targetModel.provider;
      if(!sameBackend)continue;
      if(!controller.signal.aborted) {
        this.learningPending.add(otherId);
        controller.abort('foreground_chat');
        this.contextTrace.emit('learning-yield',otherId,{kind:'memory-learning',finish:'yielded'});
      }
    }
  }
  affectConfig(profile) {
    const enabled=profile?.settings?.affectEnabled!==false;
    const mode=!enabled?'off':(profile?.settings?.affectMode??this.options.affectMode??'appraisal');
    return {enabled:enabled&&mode!=='off',mode};
  }
  async context(id,owner,signal=this.lifetime.signal,historyLimit,{hard=false,forPlanner=false,targetIds=[]}={}) {
    const profile = await this.store.getProfile(id),budget=await this.contextBudget(id,signal);
    const maxContextTokens=historyLimit===undefined?budget:Math.min(budget??historyLimit,historyLimit);
    const page=owner?.kind==='work'
      ? await this.learner.contextMessages(id,{signal,maxContextTokens,protectedIds:this.state(id).inFlightIds})
      : await this.learner.projectTailContext(id,{signal,maxContextTokens,protectedIds:this.state(id).inFlightIds,
        targetIds,maxRawPages:hard?2:3,bridgeTokenCap:hard?256:512});
    const state=page.state;
    const excluded = new Set(state.forgottenMessageIds ?? []);
    const messages = page.messages.filter(item=>!excluded.has(item.id) && item.status !== 'failed');
    const explicitTargets = (page.explicitTargets ?? []).filter(item=>!excluded.has(item.id) && item.status !== 'failed');
    const memoryKey=owner?.sessionId??id,revision=this.state(id).revision+':'+(state.memoryRevision??0);
    let recalled=this.turnMemories.get(memoryKey);
    if(recalled?.revision!==revision) {
      recalled={revision,items:[]};this.turnMemories.set(memoryKey,recalled);
      // Upstream heuristic recall is opt-in. Explicit query_memory results
      // remain shared by Planner and Replyer throughout this logical turn.
      if(profile.settings.memoryEnabled&&this.options.maibot?.heuristicMemory)
        recalled.items=(await this.learner.recall(id,messages,{signal})).items.slice(0,12);
    }
    const memories={items:profile.settings.memoryEnabled?recalled.items.slice(0,12):[]};
    const [clock,userProfile]=await Promise.all([this.clock(signal),this.store.getUserProfile()]);
    const nowMs=Date.parse(clock.currentTime);
    const {enabled:affectEnabled}=this.affectConfig(profile);
    let affect=null;
    if(affectEnabled&&this.affectStore) {
      const read=this.affectStore.readState(id,{now:Number.isFinite(nowMs)?nowMs:Date.now(),profile,
        memoryRevision:state.memoryRevision??0,personaRevision:profile.personaRevision??1});
      if(!read.dirty)affect=this.circleRelations?.overlay(id,read.state,nowMs)??read.state;
    }
    const shared=sharedContext(state,memories,messages,this.locale(),this.catalog(),{
      includeExpressions:!forPlanner,
      affect,
      coverage:page.coverage,
    });
    // Keep identifiers available for forget, but never send raw evidence or
    // unbounded payloads to the planner. Replyer reads the original records.
    if(forPlanner)shared.memories=shared.memories.map(record=>({
      recordId:record.recordId,revisionId:record.revisionId,
      assertion:record.assertion??record.payload?.assertion,
      text:String(record.payload?.text??record.text??'').slice(0,64),
    }));
    const result={...shared,...clock,
      explicitTargets,
      ...(page.coverage?{coverage:page.coverage}:{}),
      userProfile:{name:userProfile.name,bio:userProfile.bio??''},availableStickers:this.stickers(profile).slice(0,12)};
    if(owner?.kind==='chat'&&!hard&&this.circleCognition&&this.circleMembers().some(p=>p.id===id)){
      const brief=this.circleCognition.briefForChat(id,{budgetTokens:Math.min(250,Math.floor((maxContextTokens??4096)/8))});
      if(brief)result.circleBrief=brief;
    }
    if(page.coverage) {
      this.contextTrace.emit('tail-projection',owner?.sessionId??id,{
        tailRows:page.coverage.tailRows??messages.length,
        tailPages:page.coverage.tailPages??1,
        bridgeTokens:page.coverage.bridgeTokens??0,
        omittedCount:page.coverage.omittedCount??0,
        tailReadOnly:true,
      });
    }
    if(owner) {
      const sourceContext={contextSourceIds:[...new Set([...messages.map(item=>item.id),...explicitTargets.map(item=>item.id),...(this.state(id).proactiveIntent?.sourceIds??[]),
        ...(this.contextSources.get(owner.sessionId)?.contextSourceIds??[]).filter(source=>source.startsWith('memory:')),
        ...memorySourceIds(id,memories.items),
        ...['impressions','expressions','jargon'].flatMap(key=>(result[key]??[]).flatMap(item=>item.sourceIds??[]))])],
        ...(result.summary&&state.summaryCursor?{contextRange:{after:state.forgottenThrough??'seq:0',through:state.summaryCursor}}:{})};
      // A planner recall can inform intent even when the replyer selects
      // different records; retain those memory identities, not all old text.
      this.contextSources.set(owner.sessionId,sourceContext);
      const MAX_SESSION_SOURCE_IDS=200;
      await this.store.updateState(id,current=>{
        const existing=current.sessionSources?.[owner.sessionId]??{};
        const merged=[...new Set([...(existing.messageIds??[]),...sourceContext.contextSourceIds])];
        const truncated=merged.length>MAX_SESSION_SOURCE_IDS||Boolean(existing.broadDependency);
        return {sessionSources:{...current.sessionSources,[owner.sessionId]:{
          messageIds:truncated?merged.slice(-MAX_SESSION_SOURCE_IDS):merged,
          hasSummary:!!result.summary||!!existing.hasSummary,
          ...(truncated?{broadDependency:true}:{}),
        }}};
      });
    }
    return result;
  }
  async generate(profile,system,input,{signal,onDelta,messages,preparedCall,onTruncated,kind='unknown',summaryAttempt=0,learningScope,learningMaxTokens,learningStage,traceMeta,deadline=null,sessionId=profile.chatSessionId ?? 'companion:'+profile.id} = {}) {
    signal=signal?AbortSignal.any([signal,this.lifetime.signal]):this.lifetime.signal;
    signal.throwIfAborted();
    const model=preparedCall?.config??(await this.profileForUse(profile.id)).model;
    signal.throwIfAborted();
    // Resolve once per model request. Later global/profile edits apply to the
    // next request, while this prepared stream keeps its selected route.
    const prepared = preparedCall ?? await this.prepareCompanionCall(model,signal,kind,summaryAttempt,learningMaxTokens);
    const history=messages?.map(item=>item.role==='assistant'
      ?createAssistantMessage({content:item.content,source:{provider:model.provider,model:model.model}})
      :createUserMessage({content:item.content,source:{kind:'user'}}));
    let text = '', completed = false;
    const request={...prepared.config,system,messages:history??[message(typeof input==='string'?input:JSON.stringify(input))],sessionId,signal};
    const window=prepared.context?.contextWindow;
    const stats=requestStats(request,this.ctx.llm.imageRequestPricing?.(request.provider,request.model)),trace=this.contextTrace;
    const learningMeta={...(learningScope?{learningScope}:{}),...(learningStage?{learningStage}:{}),...(learningMaxTokens?{learningBudget:learningMaxTokens}:{})};
    const scheduler=this.scheduler,maintenance=this.maintenance,companionId=profile?.id??null;
    const backendKey=scheduler?scheduler.backendKeyFor(model?.provider,model?.model):(model?.provider??'default');
    const runStream=async()=>{
      const stream=trace.stream(kind,request,{...stats,window,...learningMeta,...traceMeta},async function*(){
        if(hardPressure(window,request.maxTokens,stats.estimatedInput)){
          yield {type:'finish',reason:{kind:'error',failure:{code:'CONTEXT_WINDOW_EXCEEDED',message:'Context admission exceeded'}}};return;
        }
        const finishStream=maintenance?.begin?.('physical-stream',companionId);
        let lease=null;
        try {
          if(scheduler) {
            lease=await scheduler.acquirePhysicalStream({backendKey,kind,companionId,signal,deadline});
            request.signal=AbortSignal.any([signal,lease.controller.signal]);
            request.signal.throwIfAborted();
            if(lease.waitMs>0)trace.emit('lease-wait',sessionId,{kind,leaseWaitMs:lease.waitMs});
            lease.markDispatched();
          }
          const inner=scheduler?scheduler.runWithLease(lease,()=>prepared.stream(request)):prepared.stream(request);
          const iterator=inner[Symbol.asyncIterator]();
          try {
            while(true) {
              const next=await (scheduler?scheduler.runWithLease(lease,()=>iterator.next()):iterator.next());
              request.signal.throwIfAborted();
              if(next.done)break;
              if(next.value.type==='usage')lease?.recordUsage(next.value.usage);
              yield next.value;
            }
          } catch(err) {
            if(lease&&request.signal?.aborted) {
              const drainPromise=Promise.resolve().then(()=>iterator.return?.()).catch(()=>{});
              lease.detachDrain(drainPromise);
              lease=null;
            }
            throw err;
          }
        } finally {
          lease?.release?.();
          finishStream?.();
        }
      });
      for await (const chunk of stream) {
        request.signal.throwIfAborted();
        if (chunk.type === 'text-delta') { text += chunk.text; await onDelta?.(chunk.text); }
        if (chunk.type === 'finish') {
          if(chunk.reason?.kind==='max-tokens'&&onTruncated&&text.trim()){onTruncated();completed=true;continue;}
          if (chunk.reason?.kind !== 'stop') fail(chunk.reason?.kind === 'aborted' ? 'COMPANION_CANCELLED' : chunk.reason?.kind==='max-tokens'?'COMPANION_MODEL_MAX_TOKENS':chunk.reason?.failure?.code==='CONTEXT_WINDOW_EXCEEDED'?'COMPANION_CONTEXT_WINDOW_EXCEEDED':'COMPANION_MODEL_FAILED');
          completed = true;
        }
      }
      if (!completed || !text.trim()) fail('COMPANION_MODEL_FAILED');
      return text;
    };
    if(!scheduler)return runStream();
    return scheduler.withJob({companionId,kind,backendKey,deadline,signal},runStream);
  }
  markEpochNeeded(agent,meta={}) {
    const owner=agent?this.owners.get(agent.id):null;
    if(!owner||owner.kind!=='chat')return;
    this.epochNeeded.set(owner.companionId,{reason:meta.reason??'high_water',at:Date.now(),sessionId:owner.sessionId});
    this.contextTrace.emit('epoch-needed',owner.sessionId,{epochReason:meta.reason??'high_water'});
  }
  async maybeRotateChatEpoch(id,{reason='high_water'}={}) {
    if(this.closed||this.epochRotating.has(id)||this.memoryManagement.has(id)||this.scheduledPersonaGenerating)return false;
    const state=this.state(id);
    if(state.stopPending||state.chatCancelRequested||state.pending.length||state.dispatching||state.inFlightIds?.length||state.phase==='typing'||state.phase==='thinking')return false;
    if(!this.chatExecution(id).quiescent)return false;
    const saved=await this.store.getState(id);
    if(saved.replyDraft||saved.waitingUntil||saved.pendingIntent||saved.pendingMessageIds?.length)return false;
    const profile=await this.profileForUse(id,{requireModel:false}).catch(()=>null);
    if(!profile?.chatSessionId||!profile.workspaceId||!profile.model)return false;
    const oldSessionId=profile.chatSessionId;
    this.epochRotating.add(id);
    const finish=this.beginChat(id);
    try {
      const newSessionId=randomUUID();
      await this.store.registerProvisionalChatSession(id,{sessionId:newSessionId,workspaceId:profile.workspaceId});
      const owner={companionId:id,kind:'chat',taskId:null,workspaceId:profile.workspaceId,sessionId:newSessionId};
      this.owners.set(newSessionId,owner);
      const handle=await this.ctx.agents.create({
        sessionId:newSessionId,
        agentOptions:profile.model,
        meta:{cwd:join(this.directory,id,'chat'),agentPreset:'standard'},
        setup:async(_scope,agent)=>{
          this.owners.set(agent.id,{...owner,sessionId:agent.id});
          await this.decorate(agent,{...owner,sessionId:agent.id});
        },
      });
      const currentState=await this.store.getState(id);
      if(this.closed||state.stopPending||state.chatCancelRequested||state.pending.length||currentState.replyDraft||currentState.waitingUntil||currentState.pendingIntent) {
        await handle.dispose();
        return false;
      }
      const rotated=await this.store.rotateChatBinding(id,{
        expectedOldSessionId:oldSessionId,
        newSessionId:handle.agent.id,
        workspaceId:profile.workspaceId,
        expectedMemoryRevision:saved.memoryRevision??0,
      });
      if(!rotated?.rotated) {
        await handle.dispose();
        return false;
      }
      const oldHandlePromise=this.handles.get(id);
      this.live.set(id,handle.agent);
      this.handles.set(id,Promise.resolve(handle));
      this.observeChatIdle(id,handle.agent);
      this.epochNeeded.delete(id);
      if(oldHandlePromise) {
        try {
          const oldHandle=await oldHandlePromise;
          if(oldHandle&&oldHandle.agent?.id!==handle.agent.id)await oldHandle.dispose();
        } catch {/* old handle already disposed */}
      }
      this.contextTrace.emit('epoch-rotated',handle.agent.id,{epochReason:reason});
      return true;
    } catch(error) {
      this.ctx.logger.warn('COMPANION_EPOCH_ROTATE_FAILED: '+(error?.code||error?.name||'unknown'));
      return false;
    } finally {
      this.epochRotating.delete(id);
      finish();
    }
  }
  async startup(id,stage,operation,existing=false) {
    try {
      const result=await operation();
      this.contextTrace.emit('startup',id,{stage,existing,pending:this.state(id).pending.length});
      return result;
    } catch(error) {
      this.contextTrace.emit('startup',id,{stage,existing,pending:this.state(id).pending.length,
        error:legacyStepError(error)?'LEGACY_STEP':error?.code??error?.name??'unknown'});
      throw error;
    }
  }
  async agent(id,{kind='chat',sessionId,taskId,dispatchInputs} = {}) {
    const finish=kind==='chat'?this.beginChat(id):()=>{};
    try {
    if(this.closed)fail('COMPANION_CLOSED');
    let profile = await this.startup(id,'profile',()=>this.profileForUse(id));
    if (!profile.model) fail('COMPANION_MODEL_REQUIRED');
    const key = kind === 'chat' ? id : sessionId ?? randomUUID();
    if (this.live.has(key)) {
      const agent = this.live.get(key);
      if(kind==='chat')this.observeChatIdle(id,agent);
      return agent;
    }
    if (this.handles.has(key)) return (await this.handles.get(key)).agent;
    const opening = (async () => {
      const revision=this.state(id).chatCancelRevision;
      await this.startup(id,'workspace',()=>this.prepareWorkspace(id));
      profile=await this.startup(id,'profile',()=>this.profileForUse(id));
      if(profile.model.reasoningEffort&&typeof this.ctx.llm.resolveModelInfo==='function'){
        const info=await this.startup(id,'resolve',()=>this.ctx.llm.resolveModelInfo(profile.model.provider,profile.model.model,this.lifetime.signal));
        if(!info.reasoning?.efforts?.some(e=>e.id===profile.model.reasoningEffort))delete profile.model.reasoningEffort;
      }
      const existing = kind === 'chat' ? profile.chatSessionId : this.owners.has(sessionId) ? sessionId : null;
      const owner = {companionId:id,kind,taskId:taskId ?? null,workspaceId:profile.workspaceId};
      const setup = async (_scope,agent) => {
        this.owners.set(agent.id,{...owner,sessionId:agent.id});
        await this.decorate(agent,{...owner,sessionId:agent.id});
      };
      const create=()=>this.startup(id,'create',()=>this.ctx.agents.create({sessionId:sessionId ?? randomUUID(),agentOptions:profile.model,
        meta:{cwd:join(this.directory,id,kind === 'chat' ? 'chat' : 'work'),agentPreset:'standard'},setup}));
      let handle;
      if(!existing)handle=await create();
      else {
        try {
          handle=await this.startup(id,'resume',()=>this.ctx.agents.resume({resumeSessionId:existing,agentOptions:profile.model,setup}),true);
        } catch(error) {
          // Old builds wrote snapshot replacements before step/start. Only
          // rebind a settled chat with a fresh user batch, never replay tools.
          if(!legacyStepError(error)||kind!=='chat'||!dispatchInputs?.length||dispatchInputs.some(m=>m.role!=='user'))throw error;
          const saved=await this.store.getState(id),binding=await this.store.sessionOwner(existing);
          const current=await this.store.getProfile(id),state=this.state(id);
          if(binding?.kind!=='chat'||binding.companionId!==id||binding.workspaceId!==profile.workspaceId||
            current.chatSessionId!==existing||saved.chatNeedsReset||saved.replyDraft||saved.pendingIntent||saved.waitingUntil||
            state.workTasks.size||state.stopPending||state.chatCancelRequested||revision!==state.chatCancelRevision||this.closed)throw error;
          handle=await create();
        }
      }
      try {
        if(this.closed||kind==='chat'&&revision!==this.state(id).chatCancelRevision)fail('COMPANION_CANCELLED');
        await this.startup(id,'bind',()=>this.store.bindSession(id,{sessionId:handle.agent.id,kind,workspaceId:profile.workspaceId,taskId:taskId ?? null}),!!existing);
        if (kind === 'work') await this.ctx.workspaceRegistry.get(profile.workspaceId).attachSession(handle.agent.id);
      } catch(error) {
        if(!existing||handle.agent.id!==existing)this.owners.delete(handle.agent.id);
        await handle.dispose();
        throw error;
      }
      this.live.set(key,handle.agent);
      if(kind==='chat')this.observeChatIdle(id,handle.agent);
      else this.observeWorkIdle(id,handle.agent);
      return handle;
    })();
    this.handles.set(key,opening);
    try { return (await opening).agent; } catch (error) { this.handles.delete(key); throw error; }
    } finally {finish();}
  }
  inboxPendingIds(id,agent) {
    const state=this.state(id),ids=new Set();
    if(!state.inboxBatches?.size)return ids;
    if(!agent?.inbox||typeof agent.inbox.locate!=='function'){state.inboxBatches.clear();return ids;}
    for(const [inboxId,batch] of [...state.inboxBatches]) {
      if(agent.inbox.locate(inboxId)){for(const source of batch)ids.add(source);}
      else state.inboxBatches.delete(inboxId);
    }
    return ids;
  }
  async decorate(agent,owner) {
    if (this.decorated.has(agent)) return;
    // agents.create/resume is the low-level factory: meta.agentPreset is
    // persisted identity, not composition. The API session controller mounts
    // the preset in setup; owned companions bypass that controller.
    const presets=this.ctx.get('agentPresets');
    if(presets&&!presets.composedPreset(agent.ctx))await this.startup(owner.companionId,'mount',()=>presets.mount(agent.ctx,'standard'));
    if(owner.kind==='chat')agent.ctx.on('agent/inbox/claimed',({agent:claimedAgent,message:claimed})=>{
      if(claimedAgent!==agent)return;
      const state=this.state(owner.companionId),batch=state.inboxBatches?.get(claimed?.id);
      if(!batch)return;
      state.inboxBatches.delete(claimed.id);
      state.inFlightIds=[...new Set([...(state.inFlightIds??[]),...batch])];
    });
    agent.ctx.tools.restrict({allow:agent.ctx.tools.schemas().filter(tool=>['web_search','web_fetch'].includes(tool.name)).map(tool=>tool.name)});
    agent.ctx.tools.guard(exec => COMPANION_TOOLS.has(exec.name)&&!(owner.kind==='work'&&CHAT_ONLY_TOOLS.has(exec.name))
      &&(!this.state(owner.companionId).proactiveIntent?.lifeBatchId||LIFE_CHECK_IN_TOOLS.has(exec.name))
      ? undefined : 'COMPANION_TOOL_NOT_ALLOWED');
    if(agent.ctx.get('web')) {
      if(!agent.ctx.tools.get('web_search'))applyWebSearchTool(agent.ctx,8,4,60000,true);
      if(!agent.ctx.tools.get('web_fetch'))applyWebFetchTool(agent.ctx,30000,200000);
    }
    // DSH refreshContext reads registered providers on every request retry;
    // waterfall-only contributions otherwise keep the old accepted snapshot.
    let sharedText='';
    const sharedName='droy:shared-conversation';
    agent.ctx.systemPrompt.context({name:sharedName,order:1000,interpolate:false,text:()=>sharedText});
    agent.ctx.on('system-prompt/assemble',async (_assembly,context,next) => {
      const inputRevision=this.state(owner.companionId).revision;
      const assembly = await next();
      const profile = await this.profileForUse(owner.companionId), locale = this.locale();
      this.turnProfiles.set(owner.sessionId,structuredClone(profile));this.plannerRevisions.set(agent,inputRevision);
      this.routes.set(agent,profile.model);
      assembly.variables = {...assembly.variables,provider:profile.model.provider,model:profile.model.model};
      assembly.sections = assembly.sections.filter(section=>![MOBILE_PROMPT_SECTION,COMPANION_PROMPT_SECTION].includes(section.name));
      const lifeIntent=this.state(owner.companionId).proactiveIntent?.lifeBatchId;
      const availableTools=[...COMPANION_TOOLS].filter(name=>(owner.kind!=='work'||!CHAT_ONLY_TOOLS.has(name))&&(!lifeIntent||(LIFE_CHECK_IN_TOOLS.has(name)&&name!=='companion_quiet')));
      const {enabled:affectEnabled}=this.affectConfig(profile);
      const ctxView=await this.context(owner.companionId,owner,context.signal,undefined,{forPlanner:true});
      const affectPrompt=affectEnabled&&ctxView.affect?formatAffectPrompt(ctxView.affect,{locale,role:'planner'}):'';
      assembly.sections.push({name:'droy:companion-planner',text:buildPlannerPrompt({profile,locale,kind:owner.kind,
        options:this.options.maibot,availableTools,lifeFeedback:Boolean(lifeIntent),affectPrompt,includeAppraisalGuidance:affectEnabled}),interpolate:false});
      sharedText=plannerContextText(ctxView);
      assembly.contexts = assembly.contexts.filter(item=>item.name !== 'droy:current-companion'&&item.name!==sharedName);
      assembly.contexts.push({name:sharedName,text:sharedText,interpolate:false});
      const descriptions={companion_reply:'replyDescription',companion_wait:'waitDescription',companion_quiet:'stopDescription',
        companion_work:'workDescription',companion_recall:'recallDescription',companion_remember:'rememberDescription',companion_forget:'forgetDescription',
        companion_attachment:'attachmentDescription',companion_stickers:'stickersDescription',companion_emoji:'emojiDescription',
        companion_life_requirements:'lifeRequirementsDescription',companion_life_query:'lifeQueryDescription',
        companion_reminder_set:'reminderSetDescription',companion_reminder_cancel:'reminderCancelDescription',companion_reminder_list:'reminderListDescription',
        companion_sticker_search:'stickerSearchDescription',companion_sticker_download:'stickerDownloadDescription',
        web_search:'searchDescription',web_fetch:'fetchDescription'};
      assembly.tools = assembly.tools.filter(tool=>availableTools.includes(tool.name)).map(tool=>({...tool,
        ...(descriptions[tool.name]?{description:dialoguePrompts[locale][descriptions[tool.name]]}:{}),
        ...(['companion_reply','companion_emoji','companion_quiet'].includes(tool.name)?{parameters:replyParameters(tool.parameters,locale)}:{})}));
      if(owner.kind==='chat'&&this.ctx.llm.resolveModelInfo){
        const model=profile.model;
        const info=await this.ctx.llm.resolveModelInfo(model.provider,model.model,context.signal);
        const window=info?.context?.contextWindow,cap=model.maxTokens??info?.defaultMaxTokens??2048;
        const threshold=pressureThreshold(window,cap);
        if(threshold){
          const fixed=jsonEstimate(assembly.tools)+assembly.sections.reduce((n,s)=>n+textEstimate(s.text),0);
          const limit=Math.max(1024,Math.min(historyBudget(window,cap),threshold-fixed-512));
          sharedText=fitPlannerSnapshot(ctxView,limit,this.state(owner.companionId).inFlightIds,locale);
          assembly.contexts.at(-1).text=sharedText;
        }
      }
      return assembly;
    },{prepend:true});
    this.plannerAdmission?.attach(agent,async({signal,maxContextTokens,hard})=>{
      const id=owner.companionId,inputRevision=this.plannerRevisions.get(agent);
      if(inputRevision!==this.state(id).revision)return false;
      const previousSources=this.contextSources.get(owner.sessionId);
      let accepted=false;
      try{
        const view=await this.context(id,owner,signal,maxContextTokens,{hard:!!hard,forPlanner:true});
        const rebuilt=fitPlannerSnapshot(view,maxContextTokens,this.state(id).inFlightIds,this.locale());
        signal?.throwIfAborted();
        if(inputRevision!==this.state(id).revision||textEstimate(rebuilt)>=textEstimate(sharedText)-64)return false;
        sharedText=rebuilt;accepted=true;return true;
      }finally{
        if(!accepted){
          if(previousSources)this.contextSources.set(owner.sessionId,previousSources);
          else this.contextSources.delete(owner.sessionId);
        }
      }
    },{deterministicChat:owner.kind==='chat'});
    agent.ctx.on('agent/request',async (payload,next) => {
      const resolved = await next(),route = this.routes.get(agent);
      const {reasoningEffort:_previous,maxTokens:_previousCap,...request} = resolved;
      const config={...request,...route};
      if(config.provider&&config.model&&typeof this.ctx.llm.resolveModelInfo==='function'){
        const info=await this.ctx.llm.resolveModelInfo(config.provider,config.model,payload.signal);
        return smallWindowControls(config,info,'planner');
      }
      return config;
    },{prepend:true});
    const register = (name,descriptionKey,parameters,execute) => agent.ctx.tools.register(defineTool({
      name,description:this.copy()[descriptionKey],parameters,output:name==='companion_reply'&&owner.kind==='chat'?{
        ...jsonOutput,render:(_args,value)=>[{type:'text',text:JSON.stringify(chatReplyReceipt(value))}]
      }:name==='companion_remember'?{
        ...jsonOutput,render:(_args,{recordId,revisionId})=>[{type:'text',text:JSON.stringify({recordId,revisionId})}]
      }:jsonOutput,
      execute:async (args,exec) => this.maintenance.run('tool:'+name,()=>{
        exec.signal?.throwIfAborted();
        const state=this.state(owner.companionId);
        if(state.stopPending||state.chatCancelRequested)fail('COMPANION_CANCELLED');
        if(state.proactiveIntent?.lifeBatchId&&!this.lifeCheckIn?.validBatch(owner.companionId,state.proactiveIntent.lifeBatchId)){
          exec.concludeTurn?.();return {superseded:true,reason:'life_check_in_invalid'};
        }
        if(owner.kind==='chat'&&['companion_reply','companion_emoji','companion_quiet','companion_work','companion_sticker_download','companion_life_requirements','companion_reminder_set','companion_reminder_cancel'].includes(name)) {
          if(state.pending.length||state.dispatching) {
            exec.concludeTurn?.();return {superseded:true,reason:'new_messages_pending'};
          }
          const plannedRevision=this.plannerRevisions.get(agent);
          if(plannedRevision!==undefined&&plannedRevision!==state.revision)
            return {superseded:true,reason:'new_messages_queued'};
        }
        return execute(args,exec);
      },owner.companionId),
    }));
    register('companion_reply','replyDescription',{
      msg_id:{type:'string',required:true},reply_reference:{type:'string',required:true},
      quoteReply:{type:'boolean'},
      reply_style:{type:'string',enum:['简短表达','正常回复','长回复']},
      expression_intent:{type:'object',additionalProperties:false,properties:{focus:{type:'string'},reply_act:{type:'string'},
        scene:{type:'string'},tone:{type:'string'},prefer:{type:'array',items:{type:'string'}},avoid:{type:'array',items:{type:'string'}}}},
      appraisal:{type:'json'},
      attach_pic:{type:'array',items:{type:'object',additionalProperties:false,properties:{msg_id:{type:'string',required:true},index:{type:'integer'}}}},
      ...(this.options.maibot?.useNewSendLogic?{attach_emoji:{type:'integer'}}:{}),
    },async(args,exec)=>{
      const intent=this.state(owner.companionId).proactiveIntent;
      const proactive=!!intent;
      let result;
      try {result=await this.reply(owner,args,exec.signal);}
      catch(error) {
        if(!intent?.lifeBatchId||this.lifeCheckIn?.validBatch(owner.companionId,intent.lifeBatchId))throw error;
        exec.concludeTurn();
        return {superseded:true,reason:'life_check_in_invalid'};
      }
      if(owner.kind==='work'||proactive||result.truncated)exec.concludeTurn();
      return result;
    });
    register('companion_wait','waitDescription',{seconds:{type:'number',required:true}},(args,exec)=>this.wait(owner,args,exec.signal));
    register('companion_quiet','stopDescription',{},async(_args,exec)=>{
      const state=this.state(owner.companionId);
      const lifeBatchId=owner.kind==='chat'?state.proactiveIntent?.lifeBatchId:null;
      if(lifeBatchId) {
        const fallback=await this.tryLifeFeedbackReply(owner,lifeBatchId,state.revision,exec.signal);
        exec.concludeTurn();
        if(fallback?.delivered)return fallback;
      }
      state.quietSources??=new Set();
      for(const source of state.inFlightIds??[])state.quietSources.add(source);
      state.phase='idle';state.turnAction='quiet';this.emit(owner.companionId,'status'); exec.concludeTurn();
      return {quiet:true};
    });
    register('companion_recall','recallDescription',{query:{type:'string',required:true}},async(args,exec)=>{
      const profile = await this.store.getProfile(owner.companionId);
      if (!profile.settings.memoryEnabled) return {enabled:false,matched:0};
      const before=await this.store.getState(owner.companionId),turnRevision=this.state(owner.companionId).revision;
      const page=await this.learner.projectTailContext(owner.companionId,{signal:exec.signal,maxRawPages:2});
      let result;
      try {result=await this.learner.recall(owner.companionId,page.messages,{query:args.query,signal:exec.signal});}
      catch(error) {if(error.code==='COMPANION_LEARNING_STALE')fail('COMPANION_REPLY_SUPERSEDED');throw error;}
      exec.signal?.throwIfAborted();
      const saved=await this.store.getState(owner.companionId);
      if((saved.memoryRevision??0)!==(before.memoryRevision??0)||this.state(owner.companionId).revision!==turnRevision)fail('COMPANION_REPLY_SUPERSEDED');
      const revision=turnRevision+':'+(saved.memoryRevision??0);
      const previousRecall=this.turnMemories.get(owner.sessionId),items=previousRecall?.revision===revision?previousRecall.items:[];
      const sources=memorySourceIds(owner.companionId,result.items),previous=this.contextSources.get(owner.sessionId)??{};
      await this.store.updateState(owner.companionId,current=>{
        exec.signal?.throwIfAborted();
        if((current.memoryRevision??0)!==(before.memoryRevision??0)||this.state(owner.companionId).revision!==turnRevision)fail('COMPANION_REPLY_SUPERSEDED');
        const existing=current.sessionSources?.[owner.sessionId]??{};
        const merged=[...new Set([...(existing.messageIds??[]),...sources])];
        const truncated=merged.length>200||Boolean(existing.broadDependency);
        return {sessionSources:{...current.sessionSources,[owner.sessionId]:{
        ...existing,messageIds:truncated?merged.slice(-200):merged,...(truncated?{broadDependency:true}:{}),
      }}};});
      exec.signal?.throwIfAborted();
      if(this.state(owner.companionId).revision!==turnRevision)fail('COMPANION_REPLY_SUPERSEDED');
      this.turnMemories.set(owner.sessionId,{revision,items:[...new Map([...items,...result.items].map(item=>[item.recordId,item])).values()].slice(0,12)});
      this.contextSources.set(owner.sessionId,{...previous,contextSourceIds:[...new Set([...(previous.contextSourceIds??[]),...sources])]});
      return {enabled:true,matched:result.items.length};
    });
    register('companion_remember','rememberDescription',{text:{type:'string',required:true},sourceIds:{type:'array',items:{type:'string'},required:true},kind:{type:'string',enum:['fact','preference','decision','task_summary']}},async args=>{
      const profile = await this.store.getProfile(owner.companionId);
      if (!profile.settings.memoryEnabled) return {enabled:false};
      if(!args.sourceIds.length)fail('COMPANION_LEARNING_SOURCE_REQUIRED');
      for (const source of args.sourceIds) {
        const message=await this.store.getMessage(owner.companionId,source);
        if(message?.role!=='user'||message.contextExcluded)fail('COMPANION_LEARNING_SOURCE_REQUIRED');
      }
      const memory=await this.memory(owner.companionId),evidence=[];
      for(const source of args.sourceIds) {
        const item=await this.store.getMessage(owner.companionId,source);
        const text=item.text||item.transcript;if(!text)fail('COMPANION_LEARNING_SOURCE_REQUIRED');
        evidence.push({sourceRef:memory.sourceRef(source),text,occurredAt:item.createdAt,role:'user'});
      }
      return memory.remember({text:args.text,kind:args.kind,sourceRefs:args.sourceIds,evidence,assertion:'model_inference'});
    });
    register('companion_forget','forgetDescription',{recordId:{type:'string',required:true},expectedRevisionId:{type:'string',required:true},requestMessageId:{type:'string',required:true}},async(args,exec)=>{
      const request=await this.store.getMessage(owner.companionId,args.requestMessageId);
      if(request?.role!=='user'||request.contextExcluded)fail('COMPANION_LEARNING_SOURCE_REQUIRED');
      const result=await this.forget(owner.companionId,args,{reset:owner.kind==='work',requestMessageId:args.requestMessageId});
      if(owner.kind==='chat')this.state(owner.companionId).resetAfterTurn=true;
      await this.store.appendMessage(owner.companionId,{role:'assistant',type:'text',text:this.copy().forgetReceipt,status:'sent'});
      this.emit(owner.companionId);
      const state=this.state(owner.companionId);
      state.handledSources??=new Set();
      for(const source of state.inFlightIds??[])state.handledSources.add(source);
      state.turnAction='forget';exec.concludeTurn();return result;
    });
    register('companion_life_requirements','lifeRequirementsDescription',{
      sourceMessageId:{type:'string',required:true},sample:{type:'boolean',required:true},
      expectedRevision:{type:'integer',required:true},
      goals:{type:'array',required:true,items:{type:'object',additionalProperties:false,properties:{
        id:{type:'string',required:true},title:{type:'string',required:true},details:{type:'string',required:true}}}},
      cancelGoalIds:{type:'array',required:true,items:{type:'string'}},
      constraints:{type:'array',required:true,items:{type:'string'}},
      removeConstraints:{type:'array',required:true,items:{type:'string'}},
    },async(args,exec)=>{
      if(owner.kind!=='chat'||!this.lifeCheckIn)fail('LIFE_NOT_READY');
      const state=this.state(owner.companionId),planned=this.plannerRevisions.get(agent);
      const current=()=>!exec.signal?.aborted&&!state.stopPending&&!state.chatCancelRequested&&!state.proactiveIntent
        &&!state.pending.length&&!state.dispatching&&(planned===undefined||planned===state.revision);
      if(!current())fail('LIFE_SOURCE_REQUIRED');
      const doc=await this.lifeCheckIn.stageRequirements(owner.companionId,args,state.inFlightIds??[],current);
      return {draftSaved:true,revision:doc.revision,goalCount:doc.goals.length,requiresUserUpload:true};
    });
    register('companion_life_query','lifeQueryDescription',{
      section:{type:'string',required:true,enum:['requirements','plan','today','history']},
      limit:{type:'integer'},offset:{type:'integer'},
    },async(args,exec)=>{
      if(owner.kind!=='chat'||!this.lifeCheckIn)fail('LIFE_NOT_READY');
      exec.signal?.throwIfAborted();
      return this.lifeCheckIn.query(args);
    });
    register('companion_reminder_set','reminderSetDescription',{
      sourceMessageId:{type:'string',required:true},
      topic:{type:'string',required:true},
      delaySeconds:{type:'number'},
      dueAtIso:{type:'string'},
      reminderId:{type:'string'},
      appointmentKind:{type:'string',enum:['reminder','contact']},
      appointmentOnly:{type:'boolean'},
    },async(args,exec)=>{
      if(owner.kind!=='chat'||!this.reminders)fail('COMPANION_TOOL_NOT_ALLOWED');
      const state=this.state(owner.companionId);
      if(state.proactiveIntent||state.pending.length||state.dispatching)fail('COMPANION_REPLY_SUPERSEDED');
      if(!(state.inFlightIds??[]).includes(args.sourceMessageId))fail('COMPANION_REMINDER_SOURCE_REQUIRED');
      const source=await this.store.getMessage(owner.companionId,args.sourceMessageId);
      if(!source||source.role!=='user'||source.contextExcluded)fail('COMPANION_REMINDER_SOURCE_REQUIRED');
      exec.signal?.throwIfAborted();
      const clockRaw=await this.rawClock(exec.signal);
      const nowMs=clockRaw.now;
      const sourceCreated=Date.parse(source.createdAt??'');
      const requestedAtUtc=Number.isFinite(sourceCreated)?sourceCreated:nowMs;
      let dueAtUtc;
      if(args.delaySeconds!==undefined) {
        if(!Number.isFinite(args.delaySeconds)||args.delaySeconds<5||args.delaySeconds>86400)fail('COMPANION_INVALID_WAIT');
        dueAtUtc=requestedAtUtc+Math.round(args.delaySeconds*1000);
      } else if(typeof args.dueAtIso==='string'&&args.dueAtIso.trim()) {
        if(!/(?:Z|[+-]\d{2}:\d{2})$/u.test(args.dueAtIso.trim()))fail('COMPANION_INVALID_INPUT');
        dueAtUtc=Date.parse(args.dueAtIso.trim());
        if(!Number.isFinite(dueAtUtc)||dueAtUtc<nowMs-60000||dueAtUtc>nowMs+86400000)fail('COMPANION_INVALID_WAIT');
      } else fail('COMPANION_INVALID_INPUT');
      const topic=String(args.topic??'').trim();
      if(!topic||[...topic].length>120)fail('COMPANION_INVALID_INPUT');
      const profile=await this.profileForUse(owner.companionId,{requireModel:false});
      const remainingMs=dueAtUtc-nowMs;
      const elapsedDue=Number.isSafeInteger(clockRaw.elapsedRealtime)?clockRaw.elapsedRealtime+remainingMs:null;
      const created=await this.createAndArmReminder(owner.companionId,profile,{
        reminderId:args.reminderId,sourceMessageId:args.sourceMessageId,requestedAtUtc,dueAtUtc,
        elapsedDue,bootCount:clockRaw.bootCount,timeZone:clockRaw.timeZone,topic,mode:'explicit_contextual',signal:exec.signal,
        appointmentKind:args.appointmentKind,completeSourceOnConfirmation:args.appointmentOnly===true,
      });
      const confirmed=await this.completeScheduledAppointment(owner.companionId,profile,created,source,exec.signal,{contextual:true});
      if(confirmed&&args.appointmentOnly===true){state.handledSources.add(source.id);if(state.inFlightIds?.length===1)exec.concludeTurn?.();}
      return {scheduled:true,confirmationCommitted:!!confirmed,reminderId:created.reminderId,topic:created.topic,dueAtIso:new Date(created.dueAtUtc).toISOString(),
        alreadyDue:created.dueAtUtc<=nowMs,exactAllowed:created.exactAllowed,alarmMode:created.alarmMode};
    });
    register('companion_reminder_cancel','reminderCancelDescription',{
      reminderId:{type:'string'},
    },async(args,exec)=>{
      if(owner.kind!=='chat'||!this.reminders)fail('COMPANION_TOOL_NOT_ALLOWED');
      exec.signal?.throwIfAborted();
      const cancelled=await this.cancelReminders(owner.companionId,{reminderId:args.reminderId,reason:'cancelled',signal:exec.signal});
      return {cancelledCount:cancelled.length,reminderIds:cancelled.map(item=>item.reminderId)};
    });
    register('companion_reminder_list','reminderListDescription',{},async(_args,exec)=>{
      if(owner.kind!=='chat'||!this.reminders)fail('COMPANION_TOOL_NOT_ALLOWED');
      exec.signal?.throwIfAborted();
      const items=this.reminders.list(owner.companionId,{activeOnly:true}).map(item=>({
        reminderId:item.reminderId,topic:item.topic,appointmentKind:item.appointmentKind??'reminder',dueAtIso:new Date(item.dueAtUtc).toISOString(),state:item.state,
      }));
      return {items:items.slice(0,8).map(item=>({...item,topic:item.topic?.slice(0,64)})),total:items.length};
    });
    register('companion_work','workDescription',{title:{type:'string',required:true},goal:{type:'string',required:true},taskId:{type:'string'}},args=>{
      if (owner.kind === 'work') fail('COMPANION_NESTED_WORK');
      const state=this.state(owner.companionId);
      state.handledSources??=new Set();
      for(const source of state.inFlightIds??[])state.handledSources.add(source);
      return this.startWork(owner.companionId,args);
    });
    register('companion_stickers','stickersDescription',{query:{type:'string'},tag:{type:'string'}},async args=>({items:this.stickers(await this.store.getProfile(owner.companionId),args)}));
    register('companion_sticker_search','stickerSearchDescription',{
      query:{type:'string',required:true},tag:{type:'string'},kind:{type:'string',enum:['stickers','packs']},
      format:{type:'string',enum:['any','gif','static']},
    },(args,exec)=>this.searchOnlineStickers(owner.companionId,{...args,signal:exec.signal}));
    register('companion_sticker_download','stickerDownloadDescription',{
      stickerId:{type:'string'},packId:{type:'string'},
    },(args,exec)=>this.downloadOnlineSticker(owner.companionId,args,{signal:exec.signal,owner}));
    register('companion_emoji','emojiDescription',{msg_id:{type:'string'},quoteReply:{type:'boolean'},query:{type:'string'},tag:{type:'string'},stickerId:{type:'string'}},async(args,exec)=>{
      const proactive=!!this.state(owner.companionId).proactiveIntent;
      const result=await this.sendEmoji(owner,args,exec.signal);if(proactive)exec.concludeTurn();return result;
    });
    agent.ctx.tools.register(defineTool({name:'companion_attachment',description:this.copy().attachmentDescription,
      parameters:{attachmentId:{type:'string',required:true}},
      output:{schema:{type:'json'},render:(_args,value)=>[
        {type:'text',text:JSON.stringify({...value,attachment:undefined})},
        ...(value.kind==='image'?[{type:'image',attachment:value.attachment}]:[]),
      ]},execute:(args,exec)=>readSharedAttachment({ctx:this.ctx,store:this.store,companionId:owner.companionId,
        attachmentId:args.attachmentId,maxBytes:2048,signal:exec.signal,locale:this.locale()})}));
    this.decorated.add(agent);this.restrictedAgents.set(agent.id,agent);
    agent.ctx.effect(()=>()=>{this.restrictedAgents.delete(agent.id);this.contextSources.delete(agent.id);this.turnMemories.delete(agent.id);this.turnProfiles.delete(agent.id);this.decorated.delete(agent);});
  }
  async hasPublishedPart(id,draft) {
    if(!draft?.sourceMessageIds?.length||draft.proactive)return false;
    for(const part of draft.parts)if(await this.store.getMessage(id,part.id))return true;
    return false;
  }
  async submit(id,input) {
    this.contextTrace.emit('receive',id,{ready:!this.closed});
    const finish=this.beginChat(id);
    try {
    if (this.closed) fail('COMPANION_CLOSED');
    const admission=this.state(id),cancelRevision=admission.chatCancelRevision;
    if(admission.stopPending)fail('COMPANION_CANCELLED');
    const profile = await this.profileForUse(id);
    if (!profile.model) fail('COMPANION_MODEL_REQUIRED');
    const {clientId,text='',attachments=[],voice,replyTo,stickerId} = input;
    if (!text.trim() && !attachments.length && !voice && !stickerId) fail('COMPANION_EMPTY_MESSAGE');
    const state=this.state(id),existing=clientId ? await this.store.getMessage(id,clientId):null;
    if(stickerId&&!existing&&!this.stickers(profile,{all:true}).some(item=>item.id===stickerId))fail('COMPANION_INVALID_STICKER');
    if(this.memoryManagement.has(id))fail('COMPANION_MEMORY_MANAGEMENT_IN_PROGRESS');
    const saved=await this.store.appendMessage(id,{...(clientId?{id:clientId,clientId}:{}),role:'user',
      type:voice?'voice':stickerId?'sticker':attachments[0]?.mediaType?.startsWith('image/')?'image':attachments.length?'file':'text',
      text,attachments,...(voice?{voice}:{}),...(replyTo?{replyTo,quoteReply:true}:{}),...(stickerId?{stickerId}:{}),
      status:'received'});
    if(cancelRevision!==state.chatCancelRevision) {
      await this.store.completeInputs(id,[saved.id]);
      return this.store.getMessage(id,saved.id);
    }
    if(existing?.status==='sent'||state.admitted.has(saved.id))return saved;
    const parsedReminder=!attachments.length&&!voice&&!stickerId&&!replyTo&&this.reminders
      ?parseExplicitAppointment(saved.text):null;
    if(parsedReminder) {
      state.admitted.add(saved.id);
      try {
        const clockRaw=await this.rawClock(this.lifetime.signal);
        const createdMs=Date.parse(saved.createdAt??'');
        const requestedAtUtc=this.options.getClock?clockRaw.now:(Number.isFinite(createdMs)?createdMs:clockRaw.now);
        const dueAtUtc=requestedAtUtc+parsedReminder.delaySeconds*1000;
        const elapsedDue=Number.isSafeInteger(clockRaw.elapsedRealtime)?clockRaw.elapsedRealtime+dueAtUtc-clockRaw.now:null;
        const record=await this.createAndArmReminder(id,profile,{
          sourceMessageId:saved.id,requestedAtUtc,dueAtUtc,elapsedDue,bootCount:clockRaw.bootCount,timeZone:clockRaw.timeZone,
          topic:parsedReminder.topic,appointmentKind:parsedReminder.appointmentKind,mode:'explicit_simple',signal:this.lifetime.signal,
          completeSourceOnConfirmation:true,
        });
        await this.completeScheduledAppointment(id,profile,record,saved,this.lifetime.signal);
        return this.store.getMessage(id,saved.id);
      } finally {state.admitted.delete(saved.id);}
    }
    state.admitted.add(saved.id);
    try{await this.enqueue(id,saved);}catch(error){state.admitted.delete(saved.id);throw error;}
    return saved;
    } finally {finish();}
  }
  async enqueue(id,saved) {
    const finish=this.beginChat(id);
    try {
    const state=this.state(id);
    if(saved.type==='task'&&(saved.task?.cancelRequested||state.chatCancelRequested||state.stopPending))return;
    if(state.stopPending)fail('COMPANION_CANCELLED');
    delete state.error;
    state.chatCancelRequested=false;state.chatWaitScheduled=false;state.chatRecoveryScheduled=false;
    const profile=await this.profileForUse(id,{requireModel:false}).catch(()=>null);
    if(this.learningSignals.size)this.preemptBackgroundLearning(profile?.model);
    this.contextTrace.emit('enqueue',id,{pending:state.pending.length+1});
    state.revision++; state.pending.push(saved); state.replyAbort?.abort();
    clearTimeout(state.timer); clearTimeout(state.waitTimer);
    this.maintenance.cancelRecovery('chat:'+id);this.maintenance.cancelRecovery('wait:'+id);
    state.waitAbort?.abort('new_message');
    state.proactiveIntent=null;state.proactiveAbort?.abort('new_message');
    const draft=(await this.store.getState(id)).replyDraft;
    const activePublish=Boolean(draft&&state.publishingDraftId===draft.id&&!draft.proactive);
    if(draft?.proactive&&state.publishingDraftId===draft.id)state.publishAbort?.abort('new_message');
    const partial=!activePublish&&await this.hasPublishedPart(id,draft);
    await this.store.updateState(id,current=>({...(state.waitAbort?{}:{waitingUntil:null,pendingIntent:null}),
      ...((activePublish||partial)&&current.replyDraft?.id===draft.id?{}:{replyDraft:null}),
      ...(saved.role==='user'?{lastUserAt:saved.createdAt??new Date().toISOString(),proactiveUnansweredCount:0}:{}),
      pendingMessageIds:[...new Set([...(current.pendingMessageIds??[]),saved.id])]}));
    state.phase='thinking'; this.emit(id);
    const now=Date.now();state.batchStartedAt??=now;
    const delay=inputBatchDelay({now,firstAt:state.batchStartedAt,count:state.pending.length,lastReplyAt:state.lastReplyAt,
      imageOnly:saved.type==='image'&&!saved.text?.trim(),overrideMs:this.options.debounceMs});
    state.timer=setTimeout(()=>(partial?this.recoverReply(id):this.flush(id)).catch(error=>this.report(id,error)),delay);
    } finally {finish();}
  }
  async transcribeVoice(id,messageId,text) {
    const finish=this.beginChat(id);
    try {
    if(typeof text!=='string'||!text.trim()||text.length>32768)fail('COMPANION_INVALID_INPUT');
    const item=await this.store.getMessage(id,messageId);
    if(!item?.voice)fail('COMPANION_NOT_FOUND');
    if(item.voice.transcriptionState==='ready')return item;
    const saved=await this.store.updateMessage(id,messageId,{text:text.trim(),status:'received',voice:{...item.voice,transcript:text.trim(),transcriptionState:'ready'}});
    await this.enqueue(id,saved);return saved;
    } finally {finish();}
  }
  async retry(id) {
    const finish=this.beginChat(id);
    try {
    if(this.state(id).stopPending)fail('COMPANION_CANCELLED');
    this.state(id).chatCancelRequested=false;
    this.state(id).phase='thinking';delete this.state(id).error;this.emit(id,'status');
    const state=await this.store.getState(id);
    if(state.replyDraft)return await this.recoverReply(id);
    this.state(id).pending=await this.activePending(id,[...(state.pendingMessageIds??[]),...(await this.store.pendingMessages(id)).map(item=>item.id)]);
    return await this.flush(id);
    } catch(error) {
      if(!this.state(id).stopPending&&!this.state(id).chatCancelRequested)this.report(id,error);
      throw error;
    } finally {finish();}
  }
  async activePending(id,messageIds) {
    const state=await this.store.getState(id),baseline=Number((state.forgottenThrough??'seq:0').slice(4)),active=[];
    for(const messageId of [...new Set(messageIds)]) {
      const message=await this.store.getMessage(id,messageId),cursor=message?await this.store.getMessageCursor(id,messageId):null;
      if(message?.status==='received'&&!message.contextExcluded
        &&!(message.type==='task'&&(message.task?.cancelRequested||['cancelling','cancelled'].includes(message.task?.state)))
        &&!state.forgottenMessageIds?.includes(messageId)&&cursor&&Number(cursor.slice(4))>baseline)active.push(message);
    }
    return active;
  }
  async flush(id) {
    const finish=this.beginChat(id),cancelRevision=this.state(id).chatCancelRevision;
    this.state(id).dispatching=(this.state(id).dispatching??0)+1;
    try {
    this.state(id).batchStartedAt=null;clearTimeout(this.state(id).timer);
    this.contextTrace.emit('flush',id,{pending:this.state(id).pending.length,chatQuiet:this.chatExecution(id).quiescent,globalQuiet:this.execution(id).quiescent});
    const state=this.state(id),pending=await this.startup(id,'activePending',()=>this.activePending(id,state.pending.splice(0).map(item=>item.id)));
    if(cancelRevision!==state.chatCancelRevision)return;
    if (!pending.length || this.closed) {if(!this.closed){state.phase='idle';this.emit(id,'status');}return;}
    const targetProfile=await this.profileForUse(id,{requireModel:false}).catch(()=>null);
    if(this.learningSignals.size)this.preemptBackgroundLearning(targetProfile?.model);
    if(this.closed||cancelRevision!==state.chatCancelRevision)return;
    let agent;
    // Pending inputs are already durable. Do not leave an unscheduled
    // in-memory batch blocking chat quiescence after startup fails.
    try {agent=await this.startup(id,'agent',()=>this.agent(id,{dispatchInputs:pending}));}catch(error){
      if(cancelRevision===state.chatCancelRevision&&state.pending.length)state.pending.unshift(...pending);
      if(error?.code==='COMPANION_CANCELLED'&&(this.closed||cancelRevision!==state.chatCancelRevision))return;
      throw error;
    }
    if(this.closed||cancelRevision!==state.chatCancelRevision)return;
    const content=pending.filter(item=>item.role==='user').map(item=>({id:item.id,text:item.text,type:item.type,voice:item.voice,attachments:item.attachments,replyTo:item.replyTo,...stickerContext(item,this.locale(),this.catalog())}));
    const taskResults=pending.filter(item=>item.role==='assistant'&&item.type==='task').map(item=>({taskId:item.id,...item.task}));
    const recoveryHint=state.recoveryHintPending?this.copy().unansweredRecoveryHint:undefined;
    state.recoveryHintPending=false;
    const input=createUserMessage({source:{kind:'user'},content:[
      {type:'text',text:JSON.stringify({userMessages:content.map(item=>({...item,attachments:item.attachments?.map(upload=>({id:upload.id,name:upload.name,mediaType:upload.mediaType}))})),
        ...(taskResults.length?{internalTaskResults:taskResults}:{}),
        ...(recoveryHint?{internalRecoveryHint:recoveryHint}:{})})},
      ...pending.flatMap(item=>(item.attachments??[]).filter(upload=>upload.mediaType?.startsWith('image/')).map(upload=>({type:'image',attachment:upload.ref}))),
    ]});
    await this.startup(id,'updateState',()=>this.store.updateState(id,{chatNeedsReset:true}));
    if(this.closed||cancelRevision!==state.chatCancelRevision)return;
    const running=agent.status==='running',batchIds=pending.map(item=>item.id);
    if(!running){state.turnAction=null;state.receipt=null;state.steeredIds?.clear();state.quietSources?.clear();state.handledSources?.clear();}
    else{state.steeredIds??=new Set();for(const source of batchIds)state.steeredIds.add(source);}
    this.contextTrace.emit('dispatch',agent.id,{pending:pending.length,steered:running});
    if(running&&agent.inbox&&typeof agent.inbox.locate==='function') {
      state.inboxBatches.set(input.id,batchIds);
      agent.steer(input);
    } else {
      state.inFlightIds=[...new Set([...(state.inFlightIds??[]),...batchIds])];
      if (running) agent.steer(input); else agent.followup(input);
    }
    } finally {this.state(id).dispatching--;finish();}
  }
  interruptLifeFeedback(id,batchId) {
    const state=this.state(id);
    if(state.proactiveIntent?.lifeBatchId!==batchId||state.pending.length||state.publishingDraftId)return;
    // A Replyer abort is enough once inside the tool. Cancelling its parent
    // during prepareReply could strand a durable draft before policy cleanup.
    if(state.replyAbort){state.replyAbort.abort();return;}
    const agent=this.live.get(id);
    if(agent?.status==='running')agent.cancel({kind:'user'});
  }
  async reply(owner,args,signal) {
    const finish=owner.kind==='chat'?this.beginChat(owner.companionId):()=>{};
    try {
    const id=owner.companionId,state=this.state(id),revision=state.revision;
    const abort=new AbortController(); if(owner.kind==='chat')state.replyAbort=abort;
    else state.workReplyAborts.set(owner.sessionId,abort);
    const profile=this.turnProfiles.get(owner.sessionId)??await this.profileForUse(id),locale=this.locale();
    const combined=signal ? AbortSignal.any([signal,abort.signal]):abort.signal;
    if(owner.kind==='chat')state.phase='typing'; this.emit(id,'status');
    const replyTo=args.msg_id||args.replyTo;
    const context=await this.context(id,owner,combined,undefined,{targetIds:replyTo?[replyTo]:[]}),options=this.options.maibot??{};
    const target=replyTo?(context.messages.find(item=>item.id===replyTo)??(context.explicitTargets??[]).find(item=>item.id===replyTo)):null;
    if(args.quoteReply!==undefined&&typeof args.quoteReply!=='boolean')fail('COMPANION_INVALID_INPUT');
    if(args.quoteReply===true&&(!target||!['user','assistant'].includes(target.role)||target.type==='task'))fail('COMPANION_REPLY_SOURCE_REQUIRED');

    // D1-D4 causal appraisal: runs BEFORE selectExpressions and buildReplyerRequest,
    // soft-validates optional args.appraisal, and never fails the reply on abstain/error.
    const {enabled:affectEnabled,mode:affectMode}=this.affectConfig(profile);
    const allowedSources=owner.kind==='chat'?new Set([
      ...(state.inFlightIds??[]),
      ...(replyTo&&target?.role==='user'&&!target.contextExcluded&&target.type!=='task'?[replyTo]:[]),
      ...context.messages.filter(m=>m.role==='user'&&!m.contextExcluded&&m.type!=='task').map(m=>m.id),
      ...(context.explicitTargets??[]).filter(m=>m.role==='user'&&!m.contextExcluded&&m.type!=='task').map(m=>m.id),
    ]):new Set();
    const savedStateForTurn=owner.kind==='chat'&&this.affectStore?await this.store.getState(id).catch(()=>({})):null;

    if(owner.kind==='chat'&&allowedSources.size&&affectEnabled&&this.affectStore&&args.appraisal!==undefined&&!state.proactiveIntent?.lifeBatchId) {
      try {
        const savedState=savedStateForTurn??await this.store.getState(id);
        const narrowed=narrowAppraisal(args.appraisal,{allowedSources,mode:affectMode});
        if(narrowed.status==='validated') {
          const stableRoot=narrowed.sourceIds[0]||(allowedSources.has(replyTo)?replyTo:(state.inFlightIds??[]).find(sid=>allowedSources.has(sid)));
          if(stableRoot) {
            const clockNow=Date.parse(context.currentTime??'');
            const applied=this.affectStore.applyEvent(id,{
              stableRoot,
              phase:'appraisal',
              kind:narrowed.kind,
              targetRoot:narrowed.targetRoot,
              proposal:narrowed,
              sourceDeps:narrowed.sourceIds,
              expectedMemoryRevision:savedState.memoryRevision??0,
              expectedPersonaRevision:profile.personaRevision??1,
              profile,
              now:Number.isFinite(clockNow)?clockNow:Date.now(),
            });
            const beforeAffect=context.affect;
            if(applied?.state)context.affect=this.circleRelations?.overlay(id,applied.state)??applied.state;
            if(applied?.status==='applied'&&beforeAffect?.mood&&!state.proactiveIntent) {
              const moodShifted=moodSemanticKey(beforeAffect.mood,beforeAffect.emotions)!==moodSemanticKey(context.affect.mood,context.affect.emotions)
                ||Math.abs(context.affect.mood.valence-beforeAffect.mood.valence)>=0.035
                ||Math.abs(context.affect.mood.arousal-beforeAffect.mood.arousal)>=0.07;
              if(moodShifted)this.queueDynamic(id,'mood');
            }
            if(applied?.status==='applied')this.emit(id,'affect',{affectRevision:applied.state.affectRevision});
            this.contextTrace.emit('affect-appraisal',owner.sessionId,{affectOutcome:applied?.status??'noop'});
          }
        } else {
          this.contextTrace.emit('affect-appraisal',owner.sessionId,{affectOutcome:'abstain',affectReason:narrowed.reason??'abstain'});
        }
      } catch(error) {
        this.contextTrace.emit('affect-appraisal',owner.sessionId,{affectOutcome:'abstain',error:error?.code??error?.name??'unknown'});
      }
    }

    const generate=({system,messages,signal:requestSignal})=>this.generate(profile,system,null,
      {messages:messages.map(item=>({...item,content:typeof item.content==='string'?[{type:'text',text:item.content}]:item.content})),
        signal:requestSignal??combined,sessionId:owner.sessionId,kind:'expression-selection'});
    const expressions=await selectExpressions({context,args,locale,generate,signal:combined,
      random:options.random,options:options.expression,profile});
    const route=await this.profileForUse(id),preparedCall=await this.prepareCompanionCall(route.model,combined,'replyer');
    const visualCapability=replyVisualCapability(options,preparedCall),visual=['image','explicit'].includes(visualCapability);
    const requestedImages=context.messages.flatMap(item=>item.attachments??[]).filter(attachment=>attachment.mediaType?.startsWith('image/')).length;
    let verifiedImages=0;
    const selectedImages=visual?replyImageIds(context.messages,{targetId:replyTo,inFlightIds:state.inFlightIds,window:preparedCall.context?.contextWindow,cap:preparedCall.config.maxTokens}):null;
    const requiredImages=visual?requiredReplyImageIds(context.messages,{targetId:replyTo,inFlightIds:state.inFlightIds}):new Set();
    if(visual)for(const item of context.messages)for(const attachment of item.attachments??[]) {
      if(attachment.mediaType?.startsWith('image/')&&(!selectedImages||selectedImages.has(attachment.id)||requiredImages.has(attachment.id))) {
        const verified=await readSharedAttachment({ctx:this.ctx,store:this.store,companionId:id,
          attachmentId:attachment.id,signal:combined,locale});
        if(verified.kind==='image'){attachment.ref=verified.attachment;verifiedImages++;}
      }
    }
    const lifeCompletions=owner.kind==='chat'&&state.proactiveIntent?.lifeBatchId?state.proactiveIntent.completions:null;
    const replyRequirements=lifeCompletions?lifeFeedbackReplyRequirements(locale,lifeCompletions):'';
    const buildOptions={...options,enableVisualMessage:visual,requiredImageIds:requiredImages,stickerCatalog:this.catalog()};
    let workingContext=context;
    let request=buildReplyerRequest({profile,locale,context:workingContext,args,expressions:expressions.prompt,kind:owner.kind,replyRequirements,options:buildOptions});
    const replyWindow=preparedCall?.context?.contextWindow;
    const replyCap=preparedCall?.config?.maxTokens??2048;
    const pricing=preparedCall?.config?this.ctx.llm.imageRequestPricing?.(preparedCall.config.provider,preparedCall.config.model):undefined;
    const checkFits=req=>!hardPressure(replyWindow,replyCap,requestStats({system:req.system,messages:req.messages},pricing).estimatedInput);
    if(Number.isSafeInteger(replyWindow)&&replyWindow>0&&!checkFits(request)) {
      // Retain a bounded excerpt before discarding recall under severe pressure.
      const excerpts=context.memories.map(record=>({
        text:String(record.payload?.text??record.text??'').slice(0,128),
        assertion:record.assertion??record.payload?.assertion,
      }));
      workingContext={...context,circleBrief:'',memories:excerpts,impressions:[],jargon:[]};
      request=buildReplyerRequest({profile,locale,context:workingContext,args,expressions:'',kind:owner.kind,replyRequirements,options:buildOptions});
    }
    if(Number.isSafeInteger(replyWindow)&&replyWindow>0&&!checkFits(request)) {
      workingContext={...workingContext,memories:[],impressions:[],jargon:[],affect:null};
      request=buildReplyerRequest({profile,locale,context:workingContext,args,expressions:'',kind:owner.kind,replyRequirements,options:buildOptions});
      if(!checkFits(request)) {
        // Deterministic shrink pass 2: drop bridge summary and trim oldest non-protected messages.
        const protectedSet=new Set([...(state.inFlightIds??[]),...(replyTo?[replyTo]:[])]);
        const kept=[];
        const budget=unifiedInputBudget(replyWindow,replyCap);
        let used=textEstimate(request.system);
        for(let i=workingContext.messages.length-1;i>=0;i--) {
          const item=workingContext.messages[i];
          const cost=textEstimate(item.text??item.transcript??'')+24;
          if(protectedSet.has(item.id)||used+cost<=budget) {
            kept.unshift(item);
            used+=cost;
          }
        }
        workingContext={...workingContext,summary:'',messages:kept};
        request=buildReplyerRequest({profile,locale,context:workingContext,args,expressions:'',kind:owner.kind,replyRequirements,options:buildOptions});
      }
    }
    let truncated=false;
    let text=companionReplyText(await this.generate(profile,request.system,null,{messages:request.messages.map(item=>({...item,
      content:typeof item.content==='string'?[{type:'text',text:item.content}]:item.content})),signal:combined,sessionId:owner.sessionId,preparedCall,kind:'replyer',traceMeta:{visualCapability,requestedImages,verifiedImages},
      onTruncated:owner.kind==='chat'?()=>{truncated=true;}:undefined}));
    if(truncated)text=text.trimEnd()+(locale==='en'?'\n\n[Output limit reached. You can ask me to continue.]':'\n\n（本次回复已达到输出上限，可让我继续。）');
    combined.throwIfAborted();
    if (owner.kind === 'work') {
      state.workResults ??= new Map(); state.workResults.set(owner.sessionId,text);
      return {delivered:false,result:text};
    }
    if (revision !== state.revision) fail('COMPANION_REPLY_SUPERSEDED');
    if(replyTo&&!await this.store.getMessage(id,replyTo))fail('COMPANION_REPLY_SOURCE_REQUIRED');
    const imageIds=[...(args.imageIds??[])];
    for(const image of args.attach_pic??[]) {
      const source=await this.store.getMessage(id,image.msg_id),index=image.index??0;
      const attachment=source?.attachments?.filter(item=>item.mediaType?.startsWith('image/'))[index];
      if(!Number.isSafeInteger(index)||index<0||!attachment)fail('COMPANION_REPLY_SOURCE_REQUIRED');
      imageIds.push(attachment.id);
    }
    const images=await Promise.all(imageIds.map(attachmentId=>replyAttachment({ctx:this.ctx,store:this.store,
      companionId:id,attachmentId,signal:combined})));
    const allowMultiple=owner.kind==='chat'&&!lifeCompletions&&!truncated&&args.reply_style!=='长回复';
    const textBubbles=parseReplyBubbles(text,{allowMultiple});
    const visibleText=textBubbles.length?textBubbles.join('\n\n'):text.trim();
    const baseSources=this.contextSources.get(owner.sessionId);
    const parts=(textBubbles.length?textBubbles:[text.trim()]).map((segment,index)=>({
      type:'text',text:segment,quoteReply:index===0&&args.quoteReply===true,
      ...baseSources,...(index===0&&replyTo?{replyTo}:{}),
    }));
    const stickerId=args.stickerId??(options.useNewSendLogic&&args.attach_emoji?this.stickers(profile,{all:true}).find(item=>item.emoji_id===args.attach_emoji)?.id:undefined);
    if(!lifeCompletions&&stickerId&&this.stickers(await this.store.getProfile(id),{all:true}).some(item=>item.id===stickerId)) {
      parts.push({type:'sticker',text:'',stickerId,...baseSources});
    }
    if(!lifeCompletions&&images.length) {
      parts.push({type:'image',text:'',attachments:images,...baseSources});
    }
    combined.throwIfAborted();
    const draft=await prepareReply({store:this.store,companionId:id,sourceMessageIds:state.inFlightIds??[],parts,proactive:state.proactiveIntent});
    if(state.replyAbort===abort)state.replyAbort=null;
    const moodAtReply={
      mood:context.affect?.mood?.valence,
      arousal:context.affect?.mood?.arousal,
    };
    const delivered=await this.publish(id,draft,signal,{moodAtReply,onCommitted:()=>{
      state.delivered++;state.turnAction='reply';state.replyAbort=null;state.phase=state.pending.length?'thinking':'idle';delete state.error;this.emit(id,'status');
    }}),ids=delivered.messageIds;
    if(delivered.suppressed){state.phase='idle';this.emit(id,'status');return {delivered:false,reason:delivered.reason??'proactive_no_longer_appropriate'};}
    const notification=delivered.notification;
    return {delivered:true,messageIds:ids,text:visibleText,...(truncated?{truncated:true}:{}),parts:draft.parts.filter(part=>ids.includes(part.id)).map(part=>({messageId:part.id,type:part.type,text:part.text,
      ...(part.stickerId?{stickerId:part.stickerId}:{})})),notification};
    } finally {if(owner.kind==='work')this.state(owner.companionId).workReplyAborts.delete(owner.sessionId);finish();}
  }
  async tryLifeFeedbackReply(owner,capturedBatchId,capturedRevision,signal) {
    const id=owner?.companionId;
    if(!id||owner.kind!=='chat'||!capturedBatchId||this.closed)return null;
    const state=this.state(id);
    if(state.stopPending||state.chatCancelRequested||state.pending.length||state.dispatching||state.revision!==capturedRevision)return null;
    if(state.proactiveIntent?.lifeBatchId!==capturedBatchId)return null;
    if(!this.lifeCheckIn?.validBatch?.(id,capturedBatchId))return null;
    const saved=await this.store.getState(id);
    if(saved.replyDraft||state.receipt?.count)return null;
    if(!this.lifeCheckIn?.reserveFeedbackFallback?.(id,capturedBatchId))return null;
    const finishFallback=this.maintenance?.begin?.('life-feedback-fallback',id);
    try {
      const ref=this.locale()==='en'
        ?'Respond warmly and naturally to the verified life check-in or reward redemption.'
        :'自然、简短地回应这批已确认的生活打卡或心愿兑换。';
      return await this.reply(owner,{msg_id:'',reply_reference:ref,quoteReply:false},signal);
    } catch(error) {
      if(error?.code!=='COMPANION_CANCELLED'&&error?.code!=='COMPANION_REPLY_SUPERSEDED') {
        this.ctx.logger.warn('LIFE_FEEDBACK_FALLBACK_FAILED: '+(error?.code||error?.name||'unknown'));
      }
      return null;
    } finally {
      finishFallback?.();
    }
  }
  catalog() { return this.stickerLibrary?.catalog(this.locale())??stickerCatalog(this.locale()).map(item=>({...item,packId:'droy-default'})); }
  stickerPacks() { return this.stickerLibrary?.packs(this.locale())??[{id:'droy-default',name:this.copy().defaultStickerPack,count:stickerCatalog().length,builtin:true}]; }
  stickers(profile,{query='',tag='',all=false}={}) {
    const packIds=profile?.settings?.stickerPackIds??['droy-default'];
    const enabled=this.catalog().filter(item=>packIds.includes(item.packId)).map((item,index)=>({emoji_id:index+1,...item}));
    if(all)return enabled;
    if(typeof query!=='string'||query.length>2000||typeof tag!=='string'||tag.length>80)fail('COMPANION_INVALID_INPUT');
    if(this.stickerLibrary&&(query.trim()||tag.trim())) {
      const matches=new Set(this.stickerLibrary.search(this.locale(),{packIds,query:query.trim(),tag:tag.trim(),limit:12}).map(item=>item.id));
      return enabled.filter(item=>matches.has(item.id)).slice(0,12);
    }
    return enabled.slice(0,12);
  }
  async importStickerPack(id,bytes,{name,signal}={}) {
    return this.maintenance.run('sticker-import',async()=>{
      if(this.closed)fail('COMPANION_CLOSED');
      if(!this.stickerLibrary)fail('COMPANION_STICKER_PACK_UNSUPPORTED');
      const combined=signal?AbortSignal.any([signal,this.lifetime.signal]):this.lifetime.signal;
      combined.throwIfAborted();await this.store.getProfile(id);
      const pack=await this.stickerLibrary.importZip(bytes,{name,signal:combined});
      combined.throwIfAborted();
      const current=await this.store.getProfile(id);
      await this.store.updateProfile(id,{settings:{stickerPackIds:[...new Set([...(current.settings.stickerPackIds??['droy-default']),pack.id])]}});
      this.emit(id,'profile');return pack;
    },id);
  }
  async searchOnlineStickers(id,{query='',tag='',kind='stickers',format='any',signal}={}) {
    return this.maintenance.run('sticker-online-search',async()=>{
      if(this.closed)fail('COMPANION_CLOSED');
      if(!this.onlineStickers)fail('COMPANION_STICKER_PACK_UNSUPPORTED');
      if(typeof query!=='string'||query.length>200||!query.isWellFormed()||typeof tag!=='string'||tag.length>80
        ||!['stickers','packs'].includes(kind)||!['any','gif','static'].includes(format)
        ||kind==='packs'&&format!=='any'||kind==='stickers'&&!query.trim())fail('COMPANION_INVALID_INPUT');
      const combined=signal?AbortSignal.any([signal,this.lifetime.signal]):this.lifetime.signal;
      combined.throwIfAborted();
      if(id)await this.store.getProfile(id);
      const input={query:query.trim(),tag:tag.trim(),format,limit:12,signal:combined,locale:this.locale()};
      const result=await (kind==='packs'?this.onlineStickers.market(input):this.onlineStickers.search(input));
      combined.throwIfAborted();return result;
    },id);
  }
  async downloadOnlineSticker(id,input,{signal,owner}={}) {
    return this.maintenance.run('sticker-online-download',async()=>{
      if(this.closed)fail('COMPANION_CLOSED');
      if(!this.onlineStickers)fail('COMPANION_STICKER_PACK_UNSUPPORTED');
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['stickerId','packId'].includes(key))
        ||Number(input.stickerId!==undefined)+Number(input.packId!==undefined)!==1)fail('COMPANION_INVALID_INPUT');
      const key=input.stickerId??input.packId;
      if(typeof key!=='string'||!key.trim()||key.length>1024||!key.isWellFormed())fail('COMPANION_INVALID_INPUT');
      const combined=signal?AbortSignal.any([signal,this.lifetime.signal]):this.lifetime.signal;
      const state=this.state(id),revision=state.revision;
      combined.throwIfAborted();await this.store.getProfile(id);
      if(owner) {
        if(owner.kind!=='chat'||owner.companionId!==id)fail('COMPANION_TOOL_NOT_ALLOWED');
        if(revision!==state.revision)fail('COMPANION_REPLY_SUPERSEDED');
        if(state.stickerDownloadRevision!==revision) {state.stickerDownloadRevision=revision;state.stickerDownloads=0;}
        if(state.stickerDownloads>=3)return {downloaded:false,reason:'turn_download_limit',message:this.copy().stickerDownloadLimit};
        state.stickerDownloads++;
      }
      const options={signal:combined,locale:this.locale()};
      const result=await (input.packId!==undefined?this.onlineStickers.install(key,options):this.onlineStickers.download(key,options));
      combined.throwIfAborted();
      // A new user message may supersede a download without removing shared media
      // already saved for another conversation or historical message.
      if(owner&&revision!==state.revision)fail('COMPANION_REPLY_SUPERSEDED');
      const current=await this.store.getProfile(id);
      combined.throwIfAborted();
      if(owner&&revision!==state.revision)fail('COMPANION_REPLY_SUPERSEDED');
      await this.store.updateProfile(id,{settings:{stickerPackIds:[...new Set([...(current.settings.stickerPackIds??['droy-default']),result.pack.id])]}});
      this.emit(id,'profile');return {...result,downloaded:true};
    },id);
  }
  async sendEmoji(owner,args,signal) {
    if(owner.kind==='work')fail('COMPANION_TOOL_NOT_ALLOWED');
    const combined=signal?AbortSignal.any([signal,this.lifetime.signal]):this.lifetime.signal;
    combined.throwIfAborted();
    const finish=this.beginChat(owner.companionId);
    try {
    const id=owner.companionId,state=this.state(id),revision=state.revision,profile=await this.profileForUse(id),locale=this.locale();
    const context=await this.context(id,owner,combined);
    const enabled=this.stickers(profile,{all:true});
    const query=args.query??(enabled.length>12?context.messages.findLast(item=>item.role==='user'&&item.text?.trim())?.text.slice(0,2000)??'':'');
    const exact=args.stickerId===undefined?null:enabled.find(item=>item.id===args.stickerId);
    if(args.stickerId!==undefined&&!exact)fail('COMPANION_INVALID_STICKER');
    const items=(exact?[exact]:this.stickers(profile,{query,tag:args.tag??''})).map((item,index)=>({...item,emoji_id:index+1}));
    if(!items.length)return {delivered:false,reason:enabled.length?'no_matching_sticker':'no_available_stickers',message:this.copy().noStickers};
    const target=context.messages.find(item=>item.id===args.msg_id);
    if(args.msg_id&&!target)fail('COMPANION_REPLY_SOURCE_REQUIRED');
    if(args.quoteReply!==undefined&&typeof args.quoteReply!=='boolean')fail('COMPANION_INVALID_INPUT');
    if(args.quoteReply===true&&(!target||!['user','assistant'].includes(target.role)||target.type==='task'))fail('COMPANION_REPLY_SOURCE_REQUIRED');
    let selected=exact;
    if(!selected) {
      const system=renderMaiBotPrompt('emoji_selection',locale,{emoji_count:items.length,grid_rows:1,grid_columns:items.length});
      const raw=await this.generate(profile,system,{conversation:context.messages.slice(-20),msg_id:args.msg_id??'',
        candidateFormat:this.copy().emojiCandidates,items:items.map(({emoji_id,label,description,tags})=>({emoji_index:emoji_id,label,description,tags}))},
      {signal:combined,sessionId:owner.sessionId});
      const selection=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/u,'').replace(/\s*```$/u,''));
      selected=items.find(item=>item.emoji_id===selection.emoji_index);
    }
    if(!selected)fail('COMPANION_INVALID_STICKER');
    if(!this.stickers(await this.store.getProfile(id),{all:true}).some(item=>item.id===selected.id))
      return {delivered:false,reason:'sticker_no_longer_available',message:this.copy().noStickers};
    combined.throwIfAborted();
    if(revision!==state.revision)fail('COMPANION_REPLY_SUPERSEDED');
    const parts=[{type:'sticker',text:'',stickerId:selected.id,quoteReply:args.quoteReply===true,...this.contextSources.get(owner.sessionId),...(args.msg_id?{replyTo:args.msg_id}:{})}];
    const draft=await prepareReply({store:this.store,companionId:id,sourceMessageIds:state.inFlightIds??[],parts,proactive:state.proactiveIntent});
    const delivered=await this.publish(id,draft,combined,{onCommitted:()=>{
      state.turnAction='emoji';state.delivered++;this.emit(id,'status');
    }});
    if(delivered.suppressed){state.phase='idle';this.emit(id,'status');return {delivered:false,reason:delivered.reason??'proactive_no_longer_appropriate'};}
    return {delivered:true,messageIds:delivered.messageIds,stickerId:selected.id,description:selected.description,notification:delivered.notification};
    } finally {finish();}
  }
  async wait(owner,args,signal) {
    if(owner.kind==='work')fail('COMPANION_WORK_CANNOT_WAIT');
    if(!Number.isFinite(args.seconds)||args.seconds<=0||args.seconds>86400)fail('COMPANION_INVALID_WAIT');
    const finish=this.beginChat(owner.companionId);
    try {
    const id=owner.companionId,state=this.state(id),startedAt=Date.now(),abort=new AbortController();
    const combined=AbortSignal.any([this.lifetime.signal,abort.signal,...(signal?[signal]:[])]);
    state.handledSources??=new Set();
    for(const source of state.inFlightIds??[])state.handledSources.add(source);
    state.waitAbort=abort;state.phase='waiting';state.turnAction='wait';state.waitCount=(state.waitCount??0)+1;
    await this.store.updateState(id,{waitingUntil:new Date(startedAt+args.seconds*1000).toISOString(),pendingIntent:{kind:'wait',
      waitId:randomUUID(),sessionId:owner.sessionId,sourceMessageIds:state.inFlightIds??[]}});this.emit(id,'status');
    let reason='timeout';
    try {await pause(args.seconds*1000,undefined,{signal:combined});}
    catch(error) {
      if(abort.signal.reason!=='new_message'||signal?.aborted||this.lifetime.signal.aborted)throw error;
      reason='new_message';
    } finally {
      if(state.waitAbort===abort) {
        state.waitAbort=null;
        // Lifecycle shutdown preserves the deadline for start() to resume.
        if(!this.closed) {
          await this.store.updateState(id,{waitingUntil:null,pendingIntent:null});
          if(state.phase==='waiting')state.phase='thinking';this.emit(id,'status');
        }
      }
    }
    return {waitedSeconds:(Date.now()-startedAt)/1000,reason,...(state.waitCount>1?{reminder:buildWaitReminder(this.locale())}:{})};
    } finally {finish();}
  }
  bubbleDelayMs(nextText='') {
    const configured=this.options.bubbleDelayMs;
    if(typeof configured==='number')return Math.max(0,configured);
    const min=Math.max(0,Number.isFinite(configured?.min)?configured.min:800);
    const max=Math.max(min,Number.isFinite(configured?.max)?configured.max:3000);
    if(max===0)return 0;
    const random=typeof this.options.random==='function'?this.options.random:Math.random;
    const lengthFactor=Math.min(max-min,Math.round(String(nextText??'').length*35));
    const jitter=Math.round((max-min)*0.25*Math.max(0,Math.min(1,Number(random())||0)));
    return Math.max(min,Math.min(max,min+Math.round(lengthFactor*0.75)+jitter));
  }
  async publish(id,draft,signal,{alert=true,onCommitted,moodAtReply=null}={}) {
    const finish=this.beginChat(id);
    const state=this.state(id);
    const publishAbort=new AbortController();
    const signals=[publishAbort.signal,this.lifetime.signal,...(signal?[signal]:[])];
    const publishSignal=AbortSignal.any(signals);
    state.publishAbort=publishAbort;
    state.publishingDraftId=draft.id;
    let sentInThisPublish=0;
    const checkPolicy=async({message,draft:currentDraft})=>{
      if(this.closed||state.stopPending||state.chatCancelRequested)fail('COMPANION_CANCELLED');
      const profile=await this.store.getProfile(id);
      if(message.stickerId&&!this.stickers(profile,{all:true}).some(item=>item.id===message.stickerId))return false;
      if(!currentDraft.proactive)return true;
      if(currentDraft.proactive.lifeBatchId&&!this.lifeGiftPartnerVisible(id,currentDraft.proactive.lifeBatchId))fail('COMPANION_PROACTIVE_SUPERSEDED');
      if(currentDraft.proactive.lifeBatchId&&(!this.lifeCheckIn?.validBatch(id,currentDraft.proactive.lifeBatchId)||state.stopPending||state.chatCancelRequested))fail('COMPANION_PROACTIVE_SUPERSEDED');
      const clock=await this.clock(publishSignal),saved=await this.store.getState(id);
      const staleProactiveMs=this.options.proactiveDraftMaxAgeMs??5*60_000;
      const draftAge=Date.parse(clock.currentTime)-Date.parse(currentDraft.createdAt??'');
      if(!profile.settings.proactiveEnabled||isQuietTime(profile.settings.quietHours,new Date(clock.currentTime),clock.timeZone)
        ||state.pending.length||Date.parse(saved.lastUserAt??'')>Date.parse(currentDraft.createdAt)
        ||(Number.isFinite(draftAge)&&draftAge>staleProactiveMs)
        ||currentDraft.proactive.lifeBatchId&&(!this.lifeCheckIn?.validBatch(id,currentDraft.proactive.lifeBatchId)||state.stopPending||state.chatCancelRequested))fail('COMPANION_PROACTIVE_SUPERSEDED');
      return true;
    };
    try {
      let result;
      try {result=await publishReply({store:this.store,companionId:id,draft,signal:publishSignal,
        beforeAppend:stored=>{
          const batch=stored.proactive?.lifeBatchId;
          if(batch&&(!this.lifeGiftPartnerVisible(id,batch)||this.lifeCheckIn?.beginDelivery?.(id,batch)===false))fail('COMPANION_PROACTIVE_SUPERSEDED');
        },
        onSent:()=>{sentInThisPublish++;this.emit(id,'message');},
        beforeSend:async({message,draft:currentDraft})=>{
          const allowed=await checkPolicy({message,draft:currentDraft});
          if(allowed===false)return false;
          if(sentInThisPublish>0) {
            const delay=this.bubbleDelayMs(message.text);
            if(delay>0) {
              await pause(delay,undefined,{signal:publishSignal});
              const stillAllowed=await checkPolicy({message,draft:currentDraft});
              if(stillAllowed===false)return false;
            }
          }
          return true;
        }});}
      catch(error) {
        if(error.code!=='COMPANION_PROACTIVE_SUPERSEDED')throw error;
        await this.store.completeInputs(id,draft.sourceMessageIds,{draftId:draft.id,memoryRevision:draft.memoryRevision});
        state.proactiveIntent=null;
        return {messageIds:[],newMessageIds:[],suppressed:true};
      }
      if(!result.messageIds.length&&draft.parts.some(part=>part.type==='sticker'))
        return {...result,suppressed:true,reason:'sticker_no_longer_available'};
      if(result.newMessageIds?.length){
        state.lastReplyAt=Date.now();
        if(onCommitted){
          state.receipt??={sources:new Set(),count:0};
          state.receipt.count+=result.newMessageIds.length;
          for(const source of draft.sourceMessageIds)state.receipt.sources.add(source);
        }
      }
      const capturedCompletions=draft.proactive?.lifeBatchId&&state.proactiveIntent?.lifeBatchId===draft.proactive.lifeBatchId
        ?state.proactiveIntent?.completions
        :null;
      if(draft.proactive?.lifeBatchId&&result.messageIds?.length)try{this.lifeCheckIn?.recordDelivery(id,draft.proactive.lifeBatchId,result.messageIds);}catch{this.ctx.logger.warn('LIFE_DELIVERY_RECEIPT_FAILED');}
      if(draft.proactive)state.proactiveIntent=null;
      const emitLifeEvent=!onCommitted;
      if(result.newMessageIds?.length&&this.affectStore) {
        try {
          const settledAt=(await this.rawClock().catch(()=>null))?.now??Date.now();
          await this.checkpointLifeForTurn(id,{now:settledAt,mood:moodAtReply?.mood,arousal:moodAtReply?.arousal,emitEvent:emitLifeEvent});
          if(draft.proactive?.lifeBatchId) {
            const lifeSnapshot=this.lifeCheckIn?.store?.read?.();
            if(capturedCompletions?.length) {
              const batch=lifeSnapshot?.batches?.find?.(b=>b.id===draft.proactive.lifeBatchId);
              const isReward=Boolean(capturedCompletions?.some?.(c=>['reward_redeemed','achievement_gift'].includes(c?.kind))
                ||batch?.event_ids?.some?.(e=>/^(reward|gift):/u.test(e)));
              await this.recordSettledLifeReceipt(id,{
                root:draft.proactive.lifeBatchId,
                kind:isReward?'reward':'checkin',
                receiptId:result.newMessageIds[0],
                at:settledAt,
                sourceIds:[],
                emitEvent:emitLifeEvent,
              });
            }
          } else {
            await this.recordSettledLifeReceipt(id,{
              root:draft.sourceMessageIds?.[0]||draft.id,
              kind:'chat',
              receiptId:result.newMessageIds[0],
              at:settledAt,
              sourceIds:draft.sourceMessageIds??[],
              emitEvent:emitLifeEvent,
            });
          }
        } catch(error) {
          this.ctx.logger.warn('COMPANION_LIFE_SETTLE_FAILED: '+(error?.code||error?.name||'unknown'));
        }
      }
      // A slow notification bridge must not prolong the visible typing state
      // after the chat message itself has already been committed.
      await onCommitted?.(result);
      return {...result,notification:await this.deliverNotifications(id,{alertMessageId:alert?result.newMessageIds?.[0]:undefined})};
    }
    finally {
      if(state.publishAbort===publishAbort)state.publishAbort=null;
      if(state.publishingDraftId===draft.id)state.publishingDraftId=null;
      finish();
    }
  }
  async recoverReply(id) {
    const finish=this.beginChat(id),cancelRevision=this.state(id).chatCancelRevision;
    try {
    const state=this.state(id),saved=await this.store.getState(id),draft=saved.replyDraft;
    if(cancelRevision!==state.chatCancelRevision)return;
    if(!draft)return await this.flush(id);
    const abort=new AbortController();state.replyAbort=abort;state.phase='typing';this.emit(id,'status');
    const delivered=await this.publish(id,draft,AbortSignal.any([abort.signal,this.lifetime.signal]),{alert:false});
    for(const messageId of draft.sourceMessageIds)state.admitted.delete(messageId);
    state.pending=await this.activePending(id,(await this.store.getState(id)).pendingMessageIds??[]);
    state.inFlightIds=[];state.phase='idle';delete state.error;
    await this.store.updateState(id,{chatNeedsReset:state.pending.length>0});
    this.emit(id,'status');if(state.pending.length)return await this.flush(id);
    } finally {finish();}
  }
  notificationPreview(message) {
    if(message.text?.trim())return [...message.text].slice(0,2000).join('');
    const copy=this.copy();
    return message.type==='sticker'?copy.notificationSticker:message.type==='image'?copy.notificationImage
      :message.type==='voice'?copy.notificationVoice:message.type==='file'?copy.notificationFile:copy.notificationMessage;
  }
  sendNotification(value) {
    this.lifetime.signal.throwIfAborted();
    const pending=Promise.resolve().then(()=>this.notify(value,this.lifetime.signal));
    this.background.add(pending);
    pending.finally(()=>this.background.delete(pending)).catch(()=>{});
    return pending;
  }
  deliverNotifications(id,{alertMessageId}={}) {
    const deliveries=this.notificationDeliveries??=new Map(),previous=deliveries.get(id)??Promise.resolve();
    const pending=previous.catch(()=>{}).then(async()=>{
      try {
        if(this.closed)return {status:'stopped'};
        for(const messageId of await this.store.pendingNotificationRemovals(id)) {
          try {
            const {unreadCount}=await this.store.notificationReadState(id);
            const notice=await this.sendNotification({operation:'companionRemove',companionId:id,messageId,unreadCount});
            if(['failed','unknown','dispatching'].includes(notice?.status))throw Object.assign(new Error('Notification cleanup is pending'),{code:'COMPANION_NOTICE_CLEANUP_PENDING'});
            await this.store.acknowledgeNotificationRemovals(id,[messageId]);
          } catch(error) {
            this.ctx.logger.warn('COMPANION_NOTICE_REMOVE_FAILED: '+(error.code||error.name));
            return {status:'failed',reason:'notification_removal'};
          }
        }
        const messages=await this.store.pendingNotifications(id);
        if(!messages.length)return {status:'unchanged'};
        const profile=await this.store.getProfile(id),name=localizedProfile(profile,this.locale()).name;
        let result={status:'unchanged'};
        for(const {message,sequence} of messages) {
          const {throughSequence,unreadCount}=await this.store.notificationReadState(id);
          try {
            const notice=await this.sendNotification({operation:'companion',companionId:id,name,messageId:message.id,
              sequence,sentAt:Date.parse(message.createdAt),text:this.notificationPreview(message),throughSequence,unreadCount,
              alert:message.id===alertMessageId,...(profile.avatar?{avatar:profile.avatar}:{})});
            result=notice??{status:'published'};
            if(['failed','unknown','dispatching'].includes(notice?.status))break;
            await this.store.acknowledgeNotifications(id,[message.id]);
          } catch(error) {
            result={status:'failed'};
            this.ctx.logger.warn('COMPANION_NOTICE_FAILED: '+(error.code||error.name));
            break;
          }
        }
        return result;
      } catch(error) {
        this.ctx.logger.warn('COMPANION_NOTICE_FAILED: '+(error.code||error.name));
        return {status:'failed'};
      }
    });
    deliveries.set(id,pending);
    this.background.add(pending);
    pending.finally(()=>{this.background.delete(pending);if(deliveries.get(id)===pending)deliveries.delete(id);}).catch(()=>{});
    return pending;
  }
  async syncReadNotifications(id,read) {
    try {
      read??=await this.store.notificationReadState(id);
      return await this.sendNotification({operation:'companionRead',companionId:id,...read});
    } catch(error) {
      this.ctx.logger.warn('COMPANION_NOTICE_READ_FAILED: '+(error.code||error.name));
      return {status:'failed'};
    }
  }
  async markRead(id,messageId) {
    if(this.closed)fail('COMPANION_CLOSED');
    const result=await this.store.markRead(id,messageId);
    await this.syncReadNotifications(id,{throughSequence:result.throughSequence,unreadCount:result.unreadCount});
    this.emit(id,'read');
    return result;
  }
  async finishTurn(owner,event) {
    const finish=owner.kind==='chat'?this.beginChat(owner.companionId):()=>{};
    try {
    if(this.closed||this.ctx.get('droyLifecycle')?.stopping)return;
    const id=owner.companionId,state=this.state(id);
    const turnAction=state.turnAction??null;
    const lifeBatchId=state.proactiveIntent?.lifeBatchId??null;
    this.contextTrace.emit('turn-end',owner.sessionId,{finish:event.data?.reason?.kind,action:turnAction??'none',pending:state.pending.length,delivered:state.delivered??0,error:event.data?.reason?.error?.code});
    if (owner.kind === 'work') {
      const result=state.workResults?.get(owner.sessionId);
      const completed=event.data?.reason?.kind === 'completed' && typeof result === 'string';
      const taskMessage=await this.store.getMessage(id,owner.taskId);
      if (taskMessage) {
        if(taskMessage.contextExcluded){state.workTasks.delete(owner.taskId);state.workResults?.delete(owner.sessionId);return;}
        const cancelled=state.chatCancelRequested||state.stopPending||taskMessage.task?.cancelRequested
          ||['cancelling','cancelled'].includes(taskMessage.task?.state);
        const task={...taskMessage.task,state:cancelled?'cancelled':completed?'completed':isAborted(event.data?.reason)?'cancelled':'failed',
          summary:cancelled?'':result || '',...(cancelled?{cancelRequested:true}:{})};
        const sources=this.contextSources.get(owner.sessionId)??{};
        const updated=await this.store.updateMessage(id,owner.taskId,{task,status:cancelled?'sent':'received',...sources,
          contextSourceIds:[...new Set([...(taskMessage.contextSourceIds??[]),...(sources.contextSourceIds??[])])]}); this.emit(id);
        state.workResults?.delete(owner.sessionId);
        state.workTasks.delete(owner.taskId);
        if(!cancelled&&completed) {
          const settledAt=(await this.rawClock().catch(()=>null))?.now??Date.now();
          await this.checkpointLifeForTurn(id,{now:settledAt}).catch(()=>{});
          await this.recordSettledLifeReceipt(id,{
            root:owner.taskId,
            kind:'work',
            receiptId:owner.sessionId,
            at:settledAt,
            sourceIds:[],
          }).catch(()=>{});
        }
        if(!cancelled)await this.enqueue(id,updated);
      }
      state.workTasks.delete(owner.taskId);state.workResults?.delete(owner.sessionId);this.activityChanged();
      return;
    }
    if(state.chatCancelRequested||state.stopPending)return;
    const activeLive=this.live.get(id);
    if(activeLive&&activeLive.id!==owner.sessionId)return;
    const agent=activeLive??this.restrictedAgents.get(owner.sessionId);
    const completed=event.data?.reason?.kind==='completed',aborted=isAborted(event.data?.reason);
    const receipt=state.receipt,inputs=[...(state.inFlightIds??[])];
    const steered=new Set(state.steeredIds??[]),quieted=new Set(state.quietSources??[]),handled=new Set(state.handledSources??[]);
    const wasProactive=Boolean(state.proactiveIntent);
    state.receipt=null;state.turnAction=null;state.steeredIds?.clear();state.quietSources?.clear();state.handledSources?.clear();
    const pendingBefore=state.pending.map(item=>item.id),inboxIdsBefore=this.inboxPendingIds(id,agent);
    const hasInboxBefore=Boolean(agent?.inbox?.hasPending)||inboxIdsBefore.size>0;
    const hasPartialCoverage=(receipt?.count??0)>0||quieted.size>0||handled.size>0;
    const silentText=completed&&!hasPartialCoverage&&!wasProactive&&plannerEmittedSilentText(agent,event.data?.turn);
    const uncovered=[],freshRequeue=[],exhaustedUnanswered=[];
    state.unansweredRecovery??=new Map();
    if(completed) {
      for(const source of inputs) {
        if(receipt?.sources?.has(source)||quieted.has(source)||handled.has(source))continue;
        const record=await this.store.getMessage(id,source);
        if(record?.status!=='received'||record.contextExcluded)continue;
        if(steered.has(source)||hasPartialCoverage) {
          uncovered.push(source);
        } else if(!wasProactive&&(silentText||explicitUserPrompt(record))) {
          const attempts=state.unansweredRecovery.get(source)??0;
          if(attempts>=1)exhaustedUnanswered.push(source);
          else {
            state.unansweredRecovery.set(source,attempts+1);
            uncovered.push(source);
            freshRequeue.push(source);
          }
        }
      }
    }
    const uncoveredSet=new Set(uncovered),exhaustedSet=new Set(exhaustedUnanswered);
    const consumedList=inputs.filter(source=>!uncoveredSet.has(source)&&!exhaustedSet.has(source));
    for(const source of consumedList)state.unansweredRecovery.delete(source);
    if (!state.pending.length && !hasInboxBefore && !uncovered.length && !exhaustedUnanswered.length && state.phase !== 'waiting') { state.phase='idle'; this.emit(id,'status'); }
    if(state.resetAfterTurn) {
      state.resetAfterTurn=false;state.inFlightIds=[];state.inboxBatches?.clear();await this.resetChat(id);
      state.pending=await this.activePending(id,(await this.store.pendingMessages(id)).map(item=>item.id));
      if(state.pending.length)state.timer=setTimeout(()=>this.flush(id).catch(error=>this.report(id,error)),this.options.debounceMs);
      return;
    }
    const savedBeforeLife=await this.store.getState(id);
    if(lifeBatchId&&completed&&!aborted&&!(receipt?.count)&&turnAction!=='reply'&&!savedBeforeLife.replyDraft&&!state.pending.length&&!hasInboxBefore&&!state.stopPending&&!state.chatCancelRequested) {
      const fallback=await this.tryLifeFeedbackReply(owner,lifeBatchId,state.revision,this.lifetime.signal);
      if(fallback?.delivered) {
        state.proactiveIntent=null;
      }
    }
    state.proactiveIntent=null;
    const saved=await this.store.getState(id);
    if(lifeBatchId&&saved.replyDraft?.proactive?.lifeBatchId!==lifeBatchId) {
      try{this.lifeCheckIn?.finishBatch(id,lifeBatchId,turnAction==='quiet'?'quiet':completed?'completed':'failed');}
      catch{this.ctx.logger.warn('LIFE_FINISH_BATCH_FAILED');}
    }
    const remaining=!completed||uncovered.length>0||exhaustedUnanswered.length>0||this.contextTrace.enabled()?await this.store.pendingMessages(id):[];
    if(state.chatCancelRequested||state.stopPending)return;
    const inboxIdsNow=this.inboxPendingIds(id,agent),inputSet=new Set(inputs);
    const accountedPending=new Set([...pendingBefore,...state.pending.map(item=>item.id),...inboxIdsBefore,...inboxIdsNow,
      ...(state.inFlightIds??[]).filter(source=>!inputSet.has(source))]);
    const allPendingAccounted=remaining.every(item=>accountedPending.has(item.id))
      &&(saved.pendingMessageIds??[]).every(source=>accountedPending.has(source));
    // publishReply returns only after stable message IDs and completeInputs
    // have committed. A later Planner failure cannot undo that transaction.
    const settled=!completed&&!aborted&&receipt?.count>0&&!saved.replyDraft
      &&allPendingAccounted
      &&inputs.every(source=>receipt.sources.has(source))
      &&(await Promise.all(inputs.map(source=>this.store.getMessage(id,source)))).every(m=>m?.status==='sent');
    this.contextTrace.emit('delivery',owner.sessionId,{committed:receipt?.count??0,pending:remaining.length,
      draftParts:saved.replyDraft?.parts.length??0,recovery:!!settled||freshRequeue.length>0,uncovered:uncovered.length+exhaustedUnanswered.length,steered:steered.size,quieted:quieted.size,
      chatQuiet:this.chatExecution(id).quiescent,globalQuiet:this.execution(id).quiescent});
    if(state.chatCancelRequested||state.stopPending)return;
    const successful=(completed||settled)&&!saved.replyDraft&&!exhaustedUnanswered.length;
    if(successful) {
      state.waitCount=0;state.proactiveIntent=null;this.turnMemories.delete(owner.sessionId);this.turnProfiles.delete(owner.sessionId);
      const consumed=new Set(consumedList);
      state.inFlightIds=(state.inFlightIds??[]).filter(source=>!consumed.has(source)&&!uncoveredSet.has(source));
      for(const messageId of consumed)state.admitted.delete(messageId);
      for(const messageId of uncovered)state.admitted.delete(messageId);
      if(completed&&consumed.size)await this.store.completeInputs(id,[...consumed]);
      if(!state.inFlightIds.length&&!state.pending.length&&!uncovered.length&&!this.inboxPendingIds(id,agent).size&&!agent?.inbox?.hasPending)
        await this.store.updateState(id,{chatNeedsReset:false});
    } else if(exhaustedUnanswered.length) {
      state.inFlightIds=(state.inFlightIds??[]).filter(source=>!exhaustedSet.has(source));
      for(const messageId of exhaustedUnanswered){state.admitted.delete(messageId);state.unansweredRecovery.delete(messageId);}
      this.report(id,{code:'COMPANION_REPLY_REQUIRED'});
    } else if(!aborted)this.report(id,{code:'COMPANION_MODEL_FAILED'});
    // When a turn ends in error or completes with unclaimed steered inputs,
    // AgentLoop can exit its driver without waking for inbox copies. Wake them
    // on a successful turn, or drop orphaned copies on an unsettled failure so
    // durable retry will not duplicate.
    if(!aborted&&agent?.inbox&&typeof agent.inbox.clear==='function') {
      if((!completed||uncovered.length>0||agent.inbox.hasPending)&&agent.status==='running'&&typeof agent.whenIdle==='function'
        &&agent.session?.snapshotEvents?.().findLast(e=>e.type==='turn/start')?.data?.turn===event.data?.turn) {
        await agent.whenIdle().catch(()=>{});
      }
      if(!this.closed&&!state.stopPending&&!state.chatCancelRequested&&agent.status==='idle'&&agent.inbox.hasPending) {
        if(successful) {
          const queued=[...(agent.inbox.nextStep??[]),...(agent.inbox.nextTurn??[])];
          if(queued.length) {
            agent.inbox.clear();
            state.turnAction=null;state.receipt=null;state.steeredIds?.clear();state.quietSources?.clear();state.handledSources?.clear();
            state.phase='thinking';this.emit(id,'status');
            for(const item of queued)agent.followup(item);
          }
        } else if(!completed) {
          for(const inboxId of [...(state.inboxBatches?.keys()??[])]) {
            agent.inbox.remove?.(inboxId);
            state.inboxBatches.delete(inboxId);
          }
        }
      }
    }
    let requeued=false;
    if(successful&&uncovered.length&&!this.closed&&!state.stopPending&&!state.chatCancelRequested) {
      const stillPending=await this.activePending(id,uncovered);
      const alreadyQueued=new Set([...state.pending.map(item=>item.id),...this.inboxPendingIds(id,agent),...(state.inFlightIds??[])]);
      const toRequeue=stillPending.filter(item=>!alreadyQueued.has(item.id));
      if(toRequeue.length) {
        requeued=true;
        if(freshRequeue.length)state.recoveryHintPending=true;
        state.pending.unshift(...toRequeue);
        state.phase='thinking';this.emit(id,'status');
        clearTimeout(state.timer);
        state.timer=setTimeout(()=>this.flush(id).catch(error=>this.report(id,error)),0);
      }
    }
    if(successful&&!requeued) {
      // Check high-water event threshold for safe idle epoch rotation (P0b)
      const sessionEvents=agent?.session?.snapshotEvents?.();
      if(Array.isArray(sessionEvents)&&sessionEvents.length>=(this.options.epochHighWaterEvents??20000)) {
        this.markEpochNeeded(agent,{reason:'high_water'});
      }
      if(this.epochNeeded.has(id)&&!state.pending.length&&!state.dispatching&&!this.inboxPendingIds(id,agent).size&&!agent?.inbox?.hasPending) {
        const meta=this.epochNeeded.get(id);
        queueMicrotask(()=>{
          if(this.closed)return;
          const rotate=this.maybeRotateChatEpoch(id,{reason:meta?.reason??'high_water'});
          this.background.add(rotate);
          rotate.catch(()=>{}).finally(()=>this.background.delete(rotate));
        });
      }
      this.contextTrace.emit('learning-queued',owner.sessionId,{kind:'memory-learning'});
      this.learningPending.add(id);
      if(!state.pending.length&&!state.dispatching&&!this.inboxPendingIds(id,agent).size&&!agent?.inbox?.hasPending) {
        const task=this.learn(id);this.background.add(task);
        task.catch(error=>{if(!this.closed)this.ctx.logger.warn('COMPANION_LEARNING_FAILED: '+(error.code || error.message));})
          .finally(()=>this.background.delete(task));
      }
    }
    } finally {finish();}
  }
  learn(id) {
    if(this.closed)return Promise.resolve();
    const state=this.state(id);if(state.stopPending||state.chatCancelRequested)return Promise.resolve();
    if(state.learningPromise)return state.learningPromise;
    this.contextTrace.emit('learning-start',id,{kind:'memory-learning'});
    const controller=new AbortController(),startedAt=Date.now();
    this.learningSignals.set(id,controller);
    const task=(async()=>{
      let result,finish='completed',failure;
      try {
        const profile=await this.profileForUse(id,{requireModel:false}).catch(()=>null);
        this.learningRoutes.set(id,profile?.model??null);
        const signal=AbortSignal.any([this.lifetime.signal,controller.signal]);
        const budget=await this.contextBudget(id,signal).catch(()=>undefined);
        result=await this.learner.maintain(id,{signal,maxFactBatches:1,maxLanguageBatches:1,maxCompactBatches:1,maxContextTokens:budget});
        const failures=Object.values(result?.learningFailures??{}).filter(item=>Number.isFinite(item?.retryAt));
        const nextRetryAt=failures.length?Math.min(...failures.map(item=>item.retryAt)):null;
        if(nextRetryAt&&!this.closed&&!controller.signal.aborted) {
          finish='blocked';
          const [learningScope,blocked]=Object.entries(result.learningFailures).find(([,value])=>value.retryAt===nextRetryAt);
          failure={code:blocked.code,learningScope};
          this.learningPending.delete(id);
          this.maintenance.recovery('learning:'+id,nextRetryAt,()=>{
            this.learningPending.add(id);
            this.scheduleIdleEdges(id);
          },{unref:true});
        } else if(result?.hasMore&&!result.discarded&&!this.closed&&!controller.signal.aborted) {
          this.learningPending.add(id);
        } else if(!controller.signal.aborted) {
          this.learningPending.delete(id);
        }
        if(result?.discarded)finish='stale';
        if(!this.closed&&!controller.signal.aborted&&!result?.discarded&&(result?.learned||result?.compacted)) {
          const rootId='learn:'+(result.processedThrough??result.factsThrough??result.summaryThrough??startedAt);
          const settledAt=(await this.rawClock(signal).catch(()=>null))?.now??Date.now();
          await this.recordSettledLifeReceipt(id,{
            root:rootId,
            kind:'learning',
            receiptId:'learn:'+startedAt,
            at:settledAt,
            sourceIds:[],
          }).catch(()=>{});
        }
        if(!this.closed&&!controller.signal.aborted&&profile?.model) {
          await this.maybeRunAffectGrowthReview(id,profile,signal).catch(error=>{
            if(!this.closed&&error?.name!=='AbortError'&&error?.code!=='COMPANION_CANCELLED') {
              this.ctx.logger.warn('COMPANION_GROWTH_REVIEW_FAILED: '+(error?.code||error?.name||'unknown'));
            }
          });
        }
        // Decouple proactive schedule refresh from learning failure classification (C2).
        if(!this.closed&&!controller.signal.aborted) {
          await this.refreshProactiveSchedule(id).catch(error=>{
            if(!this.closed)this.ctx.logger.warn('COMPANION_PROACTIVE_REFRESH_FAILED: '+(error?.code||error?.name||'unknown'));
          });
        }
        return result;
      } catch(error) {
        failure=error;
        if(!this.closed&&!controller.signal.aborted&&error?.learningScope==='facts'&&Number.isFinite(error.retryAt)){
          this.learningPending.delete(id);
          this.maintenance.recovery('learning:'+id,error.retryAt,()=>{
            this.learningPending.add(id);
            this.scheduleIdleEdges(id);
          });
        }
        finish=controller.signal.aborted?(controller.signal.reason==='foreground_chat'?'yielded':'aborted')
          :this.lifetime.signal.aborted&&traceFailureCode(error)==='AbortError'?'aborted':'failed';
        if(controller.signal.aborted&&controller.signal.reason==='foreground_chat')return {yielded:true,hasMore:true};
        throw error;
      } finally {
        this.contextTrace.emit('learning-end',id,{kind:'memory-learning',finish,
          error:traceFailureCode(failure),learningScope:failure?.learningScope,hasMore:!!result?.hasMore,elapsedMs:Date.now()-startedAt});
        if(this.learningSignals.get(id)===controller)this.learningSignals.delete(id);
        this.learningRoutes.delete(id);
        state.learningPromise=null;
      }
    })();
    state.learningPromise=task;return task;
  }
  async maybeRunAffectGrowthReview(id,profile,signal) {
    const {enabled}=this.affectConfig(profile);
    if(!enabled||!this.affectStore||!profile?.model||this.closed||signal?.aborted||this.memoryManagement.has(id))return {skipped:true};
    const space=await this.memorySpaces?.current?.(id).catch(()=>null);
    if(space?.cloudRestore||['purging','purged'].includes(space?.state))return {skipped:true,reason:'fenced'};
    const saved=await this.store.getState(id);
    const expectedMemoryRevision=saved.memoryRevision??0;
    const expectedPersonaRevision=profile.personaRevision??1;
    const expectedConfigEpoch=this.affectStore.getConfigEpoch?.(id)??0;
    const now=(await this.rawClock(signal).catch(()=>null))?.now??Date.now();
    const read=this.affectStore.readState(id,{now,profile,memoryRevision:expectedMemoryRevision,personaRevision:expectedPersonaRevision});
    if(read.dirty)return {skipped:true,reason:'dirty'};
    const expectedGrowthRevision=read.state.growthRevision??0;
    const journal=this.affectStore.journalAdapter?.();
    const cooldownMs=this.options.growthCooldownMs??6*3600_000;
    const lastCooldown=journal?.get?.(id,'affect_growth_cooldown','last',expectedMemoryRevision);
    if(lastCooldown&&Number.isFinite(lastCooldown.at)&&(now-lastCooldown.at)<cooldownMs) {
      return {skipped:true,reason:'cooldown'};
    }
    // Only invoke background growth review when >=3 verified unused active affect roots with semantic excerpts span >=24h.
    const portable=this.affectStore.exportPortable(id);
    if(!portable||portable.events.length<GROWTH_LIMITS.minDistinctRoots)return {skipped:true,reason:'insufficient_evidence'};
    const forgotten=new Set(saved.forgottenMessageIds??[]);
    const usedRoots=new Set((portable.growthChanges??[]).flatMap(g=>g.sourceRoots??[]));
    const fresh=portable.events.filter(ev=>ev.stableRoot&&!usedRoots.has(ev.stableRoot)&&!forgotten.has(ev.stableRoot));
    const byRoot=new Map();
    for(const ev of fresh)if(!byRoot.has(ev.stableRoot))byRoot.set(ev.stableRoot,ev);
    const roots=[...byRoot.values()].sort((a,b)=>a.observedAt-b.observedAt);
    if(roots.length<GROWTH_LIMITS.minDistinctRoots)return {skipped:true,reason:'insufficient_fresh_roots'};
    if(roots.at(-1).observedAt-roots[0].observedAt<GROWTH_LIMITS.minSpanMs)return {skipped:true,reason:'span_too_short'};

    const recentRoots=roots.slice(-12);
    const tail=await this.store.listTailMessagesWithSeq(id,{limit:80}).catch(()=>({rows:[]}));
    const replyByTarget=new Map();
    for(const row of tail.rows??[]) {
      const m=row?.message;
      if(m?.role==='assistant'&&m.replyTo&&!m.contextExcluded&&m.type!=='task'&&!forgotten.has(m.id))replyByTarget.set(m.replyTo,m);
    }
    const cleanExcerpt=text=>String(text??'').replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,160);
    const evidenceItems=[];
    for(const ev of recentRoots) {
      const userMsg=await this.store.getMessage(id,ev.stableRoot).catch(()=>null);
      if(!userMsg||userMsg.contextExcluded||userMsg.role==='system'||userMsg.type==='task')continue;
      const userExcerpt=cleanExcerpt(userMsg.text||userMsg.transcript||'');
      const assistantMsg=replyByTarget.get(ev.stableRoot);
      const assistantExcerpt=assistantMsg?cleanExcerpt(assistantMsg.text||''):'';
      evidenceItems.push({
        root:ev.stableRoot,
        at:ev.observedAt,
        kind:ev.kind,
        cues:ev.proposal?.cues??{},
        stance:ev.proposal?.stance??null,
        relationDelta:ev.proposal?.relationDelta??null,
        userExcerpt,
        ...(assistantExcerpt?{assistantExcerpt}:{}),
      });
    }
    if(evidenceItems.length<GROWTH_LIMITS.minDistinctRoots)return {skipped:true,reason:'insufficient_verified_evidence'};
    if(evidenceItems.at(-1).at-evidenceItems[0].at<GROWTH_LIMITS.minSpanMs)return {skipped:true,reason:'verified_span_too_short'};

    const locale=this.locale();
    const system=locale==='en'
      ?`Review repeated real interaction patterns and propose at most 1-2 cautious long-term habit shifts. Allowed traitKey values: ${[...ALLOWED_TRAIT_KEYS].join(', ')}. Output JSON only: {"changes":[{"traitKey":"...","targetValue":number(-0.6..0.6),"confidence":number(0..1),"sourceRoots":["..."],"earliestAt":ms,"latestAt":ms,"shortLabel":"short label"}]}. Return {"changes":[]} if evidence is weak.`
      :`根据跨日重复的真实互动模式，最多提出 1-2 项谨慎的长期表达习惯微调。允许的 traitKey：${[...ALLOWED_TRAIT_KEYS].join('、')}。仅输出 JSON：{"changes":[{"traitKey":"...","targetValue":数值(-0.6..0.6),"confidence":数值(0..1),"sourceRoots":["..."],"earliestAt":毫秒,"latestAt":毫秒,"shortLabel":"简短说明"}]}。证据不足时返回 {"changes":[]}。`;
    const providedRoots=evidenceItems.map(item=>item.root);
    const input={
      currentTraits:read.state.traits??{},
      evidence:evidenceItems,
    };
    const raw=await this.generate(profile,system,input,{signal,kind:'affect-growth',learningScope:'affect_growth',learningMaxTokens:512});
    signal?.throwIfAborted();
    const commitNow=(await this.rawClock(signal).catch(()=>null))?.now??Date.now();
    journal?.save?.(id,'affect_growth_cooldown','last',expectedMemoryRevision,{at:commitNow});

    if(this.closed||this.memoryManagement.has(id))return {skipped:true,reason:'fenced'};
    const spaceNow=await this.memorySpaces?.current?.(id).catch(()=>null);
    if(spaceNow?.cloudRestore||['purging','purged'].includes(spaceNow?.state))return {skipped:true,reason:'fenced'};
    const savedNow=await this.store.getState(id);
    const profileNow=await this.store.getProfile(id).catch(()=>null);
    const configEpochNow=this.affectStore.getConfigEpoch?.(id)??0;
    if(
      (savedNow?.memoryRevision??0)!==expectedMemoryRevision
      ||(profileNow?.personaRevision??1)!==expectedPersonaRevision
      ||configEpochNow!==expectedConfigEpoch
    ) {
      return {skipped:true,reason:'stale_fence'};
    }

    const forgottenNow=new Set(savedNow?.forgottenMessageIds??[]);
    const usableNow=await this.store.filterUsableSourceIds(id,providedRoots).catch(()=>null);
    if(!(usableNow instanceof Set))return {skipped:true,reason:'unverified_roots'};
    const verifiedRootsNow=providedRoots.filter(r=>!forgottenNow.has(r)&&usableNow.has(r));
    if(verifiedRootsNow.length<GROWTH_LIMITS.minDistinctRoots)return {skipped:true,reason:'unverified_roots'};

    let parsed;
    try {parsed=JSON.parse(String(raw).trim().replace(/^```(?:json)?\s*/iu,'').replace(/\s*```$/u,''));}
    catch {return {skipped:true,reason:'invalid_json'};}
    if(!Array.isArray(parsed?.changes)||!parsed.changes.length)return {skipped:true,reason:'no_changes'};
    const reviewId=`growth-rev:${expectedGrowthRevision}:${evidenceItems.at(-1).root}`;
    const applied=this.affectStore.applyGrowthReview(id,{
      reviewId,
      changes:parsed.changes,
      allowedRoots:verifiedRootsNow,
      expectedGrowthRevision,
      expectedMemoryRevision,
      expectedPersonaRevision,
      expectedConfigEpoch,
      profile:profileNow,
      now:commitNow,
    });
    if(applied.status==='applied')this.emit(id,'affect',{affectRevision:applied.state.affectRevision,growthRevision:applied.state.growthRevision});
    return applied;
  }
  async startWork(id,{title,goal,taskId:existingTaskId}) {
    const state=this.state(id),revision=state.chatCancelRevision;
    const current=()=>!this.closed&&!state.stopPending&&!state.chatCancelRequested&&state.chatCancelRevision===revision;
    if(!current())fail('COMPANION_CANCELLED');
    state.turnAction='work';
    if(existingTaskId) {
      const existing=await this.store.getMessage(id,existingTaskId);
      if(!existing?.task)fail('COMPANION_TASK_NOT_FOUND');
      const owner=await this.store.sessionOwner(existing.task.sessionId);
      if(owner?.companionId!==id||owner.kind!=='work')fail('COMPANION_TASK_NOT_FOUND');
      const invalid=(await this.store.getState(id)).invalidSessionIds??[];
      if(!current())fail('COMPANION_CANCELLED');
      if(!invalid.includes(owner.sessionId)) {
        state.workTasks.set(existingTaskId,owner.sessionId);
        try {
        const agent=await this.agent(id,{kind:'work',sessionId:owner.sessionId,taskId:existingTaskId});
        if(!current())fail('COMPANION_CANCELLED');
        const task={...existing.task,state:'running',summary:'',cancelRequested:false,goal:[existing.task.goal,goal].filter(Boolean).join('\n\n')};
        await this.store.updateMessage(id,existingTaskId,{task,status:'sent'});
        if(!current())fail('COMPANION_CANCELLED');
        this.state(id).workResults?.delete(owner.sessionId);
        if(agent.status==='running')agent.steer(message(goal));else agent.followup(message(goal));
        this.emit(id);return {taskId:existingTaskId,sessionId:agent.id,title:task.title,state:'running'};
        } catch(error) {
          const cancelled=!current()||error.code==='COMPANION_CANCELLED';
          await this.store.updateMessage(id,existingTaskId,{task:{...existing.task,state:cancelled?'cancelled':'failed',summary:'',
            ...(cancelled?{cancelRequested:true}:{error:error.code||error.message})},status:'sent'});
          state.workTasks.delete(existingTaskId);throw error;
        }
      }
    }
    const sessionId=randomUUID(),taskId=randomUUID();
    const task={id:taskId,sessionId,title,goal,state:'running',summary:''};
    const chatId=(await this.store.getProfile(id)).chatSessionId;
    if(!current())fail('COMPANION_CANCELLED');
    state.workTasks.set(taskId,sessionId);
    let appended=false;
    try {
      await this.store.appendMessage(id,{id:taskId,role:'assistant',type:'task',text:title,task,status:'sent',...this.contextSources.get(chatId)});
      appended=true;this.emit(id);
      if(!current())fail('COMPANION_CANCELLED');
      const agent=await this.agent(id,{kind:'work',sessionId,taskId});
      if(!current())fail('COMPANION_CANCELLED');
      task.sessionId=agent.id;
      await this.store.updateMessage(id,taskId,{task});
      if(!current())fail('COMPANION_CANCELLED');
      agent.followup(message(goal)); this.emit(id);
      return {taskId,sessionId:agent.id,title,state:'running'};
    } catch(error) {
      const cancelled=!current()||error.code==='COMPANION_CANCELLED';
      if(appended)await this.store.updateMessage(id,taskId,{task:{...task,state:cancelled?'cancelled':'failed',
        ...(cancelled?{cancelRequested:true}:{error:error.code || error.message})}});
      state.workTasks.delete(taskId);
      this.emit(id);throw error;
    }
  }
  async resumeWork(owner) {
    if(this.closed)return;
    const id=owner.companionId,state=this.state(id),revision=state.chatCancelRevision;
    const current=()=>!this.closed&&!state.stopPending&&!state.chatCancelRequested&&state.chatCancelRevision===revision;
    const item=await this.store.getMessage(id,owner.taskId);
    if(!item?.task||item.contextExcluded){state.workTasks.delete(owner.taskId);return;}
    if(!current()||item.task.cancelRequested||item.task.state==='cancelling') {
      await this.store.updateMessage(id,item.id,{task:{...item.task,state:'cancelled',summary:'',cancelRequested:true},status:'sent'});
      state.workTasks.delete(owner.taskId);return;
    }
    if(!['running','queued'].includes(item.task.state)){state.workTasks.delete(owner.taskId);return;}
    try {
      state.workTasks.set(owner.taskId,owner.sessionId);
      const agent=await this.agent(id,{kind:'work',sessionId:owner.sessionId,taskId:owner.taskId});
      const latest=await this.store.getMessage(id,owner.taskId);
      if(!current()||latest?.task?.cancelRequested) {
        if(latest?.task)await this.store.updateMessage(id,item.id,{task:{...latest.task,state:'cancelled',summary:'',cancelRequested:true},status:'sent'});
        state.workTasks.delete(owner.taskId);return;
      }
      agent.followup(message(JSON.stringify({internalWorkContinuation:{taskId:item.id,goal:item.task.goal??item.task.title,
        instruction:this.copy().resumeWork}})));
    }catch(error) {
      if(this.closed)throw error;
      if(!current()||error.code==='COMPANION_CANCELLED') {
        await this.store.updateMessage(id,item.id,{task:{...item.task,state:'cancelled',summary:'',cancelRequested:true},status:'sent'});
        state.workTasks.delete(owner.taskId);return;
      }
      state.workTasks.delete(owner.taskId);
      const saved=await this.store.updateMessage(id,item.id,{task:{...item.task,state:'failed',summary:'',error:error.code??'COMPANION_WORK_INTERRUPTED'},status:'received'});
      await this.enqueue(id,saved);throw error;
    }
  }
  async refreshProactiveSchedule(id) {
    const revision=this.state(id).revision,profile=await this.profileForUse(id,{requireModel:false});
    if(!profile.settings.proactiveEnabled)return;
    const saved=await this.store.getState(id),clock=await this.clock();
    const {context}=await this.proactiveContext(id,profile,saved,clock);
    if(this.closed||this.state(id).revision!==revision)return;
    const at=proactiveNextCheckAt(context);
    await this.store.updateState(id,{proactiveNextAt:at});this.scheduleProactive(id,at);
  }
  async proactiveContext(id,profile,saved,clock) {
    const now=Date.parse(clock.currentTime),messages=[];let before;
    // A bounded observation window is reported to the model as observed data.
    for(let pageNumber=0;pageNumber<5;pageNumber++) {
      const page=await this.store.listMessages(id,{limit:200,...(before?{before}:{})});
      messages.unshift(...page.messages);
      if(!page.hasMore||!page.nextBefore||page.messages.some(item=>Date.parse(item.createdAt)<now-7*86400000))break;
      before=page.nextBefore;
    }
    const events=profile.settings.memoryEnabled?await this.learner.activeEvents(id,{signal:this.lifetime.signal}):[];
    const known=new Set(messages.map(item=>item.id));
    for(const source of new Set(events.flatMap(item=>item.sourceIds??[])))if(!known.has(source)&&!source.startsWith('memory:')) {
      const item=await this.store.getMessage(id,source);if(item)messages.push(item);
    }
    const visible=[],baseline=Number((saved.forgottenThrough??'seq:0').slice(4));
    for(const item of messages)if(!item.contextExcluded&&!saved.forgottenMessageIds?.includes(item.id)) {
      const cursor=await this.store.getMessageCursor(id,item.id);
      if(cursor&&Number(cursor.slice(4))>baseline)visible.push(item);
    }
    const records=profile.settings.memoryEnabled?(await(await this.memory(id)).query({states:['active'],limit:80,maxBytes:60000})).items:[],memories=[];
    for(const record of records) {
      if(record.companionId!==id)fail('COMPANION_SOURCE_SCOPE');
      if(record.state!=='active'||!record.payload||record.validFrom&&Date.parse(record.validFrom)>now
        ||record.validUntil&&Date.parse(record.validUntil)<=now)continue;
      if(!await this.learner.hasExcludedSources(id,record.sourceRefs,saved,{memoryRefs:true}))memories.push(record);
    }
    let recentOtherContactAt;
    for(const other of await this.store.profiles())if(other.id!==id) {
      const contact=(await this.store.getState(other.id)).proactiveLastContactAt;
      if(contact&&(!recentOtherContactAt||Date.parse(contact)>Date.parse(recentOtherContactAt)))recentOtherContactAt=contact;
    }
    return {context:buildProactiveContext({profile:localizedProfile(profile,this.locale()),messages:visible,memories,events,state:saved,
      now,timeZone:clock.timeZone,recentOtherContactAt}),memories};
  }
  async considerProactive(id) {
    const state=this.state(id),revision=state.revision,saved=await this.store.getState(id);
    const profile=await this.profileForUse(id,{requireModel:false}),clock=await this.clock();
    if(!profile.settings.proactiveEnabled||!profile.model||!saved.lastUserAt)return new Date(Date.now()+3600000).toISOString();
    const {context,memories}=await this.proactiveContext(id,profile,saved,clock);
    const fallback=proactiveNextCheckAt(context);
    if(this.closed||state.stopPending||state.revision!==revision||state.phase!=='idle'||state.pending.length||state.dispatching
      ||this.proactiveConsidering||[...this.states.entries()].some(([other,live])=>other!==id&&live.proactiveIntent)||isQuietTime(profile.settings.quietHours,new Date(clock.currentTime),clock.timeZone))return fallback;
    this.proactiveConsidering=id;
    const controller=new AbortController();state.proactiveAbort=controller;
    const signal=AbortSignal.any([controller.signal,this.lifetime.signal]);
    try {
      const decision=parseProactiveDecision(await this.generate(profile,proactiveDecisionPrompt(this.locale()),context,{signal,kind:'proactive'}),context);
      signal.throwIfAborted();
      const current=await this.store.getState(id);
      if(state.revision!==revision||(current.memoryRevision??0)!==(saved.memoryRevision??0))return fallback;
      const nextAt=proactiveNextCheckAt(context,decision);
      await this.store.updateState(id,{proactiveDecision:{action:decision.action,kind:decision.kind,
        sourceIds:decision.sourceIds,candidateId:decision.candidateId??null,consideredAt:clock.currentTime},
        proactiveFailures:0,proactiveError:null});
      if(decision.action==='contact')await this.wake(id,{kind:'proactive',decision,expectedRevision:revision,
        expectedMemoryRevision:saved.memoryRevision??0,expectedPersonaRevision:profile.personaRevision??1,
        sourceIds:decision.sourceIds,evidence:context.evidence.filter(item=>decision.sourceIds.includes(item.id)),
        memories:memories.filter(item=>decision.sourceIds.includes('memory:'+item.recordId))});
      return nextAt;
    } finally {
      if(state.proactiveAbort===controller)state.proactiveAbort=null;
      if(this.proactiveConsidering===id)this.proactiveConsidering=null;
      this.scheduleIdleEdges(id);
    }
  }
  scheduleProactive(id,nextAt) {
    const state=this.state(id),cancelRevision=state.chatCancelRevision;clearTimeout(state.proactiveTimer);
    if(this.closed)return;
    const next=Date.parse(nextAt||'');
    const deadline=Number.isFinite(next)?next:Date.now()+this.options.proactiveIntervalMs;
    state.proactiveTimer=this.maintenance.proactive(id,deadline,async()=>{
      if(state.stopPending||state.chatCancelRevision!==cancelRevision)return;
      let at,removed=false;
      try {at=await this.considerProactive(id);}
      catch(error) {
        if(!this.closed&&error.name!=='AbortError'&&error!=='new_message') {
          this.ctx.logger.warn('COMPANION_PROACTIVE_FAILED: '+(error.code||error.name));
          try {
            const current=await this.store.getState(id),failures=(current.proactiveFailures??0)+1;
            await this.store.updateState(id,{proactiveFailures:failures,proactiveError:error.code||error.name});
            at=new Date(Date.now()+Math.min(3600000,300000*2**Math.min(failures-1,4))).toISOString();
          }catch(storageError) {
            removed=storageError.code==='COMPANION_NOT_FOUND';
            if(!removed)this.ctx.logger.warn('COMPANION_PROACTIVE_STATE_FAILED: '+(storageError.code||storageError.name));
          }
        }
      } finally {
        if(!this.closed&&!removed&&state.chatCancelRevision===cancelRevision) {
          at??=new Date(Date.now()+this.options.proactiveIntervalMs).toISOString();
          try {await this.store.updateState(id,{proactiveNextAt:at});}
          catch(error) {removed=error.code==='COMPANION_NOT_FOUND';if(!removed)this.ctx.logger.warn('COMPANION_PROACTIVE_STATE_FAILED: '+(error.code||error.name));}
          if(!this.closed&&!removed)this.scheduleProactive(id,at);
        }
      }
    });
  }
  scheduleWait(id,saved) {
    const state=this.state(id); clearTimeout(state.waitTimer);state.chatWaitScheduled=false;
    this.maintenance.cancelRecovery('wait:'+id);
    if (!saved.waitingUntil || !saved.pendingIntent) return;
    const deadline=Date.parse(saved.waitingUntil);
    if (!Number.isFinite(deadline)) return;
    state.chatWaitScheduled=true;
    state.waitTimer=this.maintenance.recovery('wait:'+id,deadline,()=>{state.chatWaitScheduled=false;return this.wake(id,saved.pendingIntent).catch(error=>this.report(id,error));},{unref:true});
  }
  lifeGiftPartnerVisible(id,batchId) {
    if(!batchId?.startsWith('gift-'))return true;
    return this.store.circleDirectory(this.locale()).some(p=>p.id===id&&!p.hidden);
  }
  async wake(id,intent) {
    const finish=this.beginChat(id);
    try {
    if (this.closed||this.state(id).stopPending) return false;
    const live=this.state(id),revision=intent.expectedRevision??live.revision,continuingWait=intent.kind==='wait';
    const lifeBatchId=intent.kind==='life_check_in'?intent.lifeBatchId:null;
    if(intent.kind==='life_check_in'&&(!lifeBatchId||!this.lifeGiftPartnerVisible(id,lifeBatchId)||!this.lifeCheckIn?.validBatch(id,lifeBatchId)||live.chatCancelRequested||live.proactiveIntent))return false;
    if(live.revision!==revision)return false;
    const saved=continuingWait?await this.store.getState(id):null;
    if(continuingWait&&(!saved.waitingUntil||JSON.stringify(saved.pendingIntent)!==JSON.stringify(intent)))return;
    const profile=await this.store.getProfile(id);
    if(intent.expectedPersonaRevision!==undefined&&(profile.personaRevision??1)!==intent.expectedPersonaRevision)return false;
    if(intent.expectedMemoryRevision!==undefined&&((await this.store.getState(id)).memoryRevision??0)!==intent.expectedMemoryRevision)return false;
    const clock=await this.clock();
    if(!continuingWait&&(!profile.settings.proactiveEnabled||isQuietTime(profile.settings.quietHours,new Date(clock.currentTime),clock.timeZone)))return false;
    if(this.closed||live.revision!==revision)return false;
    const agent=await this.agent(id);
    if(this.closed||live.revision!==revision)return false;
    if(lifeBatchId&&(agent.status!=='idle'||live.pending.length||live.stopPending||live.chatCancelRequested||live.proactiveIntent||!this.lifeCheckIn?.validBatch(id,lifeBatchId)))return false;
    if(continuingWait) {
      let claimed=false;
      await this.store.updateState(id,current=>{
        if(this.closed||live.revision!==revision||current.waitingUntil!==saved.waitingUntil
          ||JSON.stringify(current.pendingIntent)!==JSON.stringify(intent))return {};
        claimed=true;return {waitingUntil:null,pendingIntent:null};
      });
      if(!claimed||this.closed||live.revision!==revision)return;
      live.chatWaitScheduled=false;
      const state=this.state(id);state.inFlightIds=[...new Set([...(intent.sourceMessageIds??[]),...state.pending.map(item=>item.id)])];
      state.pending=[];state.phase='thinking';
    }
    if(!continuingWait) {
      const latest=await this.store.getProfile(id);
      if(!latest.settings.proactiveEnabled||live.revision!==revision||live.pending.length
        ||intent.expectedPersonaRevision!==undefined&&(latest.personaRevision??1)!==intent.expectedPersonaRevision
        ||isQuietTime(latest.settings.quietHours,new Date((await this.clock()).currentTime),clock.timeZone))return false;
      if(lifeBatchId&&(agent.status!=='idle'||live.stopPending||live.chatCancelRequested||live.proactiveIntent||!this.lifeCheckIn?.validBatch(id,lifeBatchId)))return false;
      live.proactiveIntent={sourceIds:intent.sourceIds??[],decision:intent.decision??null,...(lifeBatchId?{lifeBatchId,completions:intent.completions}:{})};
      const current=await this.store.getState(id);
      if(live.revision!==revision||intent.expectedMemoryRevision!==undefined&&(current.memoryRevision??0)!==intent.expectedMemoryRevision){live.proactiveIntent=null;return false;}
      this.turnMemories.set(agent.id,{revision:revision+':'+(current.memoryRevision??0),items:intent.memories??[]});
    }
    const {memories:_memories,expectedRevision:_revision,expectedMemoryRevision:_memoryRevision,expectedPersonaRevision:_personaRevision,...publicIntent}=intent;
    if(lifeBatchId&&(this.closed||live.revision!==revision||live.pending.length||live.stopPending||live.chatCancelRequested||agent.status!=='idle'||!this.lifeCheckIn?.validBatch(id,lifeBatchId))){if(live.proactiveIntent?.lifeBatchId===lifeBatchId)live.proactiveIntent=null;return false;}
    const consideration=lifeBatchId?lifeFeedbackInstruction(this.locale())
      :(continuingWait?this.copy().waitResumed:this.copy().proactive);
    const input=message(JSON.stringify({internalIntent:publicIntent,consideration}));
    live.chatCancelRequested=false;
    if(lifeBatchId)live.replyAbort=null;
    if(agent.status==='running')agent.steer(input);else{live.turnAction=null;live.receipt=null;live.steeredIds?.clear();live.quietSources?.clear();live.handledSources?.clear();agent.followup(input);}
    if(lifeBatchId)return true;
    } finally {finish();}
  }
  async rawClock(signal=this.lifetime.signal) {
    const settings=await this.store.getSettings().catch(()=>({}));
    const current=this.options.getClock?await this.options.getClock(signal):{now:Date.now(),timeZone:settings.timeZone};
    return {
      now:Number.isFinite(current?.now)?current.now:Date.now(),
      timeZone:current?.timeZone??settings.timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone,
      elapsedRealtime:Number.isSafeInteger(current?.elapsedRealtime)?current.elapsedRealtime:null,
      bootCount:Number.isSafeInteger(current?.bootCount)?current.bootCount:null,
    };
  }
  async syncNativeReminder(operation,payload={},signal=this.lifetime.signal) {
    if(typeof this.options.reminders!=='function')return null;
    return this.options.reminders({operation,...payload},signal);
  }
  async invalidate(id,sourceIds,{reset=true,all=false,preserveMemorySources=false}={}) {
    const live=this.state(id);delete live.dynamicPending;live.revision++;live.replyAbort?.abort();live.publishAbort?.abort();live.waitAbort?.abort();live.proactiveAbort?.abort();live.proactiveIntent=null;this.learningSignals.get(id)?.abort();
    const {excludedIds,newlyExcluded}=await this.store.excludeDerivedMessages(id,sourceIds);
    const affected=[...new Set([...sourceIds,...excludedIds])];
    if(this.circleStore){
      const {circleDynamicDependency}=await import('../circle/dynamics.mjs');
      this.circleStore.forgetSources(id,affected.map(source=>circleDynamicDependency(id,source)));
      if(all){this.circleStore.forgetActor(id);this.circleRelations?.clear(id);}
    }
    this.learner.invalidate(id);
    if(all)await this.cancelReminders(id,{reason:'blocked'});
    else for(const source of affected)await this.cancelReminders(id,{sourceMessageId:source,reason:'blocked'});
    const state=await this.store.updateState(id,current=>({...withoutSources(current,affected),
      memoryRevision:(current.memoryRevision??0)+1,waitingUntil:null,pendingIntent:null,replyDraft:null,learningRetry:null,
      forgottenMessageIds:[...new Set([...(current.forgottenMessageIds??[]),...(preserveMemorySources?[]:sourceIds)])]}));
    if(this.affectStore) {
      const profile=await this.store.getProfile(id).catch(()=>null);
      const space=await this.memorySpaces?.current?.(id).catch(()=>null);
      const lifeSnap=this.affectStore.readPersonaLife?.(id);
      const lifeReceipts=this.affectStore.listLifeReceipts?.(id,{limit:512})??[];
      const lifeIds=[];
      if(lifeSnap?.publicState) {
        const ps=lifeSnap.publicState;
        if(Array.isArray(ps.signature?.sourceIds))lifeIds.push(...ps.signature.sourceIds);
        if(Array.isArray(ps.focus?.sourceIds))lifeIds.push(...ps.focus.sourceIds);
        for(const d of ps.dynamics??[])if(Array.isArray(d?.sourceIds))lifeIds.push(...d.sourceIds);
        for(const h of ps.history??[])if(Array.isArray(h?.sourceIds))lifeIds.push(...h.sourceIds);
      }
      for(const r of lifeReceipts)if(Array.isArray(r?.sourceIds))lifeIds.push(...r.sourceIds);
      const sourceUsable=await this.buildSourceUsable(id,state,[...affected,...lifeIds]).catch(()=>()=>false);
      const affectedSet=new Set(affected);
      const invNow=(await this.rawClock().catch(()=>null))?.now??Date.now();
      try {
        const inv=this.affectStore.invalidateSources(id,affected,{
          all,
          memoryRevision:state.memoryRevision??0,
          personaRevision:profile?.personaRevision??1,
          memorySpaceId:space?.memorySpaceId??'local',
          configEpoch:this.affectStore.getConfigEpoch?.(id)??0,
          affectEnabled:profile?.settings?.affectEnabled!==false,
          sourceUsable:sid=>!affectedSet.has(sid)&&sourceUsable(sid),
          profile,
          now:invNow,
        });
        if(inv?.invalidated||all)this.emit(id,'affect',{affectRevision:inv?.state?.affectRevision??0});
        if(inv?.invalidatedReceipts>0||inv?.invalidatedPublic||all)this.emit(id,'persona-life',{invalidated:true});
      } catch(error) {
        this.ctx.logger.warn('COMPANION_AFFECT_INVALIDATE_FAILED: '+(error?.code||error?.name||'unknown'));
      }
    }
    clearTimeout(this.state(id).waitTimer);this.state(id).chatWaitScheduled=false;this.state(id).replyAbort?.abort();
    this.maintenance.cancelRecovery('wait:'+id);
    const sources=new Set(affected),invalid=[];
    for(const owner of await this.store.listSessions(id,{kind:'work'})) {
      const used=state.sessionSources?.[owner.sessionId];
      if(all||used?.broadDependency&&affected.length||used?.hasSummary&&newlyExcluded||used?.messageIds.some(source=>sources.has(source))) {
        invalid.push(owner.sessionId);
        this.state(id).workResults?.delete(owner.sessionId);
        this.state(id).workReplyAborts.get(owner.sessionId)?.abort();
        const agent=this.live.get(owner.sessionId);
        if(agent){this.observeWorkIdle(id,agent);agent.cancel({kind:'user'});}
        this.state(id).workTasks.delete(owner.taskId);
        const taskMessage=owner.taskId?await this.store.getMessage(id,owner.taskId):null;
        if(taskMessage?.task&&['running','queued','cancelling'].includes(taskMessage.task.state))
          await this.store.updateMessage(id,owner.taskId,{task:{...taskMessage.task,state:'cancelled',summary:''}});
      }
    }
    await this.store.updateState(id,current=>({invalidSessionIds:[...new Set([...(current.invalidSessionIds??[]),...invalid])]}));
    const saved=await this.store.getState(id),pending=await this.activePending(id,saved.pendingMessageIds??[]),activeIds=new Set(pending.map(item=>item.id));
    this.state(id).pending=this.state(id).pending.filter(item=>activeIds.has(item.id));
    this.state(id).inFlightIds=(this.state(id).inFlightIds??[]).filter(messageId=>activeIds.has(messageId));
    for(const [inboxId,batch] of [...(this.state(id).inboxBatches??[])]) {
      const kept=batch.filter(messageId=>activeIds.has(messageId));
      if(kept.length)this.state(id).inboxBatches.set(inboxId,kept);else this.state(id).inboxBatches.delete(inboxId);
    }
    await this.store.updateState(id,{pendingMessageIds:pending.map(item=>item.id)});
    if(reset)await this.resetChat(id);
    return state;
  }
  async forget(id,input,{reset=true,requestMessageId}={}) {
    const result=await (await this.memory(id)).suppress({recordId:input.recordId,expectedRevisionId:input.expectedRevisionId,operationId:input.operationId??randomUUID()});
    const sourceIds=['memory:'+input.recordId,...result.suppressedSources.map(source=>source.replace('im:'+id+':','')),...(requestMessageId?[requestMessageId]:[])];
    await this.invalidate(id,sourceIds,{reset});
    this.emit(id); return result;
  }
  async reviseMemory(id,input) {
    const memory=await this.memory(id),old=await memory.get(input.recordId);
    const sourceIds=[...(old?['memory:'+old.recordId+':'+old.revisionId]:[]),...(old?.sourceRefs??[]).map(source=>source.replace('im:'+id+':',''))];
    const result=await memory.revise({...input,patch:{sourceRefs:[],assertion:'user_statement',actor:'user'}});
    await this.invalidate(id,sourceIds);this.emit(id);return result;
  }
  async removeMessage(id,messageId) {
    const current=await this.store.getMessage(id,messageId);
    let removed;
    if(current) {
      if((await this.store.pendingNotificationRemovals(id)).length>=200) {
        await this.deliverNotifications(id);
        if((await this.store.pendingNotificationRemovals(id)).length>=200)fail('COMPANION_NOTIFICATION_REMOVALS_PENDING');
      }
      await this.invalidate(id,[messageId],{preserveMemorySources:true});
      removed=await this.store.removeMessage(id,messageId);
      this.state(id).pending=this.state(id).pending.filter(item=>item.id!==messageId);
      await this.store.updateState(id,current=>({pendingMessageIds:(current.pendingMessageIds??[]).filter(value=>value!==messageId)}));
    }
    const notification=await this.deliverNotifications(id);
    this.emit(id);
    if(notification.reason==='notification_removal')fail('COMPANION_NOTIFICATION_REMOVE_FAILED');
    return removed??{removed:true};
  }
  async resetMemories(id) {
    fail('COMPANION_MEMORY_WORKBENCH_REQUIRED');
  }
  async clearMemoryContext(id,baseline) {
    await this.store.updateState(id,{expressions:[],jargon:[],jargonCandidates:[],impressions:[],forgottenThrough:baseline,
      learningCursor:baseline,factLearningCursor:baseline,factsThroughMessageId:null,events:[],summaryCursor:baseline,summary:'',summaryState:null,summaryThrough:null});
    await this.invalidate(id,[],{all:true});this.turnMemories.clear();this.emit(id);
  }
  // Strictly read-only D5 Persona Observation projection (0 DB writes, 0 LLM calls).
  async getAffectObservation(id,{now}={}) {
    const clock=this.options.getClock?await this.options.getClock(this.lifetime.signal).catch(()=>null):null;
    const effectiveNow=Number.isFinite(now)?now:(Number.isFinite(clock?.now)?clock.now:Date.now());
    return buildPersonaObservation({
      runtime:this,
      store:this.store,
      affectStore:this.affectStore,
      scheduler:this.scheduler,
      companionId:id,
      locale:this.locale(),
      now:effectiveNow,
    });
  }
  // Strictly read-only paginated D5 changes feed (0 DB writes, 0 LLM calls).
  async getAffectChanges(id,{kind='all',cursor=null,limit=10,now}={}) {
    const clock=this.options.getClock?await this.options.getClock(this.lifetime.signal).catch(()=>null):null;
    const effectiveNow=Number.isFinite(now)?now:(Number.isFinite(clock?.now)?clock.now:Date.now());
    return queryPersonaChanges({
      runtime:this,
      store:this.store,
      affectStore:this.affectStore,
      companionId:id,
      kind,
      cursor,
      limit,
      locale:this.locale(),
      now:effectiveNow,
    });
  }
  // Strictly read-only paginated V3.1 life/activity timeline feed (0 DB writes, 0 LLM calls).
  async getAffectTimeline(id,{kind='all',cursor=null,limit=10,now}={}) {
    const clock=this.options.getClock?await this.options.getClock(this.lifetime.signal).catch(()=>null):null;
    const effectiveNow=Number.isFinite(now)?now:(Number.isFinite(clock?.now)?clock.now:Date.now());
    return queryPersonaTimeline({
      runtime:this,
      store:this.store,
      affectStore:this.affectStore,
      companionId:id,
      kind,
      cursor,
      limit,
      locale:this.locale(),
      now:effectiveNow,
    });
  }
  async revertAffectGrowth(id,changeId) {
    if(!this.affectStore)fail('COMPANION_NOT_FOUND');
    const profile=await this.store.getProfile(id);
    const saved=await this.store.getState(id);
    const now=(await this.rawClock().catch(()=>null))?.now??Date.now();
    const result=this.affectStore.revertGrowthChange(id,changeId,{
      memoryRevision:saved.memoryRevision??0,
      personaRevision:profile.personaRevision??1,
      profile,
      now,
    });
    if(result.reverted)this.emit(id,'affect',{affectRevision:result.state?.affectRevision??0,growthRevision:result.state?.growthRevision??0});
    return {reverted:Boolean(result.reverted),growthRevision:result.state?.growthRevision??0};
  }
  async lifeContext(id,{profile,savedState}={}) {
    const prof=profile??await this.store.getProfile(id).catch(()=>null);
    const saved=savedState??await this.store.getState(id).catch(()=>({}));
    const space=await this.memorySpaces?.current?.(id,{inspectBinding:true}).catch(()=>null);
    const {enabled:affectEnabled}=this.affectConfig(prof);
    const configEpoch=this.affectStore?.getConfigEpoch?.(id)??0;
    const fence=buildLifeFence({
      companionId:id,
      memorySpaceId:space?.memorySpaceId??null,
      personaRevision:prof?.personaRevision??1,
      memoryRevision:saved?.memoryRevision??0,
      configEpoch,
      affectEnabled,
    });
    const clock=this.options.getClock
      ?await Promise.resolve(this.options.getClock(this.lifetime.signal)).catch(()=>null)
      :await this.clock?.(this.lifetime.signal).catch(()=>null);
    const zone=typeof clock?.timeZone==='string'&&clock.timeZone.trim()
      ?clock.timeZone.trim()
      :(Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC');
    const now=Number.isFinite(clock?.now)?clock.now:Date.now();
    return {profile:prof,savedState:saved,space,affectEnabled,configEpoch,fence,zone,now};
  }
  async buildSourceUsable(id,savedState,candidateIds=[]) {
    const forgotten=new Set(savedState?.forgottenMessageIds??[]);
    const filtered=[...new Set((candidateIds??[]).filter(v=>typeof v==='string'&&v&&!forgotten.has(v)))];
    if(!filtered.length)return ()=>false;
    const usable=await this.store.filterUsableSourceIds(id,filtered).catch(()=>null);
    if(usable instanceof Set)return v=>!forgotten.has(v)&&usable.has(v);
    return ()=>false;
  }
  async checkpointLifeForTurn(id,{now,profile,savedState,mood,arousal,coreConfigChanged=false,emitEvent=true}={}) {
    if(!this.affectStore||this.closed||this.memoryManagement.has(id))return null;
    try {
      const ctxInfo=await this.lifeContext(id,{profile,savedState});
      if(!ctxInfo.profile||ctxInfo.space?.cloudRestore||['purging','purged'].includes(ctxInfo.space?.state))return null;
      const effectiveNow=Number.isFinite(now)?now:ctxInfo.now;
      let moodValence=mood;
      let moodArousal=arousal;
      if(moodValence===undefined||moodArousal===undefined) {
        const read=this.affectStore.readState(id,{
          now:effectiveNow,
          profile:ctxInfo.profile,
          memoryRevision:ctxInfo.savedState?.memoryRevision??0,
          personaRevision:ctxInfo.profile?.personaRevision??1,
        });
        moodValence=moodValence??read?.state?.mood?.valence??0;
        moodArousal=moodArousal??read?.state?.mood?.arousal??0.25;
      }
      const res=this.affectStore.checkpointPersonaLife(id,{
        fence:ctxInfo.fence,space:ctxInfo.space,
        now:effectiveNow,
        zone:ctxInfo.zone,
        profile:ctxInfo.profile,
        mood:moodValence,
        arousal:moodArousal,
        enabled:ctxInfo.affectEnabled,
        paused:false,
        coreConfigChanged,
      });
      if(emitEvent&&res?.changed)this.emit(id,'persona-life',{lifeRevision:res.lifeRevision});
      return res;
    } catch(error) {
      this.ctx.logger.warn('COMPANION_LIFE_CHECKPOINT_FAILED: '+(error?.code||error?.name||'unknown'));
      return null;
    }
  }
  async recordSettledLifeReceipt(id,{root,kind,receiptId,at,sourceIds=[],test=false,emitEvent=true}={}) {
    if(!this.affectStore||this.closed||test===true||this.memoryManagement.has(id))return {recorded:false};
    try {
      const ctxInfo=await this.lifeContext(id);
      if(!ctxInfo.profile||!ctxInfo.affectEnabled||ctxInfo.space?.cloudRestore||['purging','purged'].includes(ctxInfo.space?.state)) {
        return {recorded:false};
      }
      const effectiveAt=Number.isFinite(at)?at:ctxInfo.now;
      const phase=kind==='chat'?'visible':'completed';
      const cleanSources=[...new Set((sourceIds??[]).filter(v=>typeof v==='string'&&v.trim()))].slice(0,12);
      const sourceUsable=await this.buildSourceUsable(id,ctxInfo.savedState,cleanSources);
      const res=this.affectStore.recordLifeReceipt(id,{
        fence:ctxInfo.fence,
        root,
        phase,
        receiptId,
        kind,
        at:effectiveAt,
        status:phase,
        sourceIds:cleanSources,
        committed:true,
        authorized:true,
        test:false,
        replayed:false,
      },{
        fence:ctxInfo.fence,
        now:Math.max(effectiveAt,ctxInfo.now),
        sourceUsable,
      });
      if(emitEvent&&res?.recorded)this.emit(id,'persona-life',{receiptKind:kind});
      return res;
    } catch(error) {
      this.ctx.logger.warn('COMPANION_LIFE_RECEIPT_FAILED: '+(error?.code||error?.name||'unknown'));
      return {recorded:false};
    }
  }
  queueDynamic(id,trigger) {
    if(this.closed||!this.affectStore||this.memoryManagement.has(id))return;
    const live=this.state(id);
    live.dynamicPending??=trigger;
    this.scheduleIdleEdges(id);
  }
  flushDynamic(id) {
    const live=this.state(id);
    if(live.dynamicJob||!live.dynamicPending||!this.chatExecution(id).quiescent)return;
    const trigger=live.dynamicPending;
    delete live.dynamicPending;
    const job=this.writeDynamic(id,trigger).catch(error=>{
      if(this.hasBusyForegroundChat()&&!this.closed&&(error?.name==='AbortError'||error==='higher_priority')) {
        this.queueDynamic(id,trigger);
        return;
      }
      if(!this.closed)this.ctx.logger.warn('COMPANION_DYNAMIC_FAILED: '+(error?.code??error?.name));
    }).finally(()=>{
      this.background.delete(job);
      delete live.dynamicJob;
      if(live.dynamicPending)this.scheduleIdleEdges(id);
    });
    live.dynamicJob=job;
    this.background.add(job);
  }
  async writeDynamic(id,trigger) {
    const ctx=await this.lifeContext(id);
    const {profile,savedState,now,zone,configEpoch}=ctx;
    const eligible=c=>c.affectEnabled&&c.profile&&!this.closed&&!this.memoryManagement.has(id)
      &&!c.space?.cloudRestore&&!['purging','purged'].includes(c.space?.state)
      &&!this.state(id).stopPending&&!this.state(id).chatCancelRequested
      &&!isQuietTime(c.profile.settings.quietHours,new Date(c.now),c.zone);
    if(!eligible(ctx))return;
    if(this.hasBusyForegroundChat()){this.queueDynamic(id,trigger);return;}
    const route=await this.profileForUse(id,{requireModel:false});
    if(!route.model)return;
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
    const day=date.format(now);
    // The durable key accounts for both triggers across process restarts.
    const today=this.affectStore.dynamicReceipts(id,day);
    if(today.length>=3||trigger==='startup'&&today.some(r=>r.trigger==='startup')
      ||trigger==='mood'&&today.some(r=>now-r.at<3600000))return;
    const memoryRevision=savedState.memoryRevision??0,personaRevision=profile.personaRevision??1;
    const read=this.affectStore.readState(id,{now,profile,memoryRevision,personaRevision});
    if(read.dirty)return;
    const locale=this.locale();
    let system=buildDynamicPrompt(route,locale), input, sources;
    if(this.circleStore){
      const {ownCircleDynamicInput}=await import('../circle/dynamics.mjs');
      sources=(await this.store.circleDynamicSourceIds?.(id)??[]).filter(source=>!savedState.forgottenMessageIds?.includes(source));
      input=ownCircleDynamicInput(route,this.circleRelations?.overlay(id,read.state,now)??read.state,now,zone,locale);
      system+='\n'+(locale==='en'
        ?'This post is shared with the Companion Circle. Use only your own mood and time. Never mention a private conversation or other private information.'
        :'这条动态会出现在伙伴圈。只依据自身心情与时段写作，不提及任何私聊内容或私密信息。');
    }else{
      const tail=await this.store.listTailMessagesWithSeq(id,{limit:8});
      const recent=tail.rows.map(r=>r.message).filter(m=>m.type==='text'&&m.role==='user'&&m.text&&m.status!=='failed'
        &&!m.contextExcluded&&!savedState.forgottenMessageIds?.includes(m.id)).slice(-3);
      sources=recent.map(m=>m.id);
      input={name:route.name,time:new Date(now).toLocaleString(locale,{timeZone:zone}),
        mood:read.state?.mood,emotions:read.state?.emotions,recent:recent.map(m=>m.text.slice(0,120))};
    }
    if(!eligible(ctx))return;
    if(this.hasBusyForegroundChat()){this.queueDynamic(id,trigger);return;}
    const rawBody=companionReplyText(await this.generate(route,system,input,{kind:'persona-dynamic',learningMaxTokens:1024}));
    const body=[...rawBody.replace(/[\r\n\t]+/g,' ').replace(/\s+/g,' ').trim()].slice(0,280).join('').trim();
    const current=await this.lifeContext(id);
    if(!eligible(current)||current.zone!==zone||date.format(current.now)!==day||
      current.fence.memorySpaceId!==ctx.fence.memorySpaceId||!body)return;
    return this.applyTurnPublicExpressions(id,{
      root:'dynamic:'+day+':'+trigger+':'+today.length,at:current.now,
      proposals:{type:'dynamic',action:'publish',visibility:'persona-home',body,sourceIds:sources},
      expectedMemoryRevision:memoryRevision,expectedPersonaRevision:personaRevision,expectedConfigEpoch:configEpoch,
      allowedSourceIds:sources,requiredSourceIds:sources,allowEmptySources:true,
    });
  }
  async applyTurnPublicExpressions(id,{proposals,root,at,expectedMemoryRevision,expectedPersonaRevision,expectedConfigEpoch,allowedSourceIds=[],requiredSourceIds,uncertainSources=false,allowEmptySources=false,emitEvent=true}={}) {
    if(!this.affectStore||this.closed||this.memoryManagement.has(id)||proposals===undefined||proposals===null)return null;
    try {
      const ctxInfo=await this.lifeContext(id);
      if(!ctxInfo.profile||!ctxInfo.affectEnabled||ctxInfo.space?.cloudRestore||['purging','purged'].includes(ctxInfo.space?.state))return null;
      const effectiveAt=Number.isFinite(at)?at:ctxInfo.now;
      const currentMem=ctxInfo.savedState?.memoryRevision??0;
      const currentPersona=ctxInfo.profile?.personaRevision??1;
      if(expectedMemoryRevision!==undefined&&expectedMemoryRevision!==currentMem)return {appliedCount:0,results:[{applied:false,reason:'stale'}]};
      if(expectedPersonaRevision!==undefined&&expectedPersonaRevision!==currentPersona)return {appliedCount:0,results:[{applied:false,reason:'stale'}]};
      if(expectedConfigEpoch!==undefined&&expectedConfigEpoch!==ctxInfo.configEpoch)return {appliedCount:0,results:[{applied:false,reason:'stale'}]};

      const list=Array.isArray(proposals)?proposals.slice(0,2):[proposals];
      if(!list.length)return {appliedCount:0,results:[]};
      const isValidSourceStr=v=>typeof v==='string'&&v.trim().length>0;
      const rawAllowedList=Array.isArray(allowedSourceIds)?allowedSourceIds:[];
      const rawAllowed=[...new Set(rawAllowedList.filter(isValidSourceStr))];
      const allowedSet=new Set(rawAllowed);
      const hasInvalidAllowed=rawAllowedList.some(v=>!isValidSourceStr(v));
      const hasRequiredArg=Array.isArray(requiredSourceIds);
      const rawRequiredList=hasRequiredArg?requiredSourceIds:[];
      const rawRequired=[...new Set(rawRequiredList.filter(isValidSourceStr))];
      const hasInvalidRequired=hasRequiredArg&&rawRequiredList.some(v=>!isValidSourceStr(v));

      const lifeSnap=this.affectStore.readPersonaLife?.(id);
      const existingPubIds=[];
      if(lifeSnap?.publicState) {
        const ps=lifeSnap.publicState;
        if(Array.isArray(ps.signature?.sourceIds))existingPubIds.push(...ps.signature.sourceIds);
        if(Array.isArray(ps.focus?.sourceIds))existingPubIds.push(...ps.focus.sourceIds);
        for(const d of ps.dynamics??[])if(Array.isArray(d?.sourceIds))existingPubIds.push(...d.sourceIds);
      }
      const sourceUsable=await this.buildSourceUsable(id,ctxInfo.savedState,[...rawAllowed,...rawRequired,...existingPubIds]);

      const results=new Array(list.length);
      const storeList=[];
      const storeIndices=[];
      const acceptedAllowedPool=new Set();

      for(let i=0;i<list.length;i++) {
        const item=list[i];
        if(!item||typeof item!=='object'||Array.isArray(item)) {
          results[i]={applied:false,reason:'invalid'};
          continue;
        }
        if(item.action==='withdraw') {
          storeIndices.push(i);
          storeList.push(item);
          continue;
        }
        if(item.action!=='publish') {
          storeIndices.push(i);
          storeList.push(item);
          continue;
        }
        if(uncertainSources||hasInvalidAllowed||hasInvalidRequired||rawAllowed.length>12||rawRequired.length>12) {
          results[i]={applied:false,reason:'unverified_sources'};
          continue;
        }
        let itemSources=[];
        if(item.sourceIds!==undefined) {
          if(
            !Array.isArray(item.sourceIds)
            ||item.sourceIds.some(s=>!isValidSourceStr(s)||!allowedSet.has(s))
            ||new Set(item.sourceIds).size!==item.sourceIds.length
          ) {
            results[i]={applied:false,reason:'unverified_sources'};
            continue;
          }
          itemSources=item.sourceIds;
        }
        const mergedSources=[...new Set([...rawRequired,...itemSources])];
        if(mergedSources.length>12) {
          results[i]={applied:false,reason:'too_many_sources'};
          continue;
        }
        if(mergedSources.length===0&&!allowEmptySources) {
          results[i]={applied:false,reason:'unverified_sources'};
          continue;
        }
        if(!mergedSources.every(sid=>sourceUsable(sid)===true)) {
          results[i]={applied:false,reason:'unverified_sources'};
          continue;
        }
        for(const sid of mergedSources)acceptedAllowedPool.add(sid);
        storeIndices.push(i);
        storeList.push({...item,sourceIds:mergedSources});
      }

      if(!storeList.length)return {appliedCount:0,results};
      const res=this.affectStore.applyPublicExpressions(id,{
        proposals:storeList,
        fence:ctxInfo.fence,
        root,
        at:effectiveAt,
        expectedMemoryRevision:expectedMemoryRevision??currentMem,
        expectedPersonaRevision:expectedPersonaRevision??currentPersona,
        expectedConfigEpoch:expectedConfigEpoch??ctxInfo.configEpoch,
        allowedSourceIds:[...acceptedAllowedPool],
        requiredSourceIds:hasRequiredArg?rawRequired:null,
        uncertainSources:false,
        sourceUsable,
      });
      if(Array.isArray(res?.results)) {
        for(let j=0;j<storeIndices.length;j++)results[storeIndices[j]]=res.results[j];
      }
      if(this.circleStore&&res?.results){
        const {circleDynamicOrigin,importCircleDynamics}=await import('../circle/dynamics.mjs');
        for(let j=0;j<storeIndices.length;j++){
          const item=storeList[j], result=res.results[j];
          if(item?.type==='dynamic'&&item.action==='withdraw'&&!result?.applied&&result?.reason==='missing'
            &&item.visibility==='persona-home'&&Object.keys(item).every(k=>['type','action','visibility','targetId'].includes(k))
            &&typeof item.targetId==='string'
            &&this.circleStore.withdrawDynamic?.(id,/^evt_[a-f0-9]{24}$/.test(item.targetId)?circleDynamicOrigin(id,item.targetId):item.targetId)){
            const receipt={applied:true,type:'dynamic',action:'withdraw',withdrawnId:item.targetId,eventId:null};
            res.results[j]=receipt;results[storeIndices[j]]=receipt;res.appliedCount++;
          }
        }
        if(res.appliedCount>0&&res.results.some(x=>x?.applied&&['dynamic','signature'].includes(x.type))){
          const withdrawals=type=>res.results.filter(x=>x?.applied&&x.type===type&&x.withdrawnId).map(x=>x.withdrawnId);
          await importCircleDynamics(this,id,{withdrawnIds:withdrawals('dynamic'),withdrawnSignatureIds:withdrawals('signature')});
        }
      }
      if(emitEvent&&res?.appliedCount>0)this.emit(id,'persona-life',{publicRevision:res.revision});
      return res?{...res,results}:{appliedCount:0,results};
    } catch(error) {
      this.ctx.logger.warn('COMPANION_PUBLIC_EXPRESSION_FAILED: '+(error?.code||error?.name||'unknown'));
      return null;
    }
  }
  async onAffectConfigChanged(id,updated,{coreConfigChanged=false}={}) {
    if(!this.affectStore||this.closed||this.memoryManagement.has(id)) {
      this.emit(id,'affect',{affectRevision:0});
      return null;
    }
    const now=(await this.rawClock().catch(()=>null))?.now??Date.now();
    const saved=await this.store.getState(id).catch(()=>({}));
    try {
      this.affectStore.bumpConfigEpoch?.(id,{
        memoryRevision:saved?.memoryRevision??0,
        personaRevision:updated?.personaRevision??1,
        profile:updated,
        now,
      });
    } catch {}
    await this.checkpointLifeForTurn(id,{now,profile:updated,savedState:saved,coreConfigChanged});
    this.emit(id,'affect',{affectRevision:0});
    this.emit(id,'persona-life',{configChanged:true});
    return {updated:true};
  }
  async listMemorySpaces() {
    for(const profile of await this.store.profiles()) {
      if(!await this.memorySpaces.current(profile.id))await this.memorySpaces.ensureActiveSpace(profile.id,{profile});
    }
    return this.memorySpaces.list();
  }
  async purgeMemorySpace(input,authorization) {
    const grant=consumeCompanionMemoryAuthorization(authorization,{operation:'purge',...input});
    const space=await this.memorySpaces.get(input.memorySpaceId);
    if(!space||space.epoch!==grant.epoch)fail('COMPANION_MEMORY_REVISION_CONFLICT');
    return this.#startPurge(space,input);
  }
  async purgeRetainedArchive(space, operationId = 'memory-management-'+randomUUID()) {
    if(space.state!=='retained'||!this.options.requestMemoryPurge)fail('COMPANION_MEMORY_OPERATION_CONFLICT');
    return this.#startPurge(space,{operationId,expectedRevision:space.revision});
  }
  async #startPurge(space,input) {
    const active=space.state==='active',id=space.companionId;
    if(this.memoryManagement.has(id))fail('COMPANION_MEMORY_MANAGEMENT_IN_PROGRESS');
    this.memoryManagement.add(id);
    try {
    if(!active&&(await this.store.profiles()).some(p=>p.id===id))fail('COMPANION_MEMORY_OPERATION_CONFLICT');
    this.learningSignals.get(id)?.abort();
    await this.cancelReminders(id,{reason:'blocked'});
    await this.cancel(id).catch(error=>{if(active||error.code!=='COMPANION_NOT_FOUND')throw error;});
    await this.maintenance.drainMemorySpace(id);
    const boundary=active?(await this.store.listMessages(id,{limit:1})).nextAfter:space.sourceCaptureBoundary;
    await this.memorySpaces.beginPurge(space.memorySpaceId,{retainedOwner:active?undefined:id,expectedRevision:input.expectedRevision,operationId:input.operationId,sourceCaptureBoundary:boundary});
    return await this.finishMemoryPurge(await this.memorySpaces.get(space.memorySpaceId));
    } finally {if((await this.memorySpaces.get(space.memorySpaceId))?.state!=='purging')this.memoryManagement.delete(id);}
  }
  async finishMemoryPurge(space,{queueOffline=true}={}) {
    const id=space.companionId;this.memoryManagement.add(id);
    try {
      const profile=(await this.store.profiles()).find(item=>item.id===id);
      if(profile&&space.purgePreviousState==='retained')fail('COMPANION_MEMORY_OPERATION_CONFLICT');
      if(profile) {
        await this.cancel(id);
        await this.clearMemoryContext(id,space.sourceCaptureBoundary??'seq:0');
      }
      this.circleStore?.forgetActor(id);this.circleCognition?.prune(id);this.circleRelations?.clear(id);
      this.affectStore?.purgeCompanion(id);
      this.emit(id,'affect',{affectRevision:0,growthRevision:0});
      const pending=this.memories.get(id);
      if(pending) {await(await pending).close();this.memories.delete(id);}
      // Live DSH lists cannot prove that older JSONL generations are gone.
      // Only the native stopped-host maintenance runner may finish this purge.
      if(queueOffline) {
        if(!this.options.requestMemoryPurge)fail('COMPANION_MEMORY_SESSION_PURGE_REQUIRES_OFFLINE');
        const receipt=await this.options.requestMemoryPurge({operation:'purge',memorySpaceId:space.memorySpaceId,operationId:space.purgeOperation});
        if(receipt?.pending!==true&&receipt?.completed!==true)fail('COMPANION_MEMORY_PURGE_UNCONFIRMED');
      }
      return {completed:false,pending:true};
    } finally {if((await this.memorySpaces.get(space.memorySpaceId))?.state!=='purging')this.memoryManagement.delete(id);}
  }
  async restoreMemorySpace(input,authorization) {
    const grant=consumeCompanionMemoryAuthorization(authorization,{operation:'restore',...input});
    const space=await this.memorySpaces.get(input.memorySpaceId);
    if(!space||space.epoch!==grant.epoch)fail('COMPANION_MEMORY_REVISION_CONFLICT');
    if(this.memoryManagement.has(space.companionId))fail('COMPANION_MEMORY_MANAGEMENT_IN_PROGRESS');
    this.memoryManagement.add(space.companionId);
    try {
    await this.memorySpaces.beginRestore(space.memorySpaceId,{expectedRevision:input.expectedRevision,operationId:input.operationId});
    await this.finishMemoryRestore(await this.memorySpaces.get(space.memorySpaceId));
    this.emit(null,'profile');return {completed:true};
    } finally {this.memoryManagement.delete(space.companionId);}
  }
  async finishMemoryRestore(space) {
    const snapshot=await this.memorySpaces.persona(space.memorySpaceId);
    await this.store.restoreRetainedProfile(snapshot);
    await this.prepareWorkspace(space.companionId);
    const profile=await this.store.getProfile(space.companionId);
    await this.memorySpaces.restore(space.memorySpaceId,{workspaceId:profile.workspaceId,operationId:space.restoreOperation});
  }
  async recoverMemoryManagement() {
    for(const metadata of await this.memorySpaces.list()) {
      const space=await this.memorySpaces.get(metadata.memorySpaceId);
      if(space.state==='purging')await this.finishMemoryPurge(space,{queueOffline:false});
      else if(space.state==='retained'&&space.restoreOperation)await this.finishMemoryRestore(space);
    }
  }
  async resumeMemoryPurges() {
    for(const metadata of await this.memorySpaces.list({state:'purging'})) {
      const space=await this.memorySpaces.get(metadata.memorySpaceId);
      await this.options.requestMemoryPurge?.({operation:'purge',memorySpaceId:space.memorySpaceId,operationId:space.purgeOperation});
    }
  }
  async clearHistory(id) {
    await this.cancel(id);await this.store.clearMessages(id);
    await this.invalidate(id,[],{all:true});
    await this.store.updateState(id,{pendingMessageIds:[],summary:'',summaryState:null,summaryThrough:null,events:[]});
    const notification=await this.syncReadNotifications(id);
    this.emit(id);
    if(notification?.status==='failed')fail('COMPANION_NOTIFICATION_REMOVE_FAILED');
    return {cleared:true};
  }
  async resetChat(id) {
    const finish=this.beginChat(id);
    try {
    this.state(id).publishAbort?.abort();
    this.state(id).waitAbort?.abort();
    this.state(id).inboxBatches?.clear();this.state(id).receipt=null;
    this.state(id).steeredIds?.clear();this.state(id).quietSources?.clear();this.state(id).handledSources?.clear();
    const key=id,handle=this.handles.get(key);
    if (handle) { const resolved=await handle; resolved.agent.cancel({kind:'user'}); await resolved.dispose(); }
    this.live.delete(key); this.handles.delete(key);
    await this.store.updateProfile(id,{chatSessionId:null});
    } finally {finish();}
  }
  async cancel(id,{taskId} = {}) {
    const state=this.state(id);
    if (taskId) {
      const item=await this.store.getMessage(id,taskId);
      if (!item?.task) fail('COMPANION_TASK_NOT_FOUND');
      if(!['running','queued'].includes(item.task.state))return {cancelRequested:false};
      await this.store.updateMessage(id,taskId,{task:{...item.task,state:'cancelling',cancelRequested:true}});
      const agent=this.ctx.agents.get(item.task.sessionId);
      state.workReplyAborts.get(item.task.sessionId)?.abort();
      if(agent){this.observeWorkIdle(id,agent);agent.cancel({kind:'user'});}
      const operation=(async()=>{
        if(agent){if(typeof agent.whenIdle!=='function')fail('COMPANION_STOP_UNCONFIRMED');await agent.whenIdle();}
        const latest=await this.store.getMessage(id,taskId);
        if(latest?.task?.cancelRequested)await this.store.updateMessage(id,taskId,{task:{...latest.task,state:'cancelled',summary:''},status:'sent'});
        state.workTasks.delete(taskId);this.activityChanged();this.emit(id,'status');
      })();
      this.background.add(operation);
      operation.catch(error=>{state.stopUnconfirmed=true;this.ctx.logger.warn('COMPANION_STOP_UNCONFIRMED: '+(error.code||error.name));})
        .finally(()=>this.background.delete(operation));
    } else {
      if(state.stopPending)return {cancelRequested:true};
      state.chatCancelRequested=true;state.chatCancelRevision++;state.chatStopUnconfirmed=false;
      try{this.lifeCheckIn?.cancel(id);}catch{this.ctx.logger.warn('LIFE_CANCEL_RECEIPT_FAILED');}
      state.stopPending=true;state.stopUnconfirmed=false;
      const finish=this.beginChat(id);
      try {
      this.emit(id,'status');
      state.revision++;state.proactiveAbort?.abort();state.proactiveIntent=null;state.batchStartedAt=null;state.chatWaitScheduled=false;state.chatRecoveryScheduled=false;
      clearTimeout(state.timer);clearTimeout(state.waitTimer);state.pending=[];state.inFlightIds=[];state.inboxBatches?.clear();state.receipt=null;
      state.steeredIds?.clear();state.quietSources?.clear();state.handledSources?.clear();
      state.replyAbort?.abort();state.publishAbort?.abort();state.waitAbort?.abort();
      this.maintenance.cancelRecovery('chat:'+id);this.maintenance.cancelRecovery('wait:'+id);
      this.maintenance.cancelProactive(id);clearTimeout(state.proactiveTimer);
      this.learningSignals.get(id)?.abort();
      for(const abort of state.workReplyAborts.values())abort.abort();
      for(const timer of state.workRecoveryTimers??[])clearTimeout(timer);
      state.workRecoveryTimers?.clear();
      for(const owner of await this.store.listSessions(id,{kind:'work'})) {
        this.maintenance.cancelRecovery('work:'+owner.sessionId);
        const item=await this.store.getMessage(id,owner.taskId);
        if(item?.task&&['running','queued','cancelling'].includes(item.task.state)) {
          state.workTasks.set(owner.taskId,owner.sessionId);
          await this.store.updateMessage(id,owner.taskId,{task:{...item.task,state:'cancelling',cancelRequested:true},status:'sent'});
        }
      }
      await this.store.completeInputs(id,(await this.store.pendingMessages(id)).map(item=>item.id));
      await this.store.updateState(id,{waitingUntil:null,pendingIntent:null,pendingMessageIds:[],replyDraft:null,chatNeedsReset:false});
      const agent=this.live.get(id);
      if(agent){this.observeChatIdle(id,agent);agent.cancel({kind:'user'});}
      for(const [workTaskId,sessionId] of state.workTasks) {
        this.maintenance.cancelRecovery('work:'+sessionId);
        const work=this.ctx.agents.get(sessionId);
        if(work){this.observeWorkIdle(id,work);work.cancel({kind:'user'});}
      }
      state.workResults?.clear();
      state.phase='idle';delete state.error;
      } catch(error) {state.stopPending=false;state.stopUnconfirmed=true;throw error;}
      finally {finish();}
      const revision=state.chatCancelRevision;
      const operation=Promise.resolve().then(()=>this.settleStop(id,revision));
      state.stopPromise=operation;this.background.add(operation);
      operation.catch(error=>{
        state.stopUnconfirmed=true;state.stopPending=false;
        this.ctx.logger.warn('COMPANION_STOP_UNCONFIRMED: '+(error.code||error.name));
        if(!this.closed)this.emit(id,'status');
      }).finally(()=>{if(state.stopPromise===operation)state.stopPromise=null;this.background.delete(operation);this.activityChanged();});
    }
    this.emit(id); return {cancelRequested:true};
  }
  async settleStop(id,revision) {
    const state=this.state(id);
    for(;;) {
      // Creation can finish after the stop request. Drain accepted operations
      // before proving the final owned Agent set idle.
      await this.maintenance.drainCompanion(id,['cancel']);
      const agents=new Set();
      for(const owner of this.owners.values())if(owner.companionId===id) {
        const agent=this.ctx.agents.get(owner.sessionId);if(agent)agents.add(agent);
      }
      for(const agent of agents) {
        if(typeof agent.whenIdle!=='function')fail('COMPANION_STOP_UNCONFIRMED');
        agent.cancel({kind:'user'});await agent.whenIdle();
      }
      if(state.chatCancelRevision!==revision)return;
      if(this.maintenance.active(id,['cancel']).length)continue;
      for(const [taskId] of state.workTasks) {
        const item=await this.store.getMessage(id,taskId);
        if(item?.task)await this.store.updateMessage(id,taskId,{task:{...item.task,state:'cancelled',summary:'',cancelRequested:true},status:'sent'});
      }
      state.workTasks.clear();state.workResults?.clear();
      if(this.maintenance.active(id,['cancel']).length)continue;
      state.stopPending=false;
      if(!this.closed) {
        const nextAt=new Date(Date.now()+this.options.proactiveIntervalMs).toISOString();
        await this.store.updateState(id,{proactiveNextAt:nextAt});
        this.scheduleProactive(id,nextAt);this.emit(id,'status');
      }
      return;
    }
  }
  report(id,error) {
    if (this.closed) return;
    const state=this.state(id);
    if(!state.chatCancelRequested) {state.phase='error';state.error=error.code || error.message || 'COMPANION_MODEL_FAILED';this.emit(id,'status');}
    this.ctx.logger.warn('COMPANION_RUNTIME_FAILED: '+(legacyStepError(error)?'LEGACY_STEP':'FAILED'));
  }
  async close() {
    this.lifeCheckIn?.giftAi?.close();
    if(this.closed)return;
    this.closed=true;this.plannerAdmission?.stop();this.maintenance.close();this.lifetime.abort();this.restoreController?.();
    if(this._finalAdmissionDelegate&&this._finalAdmissionDelegate.current===this.finalAdmissionGuard)this._finalAdmissionDelegate.current=null;
    if(typeof this.ctx?.provide!=='function'&&this.ctx&&typeof this.ctx==='object'&&!Object.isFrozen(this.ctx)&&this.ctx.droyFinalAdmission===this.finalAdmissionGuard) {
      this.ctx.droyFinalAdmission=this._previousFinalAdmission;
    }
    clearTimeout(this.reminderTimer);this.reminderTimer=null;
    clearInterval(this.circleTimer);await this.circleCognition?.close();
    for (const state of this.states.values()) {clearTimeout(state.timer);clearTimeout(state.waitTimer);clearTimeout(state.proactiveTimer);for(const timer of state.workRecoveryTimers??[])clearTimeout(timer);state.replyAbort?.abort();}
    for (const handle of this.handles.values()) await (await handle).dispose();
    await Promise.allSettled([...this.background]);
    await Promise.all([...this.memories.values()].map(async pending=>(await pending).close()));
    this.reminders?.close();
    this.affectStore?.close();this.circleStore?.close();
    this.listeners.clear();this.activityChanged();this.activityListeners.clear();
  }
}

// E: attach the scheduled-persona reminder methods on CompanionRuntime.prototype.
for(const [name,method] of Object.entries(scheduledAppointmentMethods))Object.defineProperty(CompanionRuntime.prototype,name,{value:method,writable:true,configurable:true});
