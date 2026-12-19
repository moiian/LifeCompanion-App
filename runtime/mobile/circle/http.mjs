import { requireMobileSession } from '../auth.mjs';
import { circleError, circleId } from './store.mjs';
import { CIRCLE_MAX_UPLOAD_BODY } from './media.mjs';

const send=(res,status,value,extra={})=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra});
  res.end(JSON.stringify(value));
};
function fields(value, allowed, required=[]) {
  if(value==null||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k))||
    required.some(k=>!Object.hasOwn(value,k)))throw circleError('CIRCLE_INVALID_FIELDS');
  return value;
}
async function body(req,max=32*1024) {
  const input=[], mime=req.headers['content-type']??'';
  if(Number(req.headers['content-length'])>max)throw circleError('CIRCLE_REQUEST_TOO_LARGE',413);
  let n=0;
  for await(const chunk of req.iterator({destroyOnReturn:false})){const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);n+=buf.length;
    if(n>max)throw circleError('CIRCLE_REQUEST_TOO_LARGE',413); input.push(buf);}
  // Android may supply its default form header even when no entity was sent.
  if(!n)return {};
  if(!/^application\/json(?:\s*;|$)/i.test(mime))throw circleError('CIRCLE_JSON_REQUIRED',415);
  try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(input)));}
  catch{throw circleError('CIRCLE_INVALID_JSON');}
}
function page(query) {
  if([...query.keys()].some(k=>!['limit','cursor'].includes(k)||query.getAll(k).length!==1))throw circleError('CIRCLE_INVALID_QUERY');
  return {limit:query.get('limit'),cursor:query.get('cursor')};
}
const routes = [
  [/^feed$/, ['GET']], [/^authors\/[^/]+\/posts$/, ['GET']],
  [/^notices$/, ['GET']], [/^notices\/read$/, ['POST']],
  [/^uploads$/, ['POST']], [/^media\/[^/]+$/, ['GET']],
  [/^settings$/, ['GET','PATCH']], [/^profiles\/[^/]+$/, ['GET','PATCH']],
  [/^posts$/, ['POST']], [/^posts\/[^/]+$/, ['DELETE']],
  [/^posts\/[^/]+\/like$/, ['POST','DELETE']], [/^posts\/[^/]+\/comments$/, ['POST']],
  [/^posts\/[^/]+\/comments\/[^/]+$/, ['DELETE']],
];
function safePath(raw) {
  const bare=raw.split('?')[0]; if(!bare.startsWith('/droy/circle/'))throw circleError('CIRCLE_ROUTE_NOT_FOUND',404);
  let parts;
  try {parts=bare.slice('/droy/circle/'.length).split('/').map(decodeURIComponent);}
  catch{throw circleError('CIRCLE_INVALID_PATH');}
  if(parts.some(x=>!x||x.length>160||!/^[-a-zA-Z0-9_.:]+$/.test(x)||x==='.'||x==='..'))throw circleError('CIRCLE_INVALID_PATH');
  return parts;
}
async function metadata(runtime, id) {
  const own=id==='me', p=own ? await runtime.store.getUserProfile() : runtime.circleMembers().find(v=>v.id===id);
  if(!p)throw circleError('CIRCLE_AUTHOR_NOT_FOUND',404);
  const raw=own?p.avatarUrl:p.avatar;
  const avatar=typeof raw==='string'&&/^\/droy\/companions\/[a-zA-Z0-9_./:%-]+$/.test(raw)&&!raw.includes('..')?raw:null;
  return {...runtime.circleStore.profile(id),id,nickname:own?(p.name||(runtime.locale()==='en'?'Me':'我')):p.nickname,avatar};
}
const profiles=runtime=>Promise.all(['me',...runtime.circleMembers().map(p=>p.id)].map(id=>metadata(runtime,id)));

