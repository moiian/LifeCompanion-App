import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, appendFileSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// Deliberately an estimate, not a provider tokenizer. The DSH meter's
// chars/4 heuristic underprices CJK; use a separate conservative text check.
export function textEstimate(text='') {
  let ascii=0,other=0;
  for(const c of String(text)) {
    if(c.codePointAt(0)<128)ascii++;
    else other+=c.codePointAt(0)>0xffff?2:1;
  }
  return Math.ceil(ascii/3)+other;
}
export const jsonEstimate=value=>textEstimate(JSON.stringify(value)??'');
export const smallWindow=window=>Number.isSafeInteger(window)&&window>0&&window<=32768;
export const historyBudget=(window,cap=2048)=>smallWindow(window)?Math.max(512,Math.floor((window-cap)*0.4))
  :(Number.isSafeInteger(window)&&window>0?Math.max(2048,Math.floor((window-cap)*0.4)):undefined);
// Unknown visual tokenizer fallback, not exact model tokenization.
export const imageEstimate=2048;
export const imageAllowance=(window,cap=2048)=>smallWindow(window)?Math.max(1,Math.floor((window-cap)*0.35/imageEstimate))
  :(Number.isSafeInteger(window)&&window>0?Math.max(2,Math.min(16,Math.floor((window-cap)*0.25/imageEstimate))):undefined);
export function requiredReplyImageIds(messages,{targetId,inFlightIds=[]}={}){
  const latest=messages.findLast(m=>m.role==='user')?.id;
  const preferred=new Set([targetId,latest,...inFlightIds].filter(Boolean));
  const ids=new Set();
  const images=m=>(m.attachments??[]).filter(a=>a.mediaType?.startsWith('image/'));
  for(const m of messages)if(preferred.has(m.id))for(const a of images(m))ids.add(a.id);
  return ids;
}
export function replyImageIds(messages,{targetId,inFlightIds=[],window,cap}={}){
  const limit=imageAllowance(window,cap);
  if(limit===undefined)return null;
  const ids=requiredReplyImageIds(messages,{targetId,inFlightIds});
  const images=m=>(m.attachments??[]).filter(a=>a.mediaType?.startsWith('image/'));
  for(const m of [...messages].reverse())for(const a of images(m))if(ids.size<limit)ids.add(a.id);
  return ids;
}
// pi-ai 1.4.0 simple-options.ts enforces a 4096 safety reserve when clamping
// maxTokens against its own context estimate. Compute both effective bounds.
export const PI_SAFETY_RESERVE = 4096;
export const DEFAULT_BUDGET_MARGIN = 512;
export function piEstimateRequest(request) {
  let chars = String(request.system ?? '').length;
  for (const m of request.messages ?? []) {
    for (const block of m.content ?? []) {
      if (block.type === 'image') chars += block.offloaded ? 64 : 4800;
      else chars += typeof block.text === 'string' ? block.text.length : JSON.stringify(block).length;
    }
  }
  if (request.tools?.length) chars += JSON.stringify(request.tools).length;
  return Math.ceil(chars / 3.5);
}
export function piEffectiveMaxTokens(window, requestedCap, piEstimate) {
  if (!Number.isSafeInteger(window) || window <= 0) return requestedCap;
  const cap = Number.isSafeInteger(requestedCap) && requestedCap > 0 ? requestedCap : 2048;
  const available = Math.max(1, window - Math.max(0, piEstimate) - PI_SAFETY_RESERVE);
  return Math.min(cap, available);
}
export function unifiedInputBudget(window, cap = 2048, { margin = DEFAULT_BUDGET_MARGIN, externalReserve = 0, respectPiReserve = false } = {}) {
  if (!Number.isSafeInteger(window) || window <= 0) return undefined;
  const safeCap = Number.isSafeInteger(cap) && cap > 0 ? cap : 2048;
  const direct = window - safeCap - Math.max(0, externalReserve) - Math.max(256, margin);
  const piBound = respectPiReserve && window > PI_SAFETY_RESERVE + safeCap ? window - PI_SAFETY_RESERVE - safeCap : direct;
  return Math.max(256, Math.min(direct, piBound));
}
// Summary calls have independent completion and reasoning budgets. Only
// select reasoning efforts that the exact adapter route actually declares.
export function summaryReasoningEffort(info) {
  return ['low','minimal','off'].find(id=>info?.reasoning?.efforts?.some(e=>e.id===id));
}
export function smallWindowControls(controls,info,kind='planner',summaryAttempt=0) {
  const window=info?.context?.contextWindow;
  if(controls.reasoningEffort!==undefined && (!['planner','replyer','proactive','scheduled-persona'].includes(kind)
    || !info?.reasoning?.efforts?.some(e=>e.id===controls.reasoningEffort))) {
    const {reasoningEffort,...rest}=controls;
    controls=rest;
  }
  if(kind==='conversation-summary') {
    const effort=summaryReasoningEffort(info);
    const maxTokens=Number.isSafeInteger(window)&&window>0
      ? Math.max(1,Math.min(Math.floor(window/4),window<=16384&&!summaryAttempt?3072:4096))
      : Math.min(controls.maxTokens??info?.defaultMaxTokens??3072,4096);
    return {...controls,maxTokens,...(effort?{reasoningEffort:effort}:{})};
  }
  if(kind==='scheduled-persona') {
    const maxTokens=Number.isSafeInteger(window)&&window>0?Math.max(256,Math.min(1024,Math.floor(window/8))):1024;
    return {...controls,maxTokens};
  }
  if(kind==='persona-dynamic') {
    const effort=summaryReasoningEffort(info);
    return {...controls,...(effort?{reasoningEffort:effort}:{})};
  }
  if(!smallWindow(window)||!['planner','replyer'].includes(kind))return controls;
  return {...controls,maxTokens:controls.maxTokens??info.defaultMaxTokens??2048};
}

