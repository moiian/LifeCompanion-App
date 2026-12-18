import { openCircleStore } from './store.mjs';
import { createCircleMedia } from './media.mjs';
import { openPeerRelations } from './relations.mjs';
import { createCircleCognition, createCircleRuntimeGenerate } from './cognition.mjs';
import { importCircleDynamics } from './dynamics.mjs';
import { localizedProfile } from '../companions/profiles.mjs';
import { observationTone } from '../companions/affect-semantics.mjs';
import { isQuietTime } from '../companions/dialogue.mjs';

export async function installCircle(runtime, home) {
  const locale=()=>runtime.locale();
  const people=()=>runtime.store.circleDirectory(locale());
  const active=p=>!p.hidden&&!runtime.memoryManagement.has(p.id);
  const members=()=>people().filter(active);
  runtime.circleMembers=members;
  const tickClock=runtime.options.circleNow??Date.now;
  const media=runtime.circleMedia=createCircleMedia({home,attachments:runtime.ctx.attachments});
  const store=runtime.circleStore=openCircleStore({home,media,now:tickClock,visible:id=>members().some(p=>p.id===id)});
  const relations=runtime.circleRelations=openPeerRelations({db:store.db,members,now:tickClock});
  const cognition=runtime.circleCognition=createCircleCognition({
    store,relations,locale,now:tickClock,
    roster:()=>members().map(p=>({...p,publicIntro:store.profile(p.id).signature})),
    self:async id=>{
      const profile=await runtime.store.getProfile(id);
      const projected=localizedProfile(profile,locale());
      // No conversation-state projection, messages, private impressions or MemOS queries here.
      const res=runtime.affectConfig(profile).enabled ? runtime.affectStore?.readState(id,{profile,now:tickClock()}) : null;
      const own=res&&!res.dirty ? relations.overlay(id,res.state,tickClock()) : null;
      const affect=own ? {mood:own.mood,emotions:own.emotions,relation:own.relation} : null;
      return {personality:projected.personality,affect,simulated:affect?observationTone(affect.mood,affect.emotions,locale()):null};
    },
    foreground:()=>runtime.closed||runtime.hasBusyForegroundChat(),
    quiet:async id=>{
      if(!members().some(x=>x.id===id))return true;
      const p=await runtime.store.getProfile(id), clock=await runtime.clock();
      return isQuietTime(p.settings?.quietHours,new Date(clock.currentTime),clock.timeZone);
    },
    generate:createCircleRuntimeGenerate(runtime,{imageForModel:(m,s)=>media.imageForModel(m,s)}),
    onChanged:({actorId})=>runtime.emit(actorId,'circle'),
  });
  store.db.exec('CREATE TABLE IF NOT EXISTS circle_lifecycle (actor_id TEXT PRIMARY KEY, hidden INTEGER NOT NULL)');
  // The native delete runs with the Node host stopped. Only purge identities
  // which used to exist here; a fresh restore may receive Circle before personas.
  runtime.reconcileCirclePeople=()=>{
    const current=new Map(people().map(p=>[p.id,p]));
    store.tx(()=>{
      for(const prior of store.db.prepare('SELECT * FROM circle_lifecycle').all()){
        const p=current.get(prior.actor_id);
        if(!p) {
          cognition.prune(prior.actor_id);store.forgetActor(prior.actor_id);relations.clear(prior.actor_id);
          store.db.prepare('DELETE FROM circle_lifecycle WHERE actor_id=?').run(prior.actor_id);
        } else if(p.hidden&&!prior.hidden) cognition.prune(p.id);
      }
      const remember=store.db.prepare('INSERT INTO circle_lifecycle VALUES(?,?) ON CONFLICT(actor_id) DO UPDATE SET hidden=excluded.hidden WHERE hidden!=excluded.hidden');
      for(const p of current.values())remember.run(p.id,Number(p.hidden));
    });
  };
  runtime.reconcileCirclePeople();
  for(const p of members())await importCircleDynamics(runtime,p.id);
}

export function startCircleWorker(runtime) {
  if(!runtime.circleCognition||runtime.circleTimer)return;
  // This timer is a SQLite watermark poll, not model keepalive; it never
  // touches the provider or extends its idle TTL when all cursors are caught up.
  runtime.circleTimer=setInterval(()=>{
    if(runtime.closed||runtime.circleTickRunning)return;
    runtime.circleTickRunning=true;
    Promise.resolve().then(async()=>{
      runtime.reconcileCirclePeople();
      await runtime.circleCognition.tick();
    }).catch(e=>{if(!runtime.closed)runtime.ctx.logger.warn('CIRCLE_TICK_FAILED: '+(e.code??'CIRCLE_OPERATION_FAILED'));})
      .finally(()=>{runtime.circleTickRunning=false;});
  },15_000);
  runtime.circleTimer.unref?.();
}
