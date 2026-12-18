import { createHash, randomUUID } from 'node:crypto';
import { imageAllowance, jsonEstimate } from '../companions/context-budget.mjs';
import { circleChatSummary, circleModelSlot, makeCircleRequest, parseCircleDecisions } from './cognition-prompt.mjs';

const HOUR=3_600_000, MAX_BATCH=6, MAX_IMAGES=2, MAX_PHOTOS_PER_POST=9;
const slots=Object.freeze({public:3500, direct:1600, peer:9000});
const minText=(s,n)=>typeof s==='string'?Array.from(s).slice(0,n).join(''):'';
const digest=s=>createHash('sha256').update(s).digest();
const jitter=(s, size)=>digest(s).readUInt32BE(0)%size;
const knownIds=x=>typeof x==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(x) && x!=='me';
const eventId=(...keys)=>'circle:'+digest(JSON.stringify(keys)).toString('hex');
const signalError=reason=>Object.assign(new Error(reason),{code:'CIRCLE_CANCELLED'});
const consentedPhoto=(item)=>item && typeof item.id==='string' && !item.missing && !item.url?.startsWith?.('data:');

function abortable(task, signal) {
  if(signal.aborted)return Promise.reject(signal.reason);
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve().then(()=>{signal.throwIfAborted();return task();}).then(resolve,reject)
      .finally(()=>signal.removeEventListener('abort',abort));
  });
}

function promptPosts(batch, actorId) {
  return batch.posts.map(p=>{
    const events=batch.events.filter(e=>e.postId===p.id);
    const ids=new Set(events.flatMap(e=>[e.commentId,e.replyToCommentId]).filter(Boolean));
    const newest=p.comments.filter(c=>ids.has(c.id)).slice(-12);
    const earlier=p.comments.filter(c=>!ids.has(c.id)).slice(-3);
    const publicComments=[...earlier,...newest].map(c=>({
      id:c.id,authorId:c.authorId,replyToCommentId:c.parentDeleted?null:c.replyToCommentId,
      text:minText(c.text,c.authorId==='me'?220:150),new:events.some(e=>e.commentId===c.id),
      ...(c.authorId==='me'&&c.parentAuthorId===actorId?{direct:true}:{}),
    }));
    return {
      id:p.id,authorId:p.authorId,text:minText(p.text,320),newPost:events.some(e=>e.kind==='post'),
      imageCount:(p.images??[]).slice(0,MAX_PHOTOS_PER_POST).length,
      likes:p.likes?.slice(-12).map(l=>l.authorId)??[],comments:publicComments,
    };
  });
}

/**
 * Backend scheduler. The durable public event log is the queue: a global
 * high-water plus per-actor seen cursor survives service restarts, with no
 * unauthenticated model input and no reposting a read batch. Only actors
 * selected for an AI post are eligible; user posts are always eligible.
 */