// DSH compaction/end.error is a rendered error chain, not an Error object.
// Classify exact known failure families, without logging its private text.
export function compactionErrorCode(error) {
  const code=error?.code;
  if(['MAX_TOKENS','CONTEXT_WINDOW_EXCEEDED','ABORTED','UNSUPPORTED_CONTENT','EMPTY_RESPONSE'].includes(code))return code;
  const detail=typeof error==='string'?error:typeof error?.message==='string'?error.message:'';
  if(detail.startsWith('summarization truncated at the token cap'))return 'MAX_TOKENS';
  if(detail.startsWith('summary is not smaller than the shadowed content'))return 'COMPACTION_NOT_SMALLER';
  if(detail.startsWith('summarization produced no text summary content'))return 'COMPACTION_EMPTY_SUMMARY';
  if(detail.startsWith('compaction: session surface changed')||detail.startsWith('compaction: selected surface changed')||detail.startsWith('compaction: the selected span'))return 'COMPACTION_SURFACE_CHANGED';
  if(detail.startsWith('compactRegion:')&&detail.includes('not a balanced boundary'))return 'COMPACTION_UNBALANCED';
  if(detail.startsWith('compactRegion: no open turn'))return 'COMPACTION_NO_TURN';
  if(detail==='CONTEXT_WINDOW_EXCEEDED'||detail.startsWith('Context admission exceeded'))return 'CONTEXT_WINDOW_EXCEEDED';
  return 'unknown';
}
export function plannerContextText(context) {
  if(!context.summaryState)return JSON.stringify(context);
  const {summary,...canonical}=context;
  return JSON.stringify(canonical);
}
// Price the serialized snapshot, including its envelope. Never cut an input
// being answered, a quoted target or the most recent user message.
export function fitPlannerSnapshot(context,limit,protectedIds=[],locale='zh') {
  const view={...context};
  const full=plannerContextText(view);
  if(textEstimate(full)<=limit)return full;
  // Optional public Circle context is never more important than the current chat.
  delete view.circleBrief;
  const keep=new Set([...(protectedIds??[]),view.messages?.findLast(m=>m.role==='user')?.id,
    ...(view.explicitTargets??[]).map(m=>m.id)]);
  for(const m of view.messages??[])if(keep.has(m.id)&&m.replyTo)keep.add(m.replyTo);
  const over=()=>textEstimate(plannerContextText(view))>limit;
  for(const key of ['availableStickers','jargon','impressions','events','memories']) {
    while(over()&&view[key]?.length>2)
      view[key]=key==='events'?view[key].slice(1):view[key].slice(0,-1);
  }
  if(over()&&(view.summary||view.summaryState)){
    view.summary='';view.summaryState=null;
    view.historyNotice=locale==='en'?'Older messages available via companion_recall.':'早期消息可用 companion_recall 检索。';
  }
  for(const floor of [4,0]){
    if(!floor)for(const key of ['availableStickers','jargon','impressions','events','memories'])
      if(over()&&view[key]?.length)view[key]=[];
    while(over()&&view.messages?.length>floor){
      const i=view.messages.findIndex(m=>!keep.has(m.id));
      if(i<0)break;
      view.messages=view.messages.toSpliced(i,1);
      view.historyNotice=locale==='en'?'Older messages available via companion_recall.':'早期消息可用 companion_recall 检索。';
      if(view.coverage)view.coverage={...view.coverage,gap:true,omittedCount:(view.coverage.omittedCount??0)+1,tailRows:view.messages.length};
    }
  }
  return plannerContextText(view);
}
export function replyVisualCapability(options,prepared) {
  if(options.enableVisualMessage===false)return 'disabled';
  if(prepared.inputModalities!==undefined)return prepared.inputModalities.includes('image')?'image':'text';
  return options.enableVisualMessage===true?'explicit':'unknown';
}
export function requestStats(request,pricing) {
  const blocks=(request.messages??[]).flatMap(m=>m.content??[]).filter(b=>b.type==='image');
  const prices=pricing?.priceImages(blocks);
  let imageIndex=0,visualTokens=0,targetWidth=0,targetHeight=0;
  let estimatedInput=textEstimate(request.system??'')+16,images=0,toolResults=0,toolCalls=0,snapshots=0,snapshotTokens=0;
  for(const m of request.messages??[]) {
    let cost=8;
    for(const block of m.content??[]) {
      if(block.type==='image'){
        const price=prices?.length===blocks.length?prices[imageIndex]:undefined;imageIndex++;
        // Unknown routes have no universal ceiling. Keep the historical floor
        // and reserve more for large sources without guessing their encoder.
        const pixels=block.attachment?.width*block.attachment?.height;
        const fallback=Number.isFinite(pixels)?Math.max(imageEstimate,Math.ceil(pixels/1024)):imageEstimate;
        const visual=block.offloaded===true?0:Number.isFinite(price?.visualTokens)&&price.visualTokens>0?price.visualTokens:fallback;
        targetWidth=Math.max(targetWidth,price?.targetWidth??0);
        targetHeight=Math.max(targetHeight,price?.targetHeight??0);
        if(!block.offloaded)images++;
        visualTokens+=visual;cost+=visual+Math.max(32,textEstimate(price?.text??''));continue;
      }
      if(block.type==='tool-call')toolCalls++;
      cost+=8+textEstimate(typeof block.text==='string'?block.text:JSON.stringify(block));
    }
    if(m.role==='tool')toolResults++;
    if(m.source?.kind==='runtime-context'&&m.source.sections?.some(s=>s.name==='droy:shared-conversation')){snapshots++;snapshotTokens+=cost;}
    estimatedInput+=cost;
  }
  const projectedToolTokens=request.tools?.length?jsonEstimate(request.tools):0;
  estimatedInput+=projectedToolTokens;
  const piEstimate=piEstimateRequest(request);
  return {estimatedInput,piEstimate,projectedToolTokens,images,visualTokens,targetWidth,targetHeight,pricing:pricing?.source??(pricing?"native":"fallback"),toolResults,toolCalls,snapshots,snapshotTokens};
}
// Uniform hard admission guard across ALL positive context windows (16K, 32K, 64K+).
export const hardPressure=(window,cap,estimate,{margin=256,externalReserve=0}={})=>
  Number.isSafeInteger(window)&&window>0&&Number.isSafeInteger(cap)&&cap>0&&estimate+cap+externalReserve+margin>window;
