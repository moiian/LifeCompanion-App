import { createSystemMessage } from '@deepseek-ai/dsh-llm';

// Only DSH-owned snapshots containing the companion's shared context are
// superseded. Keep the original log and use native single-node replacements;
// empty system nodes have no wire message in DSH 0.2.1-rc.5.
export function retirePlannerSnapshots(session,{turn,step,signal}) {
  signal?.throwIfAborted();
  const nodes=[...session.surface.nodes];
  for(const seq of nodes){
    const event=session.eventAt(seq);
    if(event?.type!=='user/message')continue;
    const source=event.data.source;
    if(source?.kind!=='runtime-context'||source.form!=='snapshot'||
      !source.sections?.some(section=>section.name==='droy:shared-conversation'))continue;
    // Never rewrite the protected surface head, even on malformed legacy data.
    if(seq===nodes[0])continue;
    session.append('system/message',{turn,step,message:createSystemMessage('')},
      {surfaceOp:{op:'replace',startSeq:seq,endSeq:seq},sourceEventSeqs:[seq]});
  }
}

// A manual retry re-enqueues the same durable companion message IDs in a
// new turn. Replace only exact previous failed, side-effect-free input
// envelopes when an identical fresh one is already claimed by AgentLoop.
// The event log, successful turns, tool pairs and real user chat stay intact.
function companionEnvelope(message) {
  if(message?.role!=='user'||message.source?.kind!=='user'||message.content?.[0]?.type!=='text')return;
  try{
    const body=JSON.parse(message.content[0].text);
    if(!Array.isArray(body.userMessages)||!body.userMessages.length||body.internalTaskResults!==undefined||
      !body.userMessages.every(item=>typeof item.id==='string'&&item.id.length))return;
    return JSON.stringify(message.content);
  }catch{return;}
}
const failedEnvelopeIndex = new WeakMap();

function consumeEventIntoIndex(index, event) {
  if (event.type === 'turn/start') {
    index.openTurn = { turn: event.data.turn, inputs: [], sideEffects: false };
    return;
  }
  if (!index.openTurn) return;
  if (event.type === 'user/message') {
    const envelope = companionEnvelope(event.data);
    if (envelope) index.openTurn.inputs.push({ seq: event.seq, envelope });
  } else if (event.type === 'assistant/message' || event.type === 'tool/result') {
    index.openTurn.sideEffects = true;
  } else if (event.type === 'turn/end') {
    if (event.data.reason?.kind === 'error' && !index.openTurn.sideEffects) {
      for (const item of index.openTurn.inputs) {
        let entries = index.failedByEnvelope.get(item.envelope);
        if (!entries) { entries = []; index.failedByEnvelope.set(item.envelope, entries); }
        entries.push({ seq: item.seq, turn: index.openTurn.turn });
      }
    }
    index.openTurn = null;
  }
}

function updateFailedIndex(session) {
  let index = failedEnvelopeIndex.get(session);
  if (!index) {
    index = { scannedLength: 0, openTurn: null, failedByEnvelope: new Map() };
    failedEnvelopeIndex.set(session, index);
    const events = session.snapshotEvents();
    for (const event of events) consumeEventIntoIndex(index, event);
    index.scannedLength = events.length;
    return index;
  }
  if (typeof session.length === 'number' && typeof session.eventAt === 'function') {
    const total = session.length;
    if (total < index.scannedLength) {
      index.scannedLength = 0; index.openTurn = null; index.failedByEnvelope.clear();
    }
    for (let seq = index.scannedLength + 1; seq <= total; seq++) {
      const event = session.eventAt(seq);
      if (event) consumeEventIntoIndex(index, event);
    }
    index.scannedLength = total;
    return index;
  }
  const events = session.snapshotEvents();
  if (events.length < index.scannedLength) {
    index.scannedLength = 0; index.openTurn = null; index.failedByEnvelope.clear();
  }
  for (let i = index.scannedLength; i < events.length; i++) consumeEventIntoIndex(index, events[i]);
  index.scannedLength = events.length;
  return index;
}

export function retireFailedPlannerInputs(session,{turn,step,signal,messages=[]}) {
  signal?.throwIfAborted();
  if(step!==1)return 0;
  const claimed=new Set(messages.map(companionEnvelope).filter(Boolean));
  if(!claimed.size)return 0;
  const index=updateFailedIndex(session);
  const nodes=new Set(session.surface.nodes),head=session.surface.nodes[0];
  let retired=0;
  for(const envelope of claimed) {
    const entries=index.failedByEnvelope.get(envelope);
    if(!entries?.length)continue;
    const remaining=[];
    for(const item of entries) {
      if(!nodes.has(item.seq))continue;
      if(item.turn<turn&&item.seq!==head) {
        signal?.throwIfAborted();
        session.append('system/message',{turn,step,message:createSystemMessage('')},
          {surfaceOp:{op:'replace',startSeq:item.seq,endSeq:item.seq},sourceEventSeqs:[item.seq]});
        retired++;
      } else remaining.push(item);
    }
    if(remaining.length)index.failedByEnvelope.set(envelope,remaining);
    else index.failedByEnvelope.delete(envelope);
  }
  return retired;
}
