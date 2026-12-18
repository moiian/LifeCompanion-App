import { canonical } from '@droyagent/memory/schema';
import { fail, hash, LIMIT, syncDirection } from '../memory-sync/github.mjs';
import { verifyNoSecrets } from '../memory-sync/snapshot.mjs';

const fields = {
  posts: 'id author_id text images_json source source_id created_at deleted_at',
  likes: 'post_id author_id created_at',
  comments: 'id post_id author_id text reply_to_comment_id created_at deleted_at source_id',
  notices: 'id type post_id comment_id actor_id created_at read_at',
  circle_profiles: 'owner_id cover_preset_id cover_media_json signature',
  circle_post_sources: 'post_id source_id',
  circle_public_signatures: 'owner_id signature expires_at origin source_deps_json',
  peer_relations: 'self_id target_id affection intimacy trust conflict_since repaired_at updated_at',
  peer_relation_events: 'self_id target_id source_id kind created_at da di dt emotion_json mode',
};
const portableTables = ['circle_post_sources','circle_public_signatures','peer_relations','peer_relation_events'];
const isDynamic = post => ['startup','mood'].includes(post.source);
const types = ['image/jpeg','image/png','image/webp','image/gif'];
const emotionKeys = ['joy','warmth','sadness','selfBlame','irritation','anxiety','shyness'];
const cols = Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.split(' ')]));
const keys = Object.keys(cols);
const invalid = () => fail('SYNC_CIRCLE_SNAPSHOT_INVALID');
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(x);
const sourceId = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,299}$/.test(x);
const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const int = (x,a,b) => Number.isSafeInteger(x) && x>=a && x<=b;
const time = x => int(x,0,Number.MAX_SAFE_INTEGER);
const str = (x,n) => typeof x === 'string' && [...x].length<=n && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(x);
const optional = (x,fn) => x===null || fn(x);
const shape = (o,fields) => o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).length===fields.length && fields.every(k=>Object.hasOwn(o,k));
const parse = x => { try { return JSON.parse(x); } catch { invalid(); } };
const media = m => shape(m,['id','mime','width','height','bytes']) && id(m.id) &&
  types.includes(m.mime) && int(m.bytes,1,20*1024**2) &&
  optional(m.width,x=>int(x,1,32768)) && optional(m.height,x=>int(x,1,32768));
const imageList = xs => Array.isArray(xs) && xs.length<=9 && xs.every(media) &&
  new Set(xs.map(x=>x.id)).size===xs.length;
const portablePeer = r => id(r.self_id) && r.self_id!=='me' && id(r.target_id) &&
  r.target_id!=='me' && r.self_id!==r.target_id;