// Small settled regions cost a full Planner restart for very little gain.
// Batch them only while a complete tool step still fits below hard admission.
export function deferChatArchive({window,cap,estimate,history,snapshotTokens}) {
  return smallWindow(window)&&history<1024&&snapshotTokens<=2048&&
    estimate+Math.max(2048,cap)<=unifiedInputBudget(window,cap,{margin:256});
}
export const pressureThreshold=(window,cap)=>
  Number.isSafeInteger(window)&&window>0&&Number.isSafeInteger(cap)&&cap>0
    ? Math.floor(Math.min(window*0.8,window-cap-Math.min(4096,Math.floor(window*0.25)))) : undefined;

// Only successful chat delivery is represented by a receipt on the Planner
// surface. The durable chat and reply() result keep the exact visible text.
export function chatReplyReceipt(value) {
  if(value?.delivered!==true||!Array.isArray(value.parts))return value;
  const {text,parts,notification,...rest}=value;
  return {...rest,parts:parts.map(({messageId,type,stickerId})=>({messageId,type,...(stickerId?{stickerId}:{})})),
    visibleBody:'The delivered messages are in the shared conversation context.'};
}

// No text, raw model/provider IDs, paths, external addresses, source IDs,
// or error messages are written. Local opt-in marker; bounded ring log, no upload.
const events=new Set(['tail-projection','epoch-needed','affect-appraisal','startup','receive','enqueue','flush','dispatch','delivery','learning-start','learning-queued','learning-end','learning-yield','request-start','request-end','admission','final-admission','pressure-compaction','request-retry','compaction/start','compaction/end','restore','turn-end','image-offload','pressure-decision','retry-input-dedup','memory-sync','life-check-in','reminder','epoch-rotate','affect-update','lease-wait']);
const kinds=new Set(['planner','replyer','conversation-summary','compaction','memory-learning','memory-recall','expression-selection','sticker-selection','proactive','scheduled-persona','affect-appraisal','affect-growth','persona-dynamic','life-feedback','title','unknown']);
const finishKinds=new Set(['stop','tool-calls','max-tokens','error','aborted','completed','blocked','cancelled','yielded','stale','failed','noop','waiting','partial','unknown']);
const errorCodes=new Set([
  'PI_AI_ERROR','ABORTED','AUTH','QUOTA','RATE_LIMIT','SERVER','TRANSPORT','STREAM_CLOSED','LLM_STREAM_IDLE_TIMEOUT',
  'EMPTY_RESPONSE','UNKNOWN_MODEL','INVALID_MODEL_INFO','INVALID_MODEL_CONTEXT','INVALID_MODEL_REASONING',
  'INVALID_PREPARED_CALL','INVALID_REPLAY_STATE','INVALID_REQUEST','MISSING_CREDENTIAL','NO_ADAPTER',
  'UNSUPPORTED_OPTION','UNSUPPORTED_REASONING_EFFORT','COMPANION_MEMORY_CREDENTIAL','TIMEOUT','ERR_SQLITE_ERROR','COMPANION_REPLY_SUPERSEDED','COMPANION_LEARNING_TARGET_REQUIRED','COMPANION_LEARNING_EVIDENCE_REQUIRED','MEMORY_REVISION_CONFLICT','COMPANION_SOURCE_SCOPE','TypeError','ReferenceError','SyntaxError','ECONNREFUSED','ECONNRESET','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','LEGACY_STEP','SessionPersistenceCorruptionError','SessionPersistenceNotFoundError','SessionFormatUnsupportedError','COMPANION_MODEL_REQUIRED','COMPANION_CANCELLED','COMPANION_SESSION_CONFLICT','INVALID_CREDENTIAL','AbortError','CONTEXT_WINDOW_EXCEEDED','DROY_CONTEXT_PRESSURE','DROY_IMAGE_PRESSURE','COMPANION_CONTEXT_WINDOW_EXCEEDED','COMPANION_MANDATORY_TOO_LARGE','BACKEND_CAPACITY_UNCERTAIN','COGNITION_ATTEMPT_BUDGET_EXCEEDED','COMPANION_MODEL_FAILED','COMPANION_REPLY_REQUIRED','MAX_TOKENS','COMPANION_MODEL_MAX_TOKENS','COMPANION_CONTEXT_COMPACTION_STALLED','COMPANION_CONTEXT_SOURCE_TOO_LARGE','COMPANION_LEARNING_STALE','COMPANION_INVALID_LEARNING','COMPANION_SUMMARY_RETRY_LATER','COMPANION_LEARNING_SOURCE_REQUIRED','COMPANION_LEARNING_STATE_LIMIT','COMPANION_LEARNING_INPUT_BUDGET','COMPANION_LEARNING_SOURCE_TOO_LARGE','COMPACTION_NOT_SMALLER','COMPACTION_EMPTY_SUMMARY','COMPACTION_SURFACE_CHANGED','COMPACTION_UNBALANCED','COMPACTION_NO_TURN','UNSUPPORTED_CONTENT','SYNC_RESTORE_ARCHIVE_DIVERGED','SYNC_RESTORE_MEMORY_DIVERGED','SYNC_RESTORE_PERSONA_DIVERGED','SYNC_RESTORE_PURGE_FENCE','SYNC_RESTORE_NATIVE_PENDING','SYNC_RESTORE_NATIVE_ARCHIVE_ONLY','SYNC_RESTORE_LEGACY_UNVERIFIED','SYNC_RESTORE_CONFIRM_REQUIRED','SYNC_RESTORE_REFRESH','SYNC_RESTORE_PENDING_OTHER','SYNC_RESTORE_RECOVERY_CONFLICT','COMPANION_MEMORY_CLOUD_RESTORE_PENDING','SYNC_RECEIPT_UNCONFIRMED','SYNC_COMPANION_BUSY','SYNC_AUTH_OR_PERMISSION','SYNC_DIVERGED','SYNC_LOCAL_CONFLICT','SYNC_REPOSITORY_CHANGED','SYNC_OPERATION_FAILED']);