export function createCircleHandler(runtime) {
  return async(req,res)=>{
    if(!requireMobileSession(req,res))return;
    try{
      const p=safePath(req.url),[resource,id,action,child]=p, m=req.method;
      const allowed=routes.find(([pattern])=>pattern.test(p.join('/')))?.[1];
      if(!allowed)throw circleError('CIRCLE_ROUTE_NOT_FOUND',404);
      if(!allowed.includes(m)) {
        req.resume();
        return send(res,405,{error:'CIRCLE_METHOD_NOT_ALLOWED'},{Allow:allowed.join(', ')});
      }
      const q=new URL(req.url,'http://127.0.0.1').searchParams;
      const listing=(resource==='feed'&&p.length===1)||(resource==='authors'&&p.length===3&&action==='posts')||
        (resource==='notices'&&p.length===1);
      if(!listing&&q.size)throw circleError('CIRCLE_INVALID_QUERY');
      const s=runtime.circleStore,media=runtime.circleMedia;
      if(!s||runtime.closed)throw circleError('CIRCLE_UNAVAILABLE',503);
      const notify=()=>runtime.emit?.(null,'circle');
      if(listing&&m==='GET'){
        const args=page(q);
        if(resource==='notices')return send(res,200,{...s.notices(args),profiles:await profiles(runtime)});
        return send(res,200,{...s.feed({...args,...(resource==='authors'?{authorId:circleId(id)}:{})}),profiles:await profiles(runtime)});
      }
      if(resource==='uploads'&&p.length===1&&m==='POST'){
        const input=fields(await body(req,CIRCLE_MAX_UPLOAD_BODY),['mime','base64'],['mime','base64']);
        return send(res,201,{media:await media.upload(input)});
      }
      if(resource==='media'&&p.length===2&&m==='GET'){
        if(!/^[a-f0-9]{64}$/.test(id))throw circleError('CIRCLE_INVALID_MEDIA_ID');
        const item=await media.read(id);
        if(!item)return send(res,404,{error:'CIRCLE_MEDIA_MISSING',missing:true});
        res.writeHead(200,{'Content-Type':item.mime,'Content-Length':item.data.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        return res.end(item.data);
      }
      if(resource==='settings'&&p.length===1){
        if(m==='GET')return send(res,200,s.settings());
        if(m==='PATCH'){
          const input=fields(await body(req),['backupModel'],['backupModel']);
          if(input.backupModel!==null)fields(input.backupModel,['provider','model'],['provider','model']);
          const settings=s.patchSettings(input);return send(res,200,settings);
        }
      }
      if(resource==='profiles'&&p.length===2){
        circleId(id);
        if(m==='GET')return send(res,200,await metadata(runtime,id));
        if(m==='PATCH'){
          const input=fields(await body(req),['coverPresetId','coverMediaId','signature']);
          if(!Object.keys(input).length||(Object.hasOwn(input,'coverMediaId')&&Object.hasOwn(input,'coverPresetId')))throw circleError('CIRCLE_INVALID_PROFILE');
          const patch={...input};
          if('coverMediaId' in input){delete patch.coverMediaId;
            patch.coverMedia=input.coverMediaId===null?null:(await media.resolveImages([input.coverMediaId]))[0];}
          s.patchProfile(id,patch);notify();return send(res,200,await metadata(runtime,id));
        }
      }
      if(resource==='posts'){
        if(p.length===1&&m==='POST'){
          const input=fields(await body(req),['text','imageIds']);
          if(Object.hasOwn(input,'text')&&typeof input.text!=='string')throw circleError('CIRCLE_INVALID_TEXT');
          const post=s.post({actor:'me',text:input.text??'',images:await media.resolveImages('imageIds' in input?input.imageIds:[])});
          notify();return send(res,201,{post});
        }
        if(p.length===2&&m==='DELETE'){fields(await body(req),[]);const result=s.deletePost({postId:id});notify();return send(res,200,result);}
        if(p.length===3&&action==='like'&&['POST','DELETE'].includes(m)){
          fields(await body(req),[]);const result=s.like({postId:id,liked:m==='POST'});notify();return send(res,200,result);}
        if(p.length===3&&action==='comments'&&m==='POST'){
          const input=fields(await body(req),['text','replyToCommentId'],['text']);
          const comment=s.comment({postId:id,text:input.text,replyToCommentId:input.replyToCommentId??null});
          notify();return send(res,201,{comment});}
        if(p.length===4&&action==='comments'&&m==='DELETE'){fields(await body(req),[]);
          const result=s.deleteComment({postId:id,commentId:child});notify();return send(res,200,result);}
      }
      if(resource==='notices'&&id==='read'&&p.length===2&&m==='POST'){fields(await body(req),[]);
        const result=s.readNotices();notify();return send(res,200,result);}
      throw circleError('CIRCLE_ROUTE_NOT_FOUND',404);
    }catch(e){
      req.resume();
      // Never return error messages, backend selectors, local paths or stacks.
      const known=/^CIRCLE_[A-Z_]+$/.test(e?.code);
      const status=known&&Number.isInteger(e.status)&&e.status>=400&&e.status<600?e.status:(known?400:500);
      return send(res,status,{error:known?e.code:'CIRCLE_OPERATION_FAILED'});
    }
  };
}