const pathsOrImages = /(?:file:\/\/|content:\/\/|(?:^|\s)(?:\/data\/(?:user|data)\/|[A-Z]:\\)|\b(?:iVBORw0KGgo|R0lGOD|UklGR)[A-Za-z0-9+/]{28,}|\/9j\/[A-Za-z0-9+/]{28,})/iu;
function scanText(text){
  if(pathsOrImages.test(text))fail('SYNC_SENSITIVE_CONTENT');
}
export function validateCircleSnapshot(value){
  // Pre-release synthetic fixtures without dependency metadata are safe only
  // when they have no live legacy dynamics which could depend on private sources.
  if(shape(value,['version',...keys.filter(k=>!['circle_post_sources','circle_public_signatures'].includes(k))])&&
      Array.isArray(value.posts)&&value.posts.every(p=>p&&!isDynamic(p)))value={...value,circle_post_sources:[],circle_public_signatures:[]};
  if(!shape(value,['version',...keys])||value.version!==1)invalid();
  const legacy = new Set(), bindings = new Map();
  for(const k of keys){
    if(!Array.isArray(value[k])||value[k].length>50_000)invalid();
    for(const row of value[k]){
      if(!shape(row,cols[k]))invalid();
      for(const [name,v] of Object.entries(row)){
        if(name==='source_id'){if(!optional(v,sourceId))invalid();}
        else if(name.endsWith('_id')){if(!optional(v,id))invalid();}
        else if(name.endsWith('_at')||name==='conflict_since'){if(!optional(v,time))invalid();}
      }
      switch(k){
        case 'posts': {
          if(!id(row.id)||!id(row.author_id)||!time(row.created_at)||
            !['user','circle_ai','startup','mood'].includes(row.source)||!str(row.text,2000)||
            typeof row.images_json!=='string'||!imageList(parse(row.images_json)))invalid();
          if(isDynamic(row)){
            if(!optional(row.source_id,digest))invalid();
            if(row.deleted_at===null)legacy.add(row.id);
          }
          scanText(row.text);
          break;
        }
        case 'comments':
          if(!id(row.id)||!id(row.post_id)||!id(row.author_id)||!time(row.created_at)||!str(row.text,500))invalid();
          scanText(row.text);break;
        case 'likes': if(!id(row.post_id)||!id(row.author_id)||!time(row.created_at))invalid();break;
        case 'notices': if(!id(row.id)||!id(row.post_id)||!id(row.actor_id)||!time(row.created_at)||
          !['like','comment','reply'].includes(row.type))invalid();break;
        case 'circle_profiles':
          if(!id(row.owner_id)||!str(row.signature,80)||
            !optional(row.cover_media_json,x=>typeof x==='string' && media(parse(x))))invalid();
          scanText(row.signature);break;
        case 'circle_post_sources': {
          if(!legacy.has(row.post_id)||!digest(row.source_id))invalid();
          let set=bindings.get(row.post_id);
          if(!set)bindings.set(row.post_id,set=new Set());
          if(set.has(row.source_id)||set.size>=128)invalid();
          set.add(row.source_id);
          break;
        }
        case 'circle_public_signatures': {
          if(!id(row.owner_id)||row.owner_id==='me'||!str(row.signature,80)||!row.signature.trim()||
            !time(row.expires_at)||!digest(row.origin)||typeof row.source_deps_json!=='string')invalid();
          const deps=parse(row.source_deps_json);
          if(!Array.isArray(deps)||deps.length>128||!deps.every(digest)||
            deps.some((d,i)=>i>0&&d<=deps[i-1])||row.source_deps_json!==JSON.stringify(deps))invalid();
          scanText(row.signature);break;
        }
        case 'peer_relations':
          if(!portablePeer(row)||!time(row.updated_at)||
            !['affection','intimacy','trust'].every(x=>int(row[x],0,100)))invalid();break;
        case 'peer_relation_events': {
          if(!portablePeer(row)||!time(row.created_at)||!sourceId(row.source_id)||
              !['like','comment','reply','mediation'].includes(row.kind)||
              !['repair','frank','ordinary'].includes(row.mode)||
              !['da','di','dt'].every(x=>int(row[x],-10,10))||typeof row.emotion_json!=='string')invalid();
          const emotion = parse(row.emotion_json);
          if(!emotion||typeof emotion!=='object'||Array.isArray(emotion)||
            !Object.entries(emotion).every(([k,n])=>emotionKeys.includes(k)&&typeof n==='number'&&n>=0&&n<=.22))invalid();
          break;
        }
      }
    }
  }
  verifyNoSecrets(value);
  if(Buffer.byteLength(canonical(value)+'\n')>LIMIT)fail('SYNC_LIMIT');
  return value;
}
const portableMedia = ({id,mime,width,height,bytes})=>({id,mime,width:width??null,height:height??null,bytes});
export function captureCircle(store){
  const rows=store.exportData();
  for(const row of rows.posts) {
    row.images_json = JSON.stringify(row.deleted_at===null?parse(row.images_json).map(portableMedia):[]);
    if(row.deleted_at!==null)row.text='';
  }
  for(const row of rows.comments)if(row.deleted_at!==null)row.text='';
  for(const row of rows.circle_profiles)if(row.cover_media_json!==null)row.cover_media_json=JSON.stringify(portableMedia(parse(row.cover_media_json)));
  rows.circle_post_sources=store.db.prepare(`SELECT s.post_id,s.source_id FROM circle_post_sources s
    JOIN posts p ON p.id=s.post_id WHERE p.source IN ('startup','mood') AND p.deleted_at IS NULL`).all();
  for(const k of portableTables.slice(1))rows[k]=store.db.prepare('SELECT '+cols[k].join(',')+' FROM '+k).all();
  for(const k of keys)rows[k].sort((a,b)=>{
    const left=canonical(a),right=canonical(b);
    return left<right?-1:left>right?1:0;
  });
  return validateCircleSnapshot({version:1,...rows});
}
const payloadHash = snapshot => keys.some(k=>snapshot[k].length)?hash(snapshot):null;
const receipt = (store,repositoryId) => {
  if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='circle_sync_receipts'").get())return null;
  const r=store.db.prepare('SELECT local_hash,remote_hash FROM circle_sync_receipts WHERE repository_id=?').get(repositoryId);
  return r?{localHash:r.local_hash,remoteHash:r.remote_hash}:null;
};
function saveReceipt({db},repositoryId,localHash,remoteHash){
  db.exec('CREATE TABLE IF NOT EXISTS circle_sync_receipts(repository_id INTEGER PRIMARY KEY,local_hash TEXT NOT NULL,remote_hash TEXT NOT NULL)');
  db.prepare('INSERT INTO circle_sync_receipts VALUES(?,?,?) ON CONFLICT(repository_id) DO UPDATE SET local_hash=excluded.local_hash,remote_hash=excluded.remote_hash')
    .run(repositoryId,localHash,remoteHash);
}