const numericFields=['committed','draftParts','targetWidth','targetHeight','turn','step','window','outputCap','declaredCap','sdkEffectiveCap','estimatedInput','piEstimate','projectedToolTokens','nativeEstimate','threshold','images','visualTokens','toolResults','toolCalls','snapshots','snapshotTokens','inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','totalTokens','before','after','pending','delivered','elapsedMs','leaseWaitMs','ttftMs','offloadedImages','pressureAttempts','retiredInputs','reasoningChars','textChars','requestedImages','verifiedImages','uncovered','steered','quieted','lifeCount','latenessMs','netGain','learningBudget','tailRows','tailPages','stateBytes','bridgeTokens','recallTokens','affectTokens','omittedCount'];
const lifeStages=new Set(['eligible','undo','suppressed','queued','claimed','failed','dispatched','delivered','settled']);
const lifeReasons=new Set(['none','invalid_or_expired','stopped','not_authorized','quiet_hours','busy','pending_native_work','eligible','wake_error','wake','wake_not_dispatched','receipt','quiet','no_reply','failed','completed']);
const reminderStages=new Set(['parse','created','armed','confirmed','fired','due_committed','chat_reconciled','reconciled','notified','cancelled','blocked','expired','reconcile']);
const alarmModes=new Set(['exact','inexact','process','none']);
const noticeOutcomes=new Set(['delivered','published','suppressed','quiet_suppressed','disabled','failed','unknown','none']);
const learningScopes=new Set(['facts','language','summary','affect_growth']);
const learningStages=new Set(['facts','learn_style','learn_jargon','expression_evaluation','expression_review','jargon_inference','memory_query','summary','affect_growth']);
// AbortSignal.throwIfAborted() can throw a DOMException with numeric code 20.
export function traceFailureCode(error) {
  if(error?.name==='AbortError'||error?.cause?.name==='AbortError')return 'AbortError';
  return error?.code??error?.cause?.code??error?.name;
}
const safeError=value=>errorCodes.has(value)?value:'unknown';
const MAX_TRACE_BYTES = 512 * 1024;
const KEEP_TRACE_BYTES = 256 * 1024;
export function createContextTrace(home=process.env.DSH_HOME) {
  const directory=home?join(home,'logs'):null,marker=directory?join(directory,'context-trace.enabled'):null;
  const file=directory?join(directory,'context-trace.jsonl'):null,sessionIds=new Map(),routes=new Map();
  let serial=0;const origin=Date.now();
  const enabled=()=>!!marker&&existsSync(marker);
  function alias(map,key) {
    if(key==null)return undefined;
    if(!map.has(key))map.set(key,randomUUID());
    return map.get(key);
  }
  function trimRing() {
    if(!file||!existsSync(file))return;
    const size=statSync(file).size;
    if(size<MAX_TRACE_BYTES)return;
    const raw=readFileSync(file,'utf8');
    const cut=raw.indexOf('\n',Math.max(0,raw.length-KEEP_TRACE_BYTES));
    const retained=cut>=0?raw.slice(cut+1):'';
    writeFileSync(file,retained,{mode:0o600});
  }
  function emit(event,session,fields={}) {
    if(!enabled()||!events.has(event))return;
    try {
      const entry={event,session:alias(sessionIds,session),time:Date.now(),relativeMs:Date.now()-origin};
      if(['basalt','native','fallback'].includes(fields.pricing))entry.pricing=fields.pricing;
      if(['activePending','profile','workspace','resolve','agent','resume','mount','create','bind','updateState','dispatch','restore-import','restore-committed','restore-failed','restore-receipt'].includes(fields.stage))entry.stage=fields.stage;
      if(['applied','existing','duplicate','stale','abstain','noop','invalid','disabled'].includes(fields.affectOutcome))entry.affectOutcome=fields.affectOutcome;
      if(['unknown_source','non_real_stimulus','empty_appraisal','model_abstained','missing_or_invalid_object'].includes(fields.affectReason))entry.affectReason=fields.affectReason;
      if(['high_water','hard_compaction_stalled'].includes(fields.epochReason))entry.epochReason=fields.epochReason;
      if(kinds.has(fields.kind))entry.kind=fields.kind;
      if(finishKinds.has(fields.finish))entry.finish=fields.finish;
      if(fields.error!==undefined)entry.error=safeError(fields.error);
      if(['off','minimal','low','medium','high','xhigh','max','default'].includes(fields.reasoningEffort))entry.reasoningEffort=fields.reasoningEffort;
      if(['image','text','disabled','explicit','unknown'].includes(fields.visualCapability))entry.visualCapability=fields.visualCapability;
      if(lifeStages.has(fields.lifeStage))entry.lifeStage=fields.lifeStage;
      if(lifeReasons.has(fields.lifeReason))entry.lifeReason=fields.lifeReason;
      if(reminderStages.has(fields.reminderStage))entry.reminderStage=fields.reminderStage;
      if(alarmModes.has(fields.alarmMode))entry.alarmMode=fields.alarmMode;
      if(noticeOutcomes.has(fields.noticeOutcome))entry.noticeOutcome=fields.noticeOutcome;
      if(learningScopes.has(fields.learningScope))entry.learningScope=fields.learningScope;
      if(learningStages.has(fields.learningStage))entry.learningStage=fields.learningStage;
      if(typeof fields.request==='number')entry.request=fields.request;
      if(fields.route!==undefined)entry.route=alias(routes,fields.route);
      if(typeof fields.recovery==='boolean')entry.recovery=fields.recovery;
      if(typeof fields.hasUsage==='boolean')entry.hasUsage=fields.hasUsage;
      for(const key of ['existing','ready','chatQuiet','globalQuiet','compactorAvailable','autoEnabled','stepAvailable','hard','nativeProgress','sharedProgress','exactAllowed','appForeground','deviceInteractive','deviceIdle','powerSave','nativeRegionSame','hasMore','deterministicArchive','epochRotated','backendIdleConfirmed','tailReadOnly'])if(typeof fields[key]==='boolean')entry[key]=fields[key];
      if(['no-step','retry-limit','auto-disabled','no-compactor','recover','shared-failed','defer-archive','no-progress','mandatory-too-large'].includes(fields.decision))entry.decision=fields.decision;
      if(['reply','quiet','work','wait','none'].includes(fields.action))entry.action=fields.action;
      for(const key of numericFields)if(Number.isFinite(fields[key])&&fields[key]>=0)entry[key]=fields[key];
      mkdirSync(directory,{recursive:true,mode:0o700});
      trimRing();
      appendFileSync(file,JSON.stringify(entry)+'\n',{mode:0o600});
    }catch{/* Diagnostics cannot change runtime behavior. */}
  }
  async function* stream(kind,request,meta,next) {
    if(!enabled()){yield* next();return;}
    const requestId=++serial,started=Date.now(),session=request.sessionId;
    const shared={kind:kinds.has(kind)?kind:'unknown',request:requestId,route:JSON.stringify([request.provider,request.model]),reasoningEffort:request.reasoningEffort??'default',...meta};
    emit('request-start',session,{...requestStats(request),...shared,outputCap:request.maxTokens,declaredCap:request.maxTokens});
    let usage,finish='unknown',error,reasoningChars=0,textChars=0,ttftMs;
    try {
      for await(const chunk of next()) {
        if(ttftMs===undefined&&(chunk.type==='text-delta'||chunk.type==='reasoning-delta'||chunk.type==='tool-call-delta'))ttftMs=Date.now()-started;
        if(chunk.type==='usage')usage=chunk.usage;
        if(chunk.type==='reasoning-delta'&&typeof chunk.text==='string')reasoningChars+=chunk.text.length;
        if(chunk.type==='text-delta'&&typeof chunk.text==='string')textChars+=chunk.text.length;
        if(chunk.type==='finish'){finish=chunk.reason?.kind;error=chunk.reason?.failure?.code;}
        yield chunk;
      }
    }catch(cause){error=traceFailureCode(cause)??'unknown';finish='error';throw cause;}
    finally {emit('request-end',session,{...shared,finish,error,...Object.fromEntries(numericFields.filter(key=>usage&&Object.hasOwn(usage,key)).map(key=>[key,usage[key]])),hasUsage:!!usage,reasoningChars,textChars,elapsedMs:Date.now()-started,...(ttftMs!==undefined?{ttftMs}:{})});}
  }
  return {enabled,emit,stream};
}