export function createCircleCognition({
  store, roster, self, relations, generate, foreground=()=>false,
  quiet=()=>false, locale=()=> 'en', now=Date.now, timeoutMs=35_000, onChanged=()=>{},
}){
  const db=store.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS circle_cognition_control (
      id INTEGER PRIMARY KEY CHECK(id=1), lease_token TEXT NOT NULL, until_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS circle_cognition_peers (
      post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE, actor_ids TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS circle_cognition_actor (
      actor_id TEXT PRIMARY KEY, until_ms INTEGER NOT NULL DEFAULT 0, last_post INTEGER, epoch INTEGER NOT NULL DEFAULT 0
    );
  `);
  const current=()=>!closed&&!foreground();
  const activeState=id=>db.prepare('SELECT * FROM circle_cognition_actor WHERE actor_id=?').get(id);
  const parentOf=commentId=>commentId&&db.prepare('SELECT id,author_id,deleted_at,reply_to_comment_id FROM comments WHERE id=?').get(commentId);
  const lease=()=>db.prepare('SELECT lease_token,until_ms FROM circle_cognition_control WHERE id=1').get();
  const acquire=(token,t)=>db.prepare(`INSERT INTO circle_cognition_control(id,lease_token,until_ms)
    VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET lease_token=excluded.lease_token,until_ms=excluded.until_ms
    WHERE circle_cognition_control.until_ms<=?`).run(token,t+timeoutMs+2000,t).changes===1;
  const release=token=>db.prepare('DELETE FROM circle_cognition_control WHERE id=1 AND lease_token=?').run(token);
  const updateRetry=(id,until)=>db.prepare(`INSERT INTO circle_cognition_actor(actor_id,until_ms)
    VALUES(?,?) ON CONFLICT(actor_id) DO UPDATE SET until_ms=excluded.until_ms`).run(id,until);
  const updatePost=(id,at)=>db.prepare(`INSERT INTO circle_cognition_actor(actor_id,last_post)
    VALUES(?,?) ON CONFLICT(actor_id) DO UPDATE SET last_post=excluded.last_post`).run(id,at);
  let closed=false, running=null, controller=null, runningActor=null, activeToken=null;

  function prune(id) {
    if(!knownIds(id))return;
    // Any prompt may include this person as a public addressee or source.
    controller?.abort(signalError('actor-inactive'));
    store.tx(()=>{
      store.markSeen(id,store.highWater(),{allowInactive:true});
      db.prepare(`UPDATE circle_cognition_peers SET actor_ids=(SELECT coalesce(json_group_array(value),'[]')
        FROM json_each(actor_ids) WHERE value<>?) WHERE EXISTS (SELECT 1 FROM json_each(actor_ids) WHERE value=?)`).run(id,id);
      db.prepare(`INSERT INTO circle_cognition_actor(actor_id,epoch) VALUES(?,1)
        ON CONFLICT(actor_id) DO UPDATE SET epoch=epoch+1,until_ms=0,last_post=NULL`).run(id);
    });
  }

  function peersFor(post, members) {
    const assigned=db.prepare('SELECT actor_ids FROM circle_cognition_peers WHERE post_id=?').get(post.id);
    if(assigned)return new Set(JSON.parse(assigned.actor_ids));
    const choices=members.filter(m=>m.id!==post.author_id).map(m=>{
      const edge=(relations?.observe?.(m.id,members)??[]).find(x=>x.targetId===post.author_id);
      const avg=['affection','intimacy','trust'].reduce((acc,k)=>acc+(Number.isFinite(edge?.[k])?edge[k]:50),0)/3;
      const disturbed=Math.abs(avg-50)+(['friction','thawing'].includes(edge?.trend?.key)?16:0);
      return {id:m.id,score:disturbed,tie:jitter(post.id+'\0'+m.id,65_536)};
    }).sort((a,b)=>b.score-a.score||a.tie-b.tie);
    const chosen=choices.slice(0,1+jitter(post.id,3)).map(x=>x.id);
    db.prepare('INSERT OR IGNORE INTO circle_cognition_peers(post_id,actor_ids) VALUES(?,?)').run(post.id,JSON.stringify(chosen));
    return new Set(JSON.parse(db.prepare('SELECT actor_ids FROM circle_cognition_peers WHERE post_id=?').get(post.id).actor_ids));
  }

  function eligible(actor, members, t) {
    const memberIds=new Set(members.map(x=>x.id)), cohorts=new Map();
    function rank(post,event){
      const by=event.actor_id;
      if(by===actor||by!=='me'&&!memberIds.has(by)||post.author_id!=='me'&&!memberIds.has(post.author_id))return null;
      let level;
      if(event.kind==='post'){
        if(by==='me')level='public';
        else{
          if(!cohorts.has(post.id))cohorts.set(post.id,peersFor(post,members));
          if(cohorts.get(post.id).has(actor))level='peer';
        }
      }else if(event.kind==='comment'){
        const parent=parentOf(event.reply_to_comment_id);
        if(by==='me'){
          if(parent?.author_id===actor && parent.deleted_at==null){
            if(store.canReply(actor,post.id,event.comment_id))level='direct';
          }else if(!event.reply_to_comment_id && post.author_id===actor && store.canReply(actor,post.id,event.comment_id))level='public';
        }else if(store.replyCount(post.id)<4 &&
          (parent?.author_id===actor && parent.deleted_at==null || !parent && !event.reply_to_comment_id && post.author_id===actor) &&
          store.canReply(actor,post.id,event.comment_id))level='peer';
      }
      if(!level)return false;
      return t < event.created_at + slots[level] + jitter(actor+':'+event.seq,level==='peer'?42_000:24_000) ? 'defer' : true;
    }
    return rank;
  }

  function select(readyMembers, t, members) {
    const ceiling=store.highWater();
    const ready=[];
    for(const actor of readyMembers){
      if((activeState(actor.id)?.until_ms??0)>t || store.seen(actor.id)>=ceiling)continue;
      const batch=store.pending(actor.id,{limit:MAX_BATCH,limitThrough:ceiling,eligiblePost:eligible(actor.id,members,t)});
      if(!batch.posts.length) {
        if(batch.cursor>store.seen(actor.id))store.markSeen(actor.id,batch.cursor);
        continue;
      }
      const priority=batch.events.some(e=>e.actorId==='me')?0:1;
      ready.push({actor,batch,priority});
    }
    return ready.sort((a,b)=>a.priority-b.priority||a.batch.events[0].seq-b.batch.events[0].seq||
      jitter(a.actor.id+ceiling,65_536)-jitter(b.actor.id+ceiling,65_536))[0];
  }

  function sourceFor(action,batch,prompt,actor,members){
    const p=prompt.find(p=>p.id===action.postId);
    if(!p || !members.has(p.authorId))return null;
    if(!store.hasPost(p.id))return null;
    const events=batch.events.filter(e=>e.postId===p.id);
    if(action.type==='reply'){
      const c=p.comments.find(c=>c.id===action.commentId);
      if(!c?.new || c.authorId===actor || !members.has(c.authorId) || !store.canReply(actor,p.id,c.id))return null;
      return {p,c,target:c.authorId};
    }
    if(!events.some(e=>e.kind==='post') || p.authorId===actor)return null;
    return {p,target:p.authorId};
  }

  function experienceExcerpt(row, actor, members, at) {
    const {sourceId,targetId,kind}=row??{};
    if(!knownIds(targetId)||!members.has(targetId)||!members.has(actor)||targetId===actor||
      !Number.isSafeInteger(row.at)||row.at>at||at-row.at>7*24*HOUR)return '';
    if(kind==='like'){
      const post=db.prepare('SELECT author_id,text FROM posts WHERE id=? AND deleted_at IS NULL').get(sourceId);
      return post?.author_id===targetId&&store.hasLike(sourceId,actor)?minText(post.text,48):'';
    }
    const note=db.prepare(`SELECT c.author_id,c.text,c.reply_to_comment_id,p.author_id AS post_author,p.text AS post_text,
      parent.author_id AS parent_author,parent.text AS parent_text,parent.deleted_at AS parent_deleted,
      ancestor.author_id AS ancestor_author,ancestor.deleted_at AS ancestor_deleted
      FROM comments c JOIN posts p ON p.id=c.post_id
      LEFT JOIN comments parent ON parent.id=c.reply_to_comment_id AND parent.post_id=c.post_id
      LEFT JOIN comments ancestor ON ancestor.id=parent.reply_to_comment_id AND ancestor.post_id=c.post_id
      WHERE c.id=? AND c.deleted_at IS NULL AND p.deleted_at IS NULL`).get(sourceId);
    if(!note||!members.has(note.post_author)||
      (note.reply_to_comment_id&&(!members.has(note.parent_author)||note.parent_deleted!=null)))return '';
    if(kind==='comment'&&note.author_id===actor&&!note.reply_to_comment_id&&note.post_author===targetId)
      return minText(note.post_text||note.text,48);
    if(kind==='reply'&&note.author_id===actor&&note.parent_author===targetId)
      return minText(note.parent_text||note.text,48);
    if(kind==='mediation'&&note.author_id==='me'&&note.parent_author===actor&&
      (note.ancestor_author?members.has(note.ancestor_author)&&note.ancestor_deleted==null&&note.ancestor_author===targetId
        :note.post_author===targetId))return minText(note.parent_text,48);
    return '';
  }

  function priorExperiences(actor,members,lang,at) {
    const active=new Set(['me',...members.map(x=>x.id)]);
    return (relations?.experiences?.(actor,{lang,at,limit:6})??[]).flatMap(row=>{
      const excerpt=experienceExcerpt(row,actor,active,at);
      return excerpt.trim()?[{...row,excerpt}]:[];
    }).slice(0,3);
  }

  function persist({token, actor,batch,prompt,history,decisions,view,members,epoch,at}){
    const observedActors=new Set(members.map(x=>x.id));
    observedActors.add('me');
    return store.tx(()=>{
      if(!current() || controller?.signal.aborted || lease()?.lease_token!==token ||
        lease().until_ms <= at || (activeState(actor)?.epoch??0)!==epoch || !observedActors.has(actor) ||
        store.seen(actor)>=batch.cursor) return {status:'yielded'};
      // Reject a response derived from content which disappeared during
      // inference, even if the model chose to publish to a different post.
      for(const shown of prompt){
        const p=store.cognitionPost(shown.id,{commentIds:shown.comments.map(c=>c.id)});
        if(!p || shown.comments.some(c=>!p.comments.some(l=>l.id===c.id&&l.authorId===c.authorId)))return {status:'yielded'};
      }
      if(history.some(row=>row.excerpt!==experienceExcerpt(row,actor,observedActors,at)))return {status:'yielded'};
      // A verified public user intervention on a two-peer exchange can thaw
      // its concrete relationship. Model output cannot select an arbitrary pair.
      let relationsChanged=false;
      for(const event of batch.events){
        if(event.actorId!=='me'||event.kind!=='comment'||!event.replyToCommentId)continue;
        const p=store.cognitionPost(event.postId), note=parentOf(event.commentId), parent=parentOf(event.replyToCommentId);
        if(!p||!note||note.deleted_at!=null||!parent||parent.deleted_at!=null||parent.author_id!==actor)continue;
        const ancestor=parentOf(parent.reply_to_comment_id);
        const target=ancestor?.deleted_at==null&&ancestor&&ancestor.author_id!=='me'?ancestor.author_id:p.authorId;
        if(target==='me'||target===actor||!observedActors.has(target))continue;
        if(relations?.record?.({selfId:actor,targetId:target,kind:'mediation',sourceId:note.id,at,ownAffect:view?.affect})?.applied)relationsChanged=true;
      }
      const publicTrigger=batch.events.some(e=>e.actorId==='me'&&store.hasPost(e.postId) &&
        (e.kind==='post' || parentOf(e.commentId)?.deleted_at==null&&parentOf(e.commentId)));
      const keys=new Set();
      let actions=0;
      for(const action of decisions??[]){
        const key=action.type+':'+(action.commentId??action.postId??'new');
        if(keys.has(key))continue;
        keys.add(key);
        try{
          if(action.type==='post'){
            // A purely AI chain cannot spawn fresh top-level posts indefinitely.
            if(!publicTrigger || (activeState(actor)?.last_post??-Infinity)>at-6*HOUR)continue;
            const post=store.post({actor,text:action.text,source:'circle_ai',sourceId:eventId(actor,batch.cursor,'post'),createdAt:at});
            if(post){updatePost(actor,at);actions++;}
            continue;
          }
          const source=sourceFor(action,batch,prompt,actor,observedActors);
          if(!source)continue;
          if(action.type==='like'){
            const already=store.hasLike(source.p.id,actor);
            if(already)continue;
            store.like({actor,postId:source.p.id,liked:true,includePost:false});
            if(source.target!=='me')relations?.record?.({selfId:actor,targetId:source.target,
              kind:'like',sourceId:source.p.id,at,ownAffect:view?.affect});
            actions++;
            continue;
          }
          // At most one top-level comment per actor/post, and only on a new post event.
          if(action.type==='comment'&&store.hasTopLevelComment(source.p.id,actor))continue;
          const comment=store.comment({actor,postId:source.p.id,text:action.text,
            replyToCommentId:source.c?.id??null,sourceId:eventId(actor,source.p.id,source.c?.id??'comment'),createdAt:at});
          if(comment){
            if(source.target!=='me')relations?.record?.({selfId:actor,targetId:source.target,kind:action.type,
              sourceId:comment.id,delta:action.delta,emotion:action.emotion,at,ownAffect:view?.affect});
            actions++;
          }
        }catch(error){
          if(!String(error?.code??'').startsWith('CIRCLE_'))throw error;
          // Deleted source / stale turn / invalid model action: no cursor rewind.
        }
      }
      store.markSeen(actor,batch.cursor);
      updateRetry(actor,0);
      return {status:decisions===null?'invalid':'processed',actions,cursor:batch.cursor,...(relationsChanged?{relationsChanged:true}:{})};
    });
  }

  async function work(){
    if(!current())return {status:'foreground'};
    const token=randomUUID(), t=now();
    const ctl=new AbortController();
    controller=ctl;
    const timer=setTimeout(()=>ctl.abort(signalError('deadline')),timeoutMs);
    timer.unref?.();
    const signal=ctl.signal;
    const list=async()=>[...new Map((await roster()).filter(x=>knownIds(x?.id) && !x.hidden && x.active!==false).map(x=>[x.id,x])).values()];
    try{
      const members=await abortable(list,signal);
      if(!current())return {status:'foreground'};
      const barrier=store.highWater();
      if(!members.some(x=>store.seen(x.id)<barrier))return {status:'empty'};
      // Let other actors proceed even while one actor is configured quiet.
      const ready=[];
      for(const candidate of members){
        if(store.seen(candidate.id)>=barrier)continue;
        if(!await abortable(()=>quiet(candidate.id),signal))ready.push(candidate);
      }
      if(!ready.length)return {status:'empty'};
      if(!current())return {status:'foreground'};
      if(!acquire(token,t))return {status:'leased'};
      activeToken=token;
      // Rank against the full active membership, not only model-ready actors.
      const selected=select(ready,now(),members);
      if(!selected)return {status:'empty'};
      const {actor:{id},batch}=selected;
      runningActor=id;
      const epoch=activeState(id)?.epoch??0;
      const view=await abortable(()=>self(id),signal);
      const inBatchPeers=(relations?.observe?.(id,members)??[]).map(edge=>({
        ...edge,hint:relations.assess?.(id,edge.targetId,view?.affect,now())?.hint,
      }));
      const language=locale(), history=priorExperiences(id,members,language,now());
      const request=makeCircleRequest({actorId:id,locale:language,self:view,members,peer:inBatchPeers,history,posts:promptPosts(batch,id)});
      if(!current()||await abortable(()=>quiet(id),signal))return {status:'yielded'};
      let raw;
      try{
        raw=await abortable(()=>generate({actorId:id,signal,backupModel:store.settings().backupModel,request,
          images:batch.posts.filter(p=>p.authorId==='me').flatMap(p=>(p.images??[]).filter(consentedPhoto).map(image=>({postId:p.id,image}))).slice(0,MAX_IMAGES)}),signal);
      }catch(error){
        if(!signal.aborted)updateRetry(id,now()+60_000);
        throw error;
      }
      if(!current()||signal.aborted||await abortable(()=>quiet(id),signal))return {status:'yielded'};
      const live=await abortable(list,signal);
      const result=persist({token,actor:id,batch,prompt:request.data.posts,decisions:parseCircleDecisions(raw),view,members:live,epoch,at:now(),history:request.data.self.recentPublicExperiences?history.slice(0,request.data.self.recentPublicExperiences.length):[]});
      if(result.actions||result.relationsChanged)onChanged({actorId:id,actions:result.actions});
      return result;
    }catch(error){
      if(signal.aborted){
        if(runningActor&&signal.reason?.message==='deadline'&&!closed)updateRetry(runningActor,now()+60_000);
        return {status:signal.reason?.message==='deadline'?'timeout':'yielded'};
      }
      throw error;
    }finally{
      clearTimeout(timer);
      if(activeToken&&!closed)release(token);
      controller=null;activeToken=null;
      runningActor=null;
    }
  }

  function briefForChat(id,{budgetTokens=250}={}){
    if(!knownIds(id)||budgetTokens<64)return '';
    const posts=store.postHeads('me',{limit:3});
    const lang=String(locale()).toLowerCase().startsWith('zh')?'zh':'en';
    const localized=lang==='zh'?{post:'用户动态',image:'[动态配图]',user:'用户评论',own:'你在圈内的评论'}
      :{post:'user post',image:'[image post]',user:'user comment',own:'your public comment'};
    const postItems=posts.map(x=>({type:localized.post,text:x.text||((x.images?.length??x.imageCount??0)?localized.image:'')}));
    // Consult only the selected persona's publicly visible exchange with me.
    const interactions=db.prepare(`SELECT c.id,c.post_id,c.author_id FROM comments AS c
      JOIN posts AS p ON p.id=c.post_id
      LEFT JOIN comments AS parent ON c.reply_to_comment_id=parent.id AND parent.deleted_at IS NULL
      WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL AND
      ((c.author_id=? AND (p.author_id='me' OR parent.author_id='me')) OR
      (c.author_id='me' AND (p.author_id=? OR parent.author_id=?)))
      ORDER BY c.created_at DESC,c.id DESC LIMIT 8`).all(id,id,id);
    const commentItems=[];
    for(const row of interactions){
      if(commentItems.length>=3)break;
      const visible=store.cognitionPost(row.post_id,{commentIds:[row.id]})?.comments?.find(c=>c.id===row.id);
      if(visible)commentItems.push({type:row.author_id==='me'?localized.user:localized.own,text:visible.text});
    }
    const interleaved=[];for(let i=0;i<3;i++){if(postItems[i])interleaved.push(postItems[i]);if(commentItems[i])interleaved.push(commentItems[i]);}
    return circleChatSummary(interleaved,budgetTokens,lang);
  }
  return {
    tick(){
      if(running)return running;
      running=work().finally(()=>{running=null;});
      return running;
    },
    briefForChat, prune,
    preempt(){controller?.abort(signalError('foreground-chat'));},
    close(){
      controller?.abort(signalError('closed'));
      if(activeToken)release(activeToken);
      closed=true;
      return running?.catch(()=>{})??Promise.resolve();
    },
  };
}

export function createCircleRuntimeGenerate(runtime,{imageForModel=async()=>null}={}){
  return async ({actorId,signal,backupModel,request,images})=>{
    const slot=circleModelSlot(backupModel), profile=await runtime.profileForUse(actorId,{requireModel:!slot});
    const main=profile.model;
    const configs=slot&&(!main||slot.provider!==main.provider||slot.model!==main.model)?[slot,main].filter(Boolean):[main];
    let last;
    for(const config of configs){
      signal.throwIfAborted();
      let prepared;
      try{prepared=await runtime.prepareCompanionCall(config,signal,'circle-cognition',0,700);}
      catch(error){signal.throwIfAborted();last=error;continue;}
      // Do not fall back after a dispatched request: at most one inference.
      const blocks=[];
        const selectedImages=[];
        if(prepared.inputModalities?.includes('image') && runtime.options?.maibot?.enableVisualMessage!==false) {
          const window=prepared.context?.contextWindow;
          const max=Math.min(MAX_IMAGES,imageAllowance(window,700)??1);
          for(const x of images.slice(0,max)){
            signal.throwIfAborted();
            if(!consentedPhoto(x.image))continue;
            try{
              const part=await imageForModel(x.image,signal);
              if(part?.type==='image'&&part.attachment){
                selectedImages.push(x.postId);
                blocks.push({type:'text',text:`Public image for post ${x.postId}`},part);
              }
            } catch {signal.throwIfAborted();}
          }
        }
        const input={...request.data,visualPostIds:selectedImages};
        // Extremely small host contexts get a safe text-only config or fail
        // normal host admission rather than splitting into more model calls.
        if(Number.isFinite(prepared.context?.contextWindow) &&
          jsonEstimate(input)+blocks.length/2*2048+700>prepared.context.contextWindow*.76) {
          blocks.length=0;input.visualPostIds=[];
        }
        return await runtime.generate(profile,request.system,null,{
          messages:[{role:'user',content:[{type:'text',text:JSON.stringify(input)},...blocks]}],
          kind:'circle-cognition',preparedCall:prepared,signal,
          learningMaxTokens:700,sessionId:`circle-cognition:${actorId}`,
        });
    }
    throw last??new Error('Circle model unavailable');
  };
}