export function validateCircleSyncInput(input){
  if(!['circle-inspect','circle-sync'].includes(input?.operation)||
     !Object.keys(input).every(k=>['operation','repository','repositoryId','token','confirmed','choice'].includes(k))||
     !int(input.repositoryId,1,Number.MAX_SAFE_INTEGER)||
     (input.operation==='circle-sync'?input.confirmed!==true || (input.choice!==undefined&&!digest(input.choice)):
       input.confirmed!==undefined||input.choice!==undefined))fail('SYNC_INVALID_INPUT');
}
export async function runCircleSync({store,github,input,signal}){
  validateCircleSyncInput(input);
  if(!store||typeof store.exportData!=='function'||typeof store.restoreData!=='function')fail('SYNC_NOT_READY');
  const known=receipt(store,input.repositoryId),snapshot=captureCircle(store);
  const localDigest=value=>payloadHash(value)??(known?hash(value):null);
  const localHash=localDigest(snapshot);
  signal?.throwIfAborted();
  const remote=await github.inspect({circleOnly:true});
  if(remote.repositoryId!==input.repositoryId)fail('SYNC_REPOSITORY_CHANGED');
  const raw=await github.readCircle(remote);
  const remoteSnapshot=raw===null?null:validateCircleSnapshot(raw);
  const remoteHash=remoteSnapshot?hash(remoteSnapshot):null;
  const direction=syncDirection({localHash,remoteHash,receipt:known});
  const choice=direction==='restore'?hash([input.repositoryId,remoteHash,localHash]):undefined;
  if(input.operation==='circle-inspect'){
    return {repositoryId:input.repositoryId,local:!!localHash,remote:!!remoteHash,direction,
      ...(choice?{restoreChoice:choice}:{}),
      counts: remoteSnapshot?Object.fromEntries(keys.map(k=>[k,remoteSnapshot[k].length])):null};
  }
  // Do not import into a live changed dataset or push over a newly observed remote revision.
  if(input.choice!==undefined && input.choice!==choice)fail('SYNC_RESTORE_REFRESH');
  if(direction==='restore'&&input.choice!==choice)fail('SYNC_RESTORE_CONFIRM_REQUIRED');
  if(['missing','conflict'].includes(direction))return {status:direction,commit:null};
  signal?.throwIfAborted();
  if(localDigest(captureCircle(store))!==localHash)fail('SYNC_LOCAL_CHANGED');
  if(direction==='restore'){
    store.tx(()=>{
      // Existing explicit forget fences win even over an older cloud snapshot.
      const forgotten=store.db.prepare('SELECT 1 FROM circle_forgotten_sources WHERE actor_id=? AND source_id=?');
      const activeLegacy=new Map(remoteSnapshot.posts.filter(p=>isDynamic(p)&&p.deleted_at===null).map(p=>[p.id,p]));
      for(const post of activeLegacy.values()){
        if(post.source_id&&forgotten.get(post.author_id,post.source_id))fail('SYNC_CIRCLE_RESTORE_PRIVACY_CONFLICT');
      }
      for(const dep of remoteSnapshot.circle_post_sources){
        if(forgotten.get(activeLegacy.get(dep.post_id).author_id,dep.source_id))fail('SYNC_CIRCLE_RESTORE_PRIVACY_CONFLICT');
      }
      for(const sig of remoteSnapshot.circle_public_signatures){
        const refs=[sig.origin,...parse(sig.source_deps_json)];
        if(refs.some(ref=>forgotten.get(sig.owner_id,ref)))fail('SYNC_CIRCLE_RESTORE_PRIVACY_CONFLICT');
      }
      store.restoreData(remoteSnapshot,{inTransaction:true});
      for(const k of portableTables){
        const insert=store.db.prepare('INSERT INTO '+k+' ('+cols[k].join(',')+') VALUES('+cols[k].map(()=>'?').join(',')+')');
        for(const row of remoteSnapshot[k])insert.run(...cols[k].map(c=>row[c]));
      }
      const actual=hash(captureCircle(store));
      if(actual!==remoteHash)fail('SYNC_CIRCLE_RESTORE_MISMATCH');
      saveReceipt(store,input.repositoryId,actual,remoteHash);
    });
    return {status:'restored',commit:null};
  }
  if(direction==='unchanged'){
    saveReceipt(store,input.repositoryId,localHash,remoteHash);
    return {status:'unchanged',commit:null};
  }
  const commit=await github.publishCircle(remote,snapshot);
  // Record only the exact snapshot sent, not the live contents after waiting
  // for the network. Any concurrent local edit remains dirty for the next run.
  saveReceipt(store,input.repositoryId,localHash,localHash);
  return {status:'uploaded',commit};
}
