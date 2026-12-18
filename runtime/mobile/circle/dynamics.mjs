import { createHash } from 'node:crypto';
import { opaqueLifeId } from '../companions/affect-store.mjs';
import { archivedPublicDynamics, publicView, sameFence } from '../companions/persona-life/index.mjs';
import { observationTone } from '../companions/affect-semantics.mjs';

export function circleDynamicOrigin(actor, opaque) {
  return createHash('sha256').update(JSON.stringify(['droy.circle.dynamic.origin.v1',actor,opaque])).digest('hex');
}
export function circleDynamicDependency(actor, source) {
  return createHash('sha256').update(JSON.stringify(['droy.circle.dynamic.dep.v1',actor,source])).digest('hex');
}
function eligible(ctx) {
  return Boolean(ctx?.profile && ctx.affectEnabled && !ctx.space?.cloudRestore && !['purging','purged'].includes(ctx.space?.state));
}

function signatureOrigin(actor,opaque) {
  return createHash('sha256').update(JSON.stringify(['droy.circle.signature.origin.v1',actor,opaque])).digest('hex');
}
const opaqueReceipt = value=>typeof value==='string'&&/^evt_[a-f0-9]{24}$/.test(value);

export async function importCircleDynamics(runtime,id,{withdrawnIds=[],withdrawnSignatureIds=[]}={}) {
  const target=runtime.circleStore, store=runtime.affectStore;
  if(!target||!store?.readPersonaLife) return [];
  // Apply only trusted opaque withdrawal receipts; no raw model IDs get here.
  const retract=withdrawnIds.filter(opaqueReceipt).map(value=>circleDynamicOrigin(id,value));
  if(retract.length)target.reconcileDynamics(id,[],{forgetSourceIds:retract});
  for(const receipt of withdrawnSignatureIds.filter(opaqueReceipt)) target.withdrawPublicSignature?.(id,signatureOrigin(id,receipt));
  if(runtime.circleMembers && !runtime.circleMembers().some(p=>p.id===id)) return [];
  if(runtime.closed||runtime.memoryManagement?.has(id))return [];
  const context=await runtime.lifeContext(id), first=store.readPersonaLife(id);
  if(!eligible(context)||first?.dirty) return [];
  const candidates=archivedPublicDynamics(first?.publicState,{fence:context.fence,now:context.now,candidatesOnly:true});
  // Never fetch private message content. The legacy validator confirms
  // authorized shape and fence; only the own source-ID gate is consulted.
  const provisionalSignature=publicView(first?.publicState,{
    fence:context.fence,now:context.now,enabled:true,sourceUsable:()=>true,
  }).signature;
  if(!candidates.length&&!provisionalSignature)return [];
  const signatureSources=provisionalSignature ? first.publicState.signature.sourceIds : [];
  const ids=[...new Set([...candidates.flatMap(record=>record.sourceIds),...signatureSources])];
  const check=await runtime.buildSourceUsable(id,context.savedState,ids);
  const next=await runtime.lifeContext(id);
  const snap=store.readPersonaLife(id);
  if(!eligible(next)||!sameFence(context.fence,next.fence)||snap?.dirty||first.publicRevision!==snap.publicRevision||
    runtime.closed||runtime.memoryManagement?.has(id)||runtime.circleMembers&&!runtime.circleMembers().some(p=>p.id===id))return [];
  const usable=archivedPublicDynamics(snap.publicState,{fence:next.fence,now:next.now,sourceUsable:check});
  if(provisionalSignature){
    const checked=publicView(snap.publicState,{fence:next.fence,now:next.now,enabled:true,sourceUsable:check}).signature;
    const origin=signatureOrigin(id,opaqueLifeId(id,provisionalSignature.id));
    const ownAffect=store.readState?.(id,{now:next.now,profile:next.profile,memoryRevision:next.fence.memoryRevision,personaRevision:next.fence.personaRevision});
    if(checked&&!ownAffect?.dirty&&!ownAffect?.state?.clockUncertain){
      target.setPublicSignature?.(id,{
        signature:[...checked.body].slice(0,80).join('').trim(), origin,
        createdAt:checked.createdAt, expiresAt:checked.expiresAt,
        sourceDeps:snap.publicState.signature.sourceIds.map(source=>circleDynamicDependency(id,source)),
      });
    }
  }
  return target.reconcileDynamics(id,usable.map(record=>({
    sourceId:circleDynamicOrigin(id,opaqueLifeId(id,record.id)),
    source:/^dynamic:\d{4}-\d{2}-\d{2}:startup:/u.test(record.root)?'startup':'mood',
    text:record.body,createdAt:record.createdAt,
    deps:record.sourceIds.map(source=>circleDynamicDependency(id,source)),
  })));
}

export function ownCircleDynamicInput(route,tone,now,zone,locale) {
  const lang=/^en(?:-|$)/i.test(locale??'')?'en':'zh';
  const view=observationTone(tone?.mood,tone?.emotions,lang);
  return {name:route.name,time:new Date(now).toLocaleString(locale,{timeZone:zone}),
    mood:view.mood.label,emotions:view.activeEmotions.slice(0,3).map(item=>item.label)};
}

export function circlePublicView(runtime,id,legacy,now) {
  if(!runtime?.circleStore)return legacy;
  let rows;
  if(runtime.circleMembers&&!runtime.circleMembers().some(p=>p.id===id))rows=[];
  else {
    try { rows=runtime.circleStore.postHeads(id,{limit:48,beforeAt:now}); }
    catch(error) { if(error?.status!==404)throw error; rows=[]; }
  }
  const dynamics=(rows??[]).filter(row=>row.createdAt<=now).map(row=>({
    id:row.id,circlePostId:row.id,type:'dynamic',kind:null,body:row.text,createdAt:row.createdAt,
    visibility:'persona-home',images:row.images,source:row.source,
  }));
  const events=dynamics.map(row=>({eventId:row.id,kind:'dynamic',sourceType:'public',occurredAt:row.createdAt,status:'published',emoji:'💭'}));
  events.push(...(legacy.events??[]).filter(event=>event.kind!=='dynamic'));
  return {...legacy,dynamic:dynamics[0]??null,dynamics,events};
}
