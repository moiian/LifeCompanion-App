import {createHash} from 'node:crypto';
import {canonical} from '@droyagent/memory/schema';

export const LIMIT=4*1024*1024;
export const fail=code=>{throw Object.assign(new Error(code),{code});};
export const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
export const validId=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(id);
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const fileFor=id=>{if(!validId(id))fail('SYNC_INVALID_ID');return 'Memory/Companions/'+id+'/snapshot.json';};
const manifestPath='Memory/manifest.json';
const circlePath='Circle/snapshot.json';
const empty=()=>({version:1,companions:[]});

export function validateManifest(value) {
  if(!value||value.version!==1||Object.keys(value).length!==2||!Array.isArray(value.companions)||value.companions.length>1000)fail('SYNC_MANIFEST_INVALID');
  const ids=new Set();
  for(const row of value.companions){
    if(!row||Object.keys(row).length!==3||!validId(row.id)||ids.has(row.id)||typeof row.name!=='string'||row.name.length>320||!digest(row.hash))fail('SYNC_MANIFEST_INVALID');
    ids.add(row.id);
  }
  return value;
}
// A credential is never put in a URL, persisted, logged, or handed to a model.
export function githubClient({repository,repositoryId,token,signal,request=fetch}){
  if(typeof repository!=='string'||!/^[-A-Za-z0-9_.]{1,100}\/[-A-Za-z0-9_.]{1,100}$/.test(repository)||
    repository.split('/').some(x=>x==='.'||x==='..')||
    (repositoryId!==undefined&&(!Number.isSafeInteger(repositoryId)||repositoryId<1))||
    typeof token!=='string'||!/^github_pat_[A-Za-z0-9_]{20,255}$/.test(token))fail('SYNC_CONFIG_INVALID');
  const base='https://api.github.com/repos/'+repository;
  async function call(path,method='GET',body){
    const timeout=AbortSignal.timeout(25000);
    let response;
    try{response=await request(base+path,{method,redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'Droy-Memory-Sync',
        ...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});}
    catch{fail('SYNC_NETWORK_ERROR');}
    if(!response.ok)fail(response.status===401||response.status===403?'SYNC_AUTH_OR_PERMISSION':response.status===409||response.status===422?'SYNC_REMOTE_CONFLICT':'SYNC_GITHUB_HTTP_'+response.status);
    // Bound even a misconfigured or malicious remote response.
    const reader=response.body?.getReader();if(!reader)fail('SYNC_GITHUB_RESPONSE');
    const chunks=[];let bytes=0;
    try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>8*1024*1024){await reader.cancel();fail('SYNC_LIMIT');}chunks.push(Buffer.from(value));}}
    finally{reader.releaseLock();}
    try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail('SYNC_GITHUB_RESPONSE');}
  }
  async function blob(objectSha){
    if(!sha(objectSha))fail('SYNC_REMOTE_INVALID');
    const value=await call('/git/blobs/'+objectSha);
    if(value.sha!==objectSha||value.encoding!=='base64'||!Number.isSafeInteger(value.size)||value.size<0||value.size>LIMIT||typeof value.content!=='string')fail('SYNC_REMOTE_INVALID');
    const bytes=Buffer.from(value.content,'base64');
    if(bytes.length!==value.size)fail('SYNC_REMOTE_INVALID');
    const actual=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    if(actual!==objectSha)fail('SYNC_REMOTE_INVALID');
    try{return JSON.parse(bytes.toString('utf8'));}catch{fail('SYNC_REMOTE_INVALID');}
  }
  async function inspect({circleOnly=false}={}){
    const meta=await call('');
    if(meta.private!==true||meta.visibility!=='private'||String(meta.full_name).toLowerCase()!==repository.toLowerCase()||meta.default_branch!=='main')fail('SYNC_PRIVATE_MAIN_REQUIRED');
    if(!Number.isSafeInteger(meta.id)||meta.id<1)fail('SYNC_REMOTE_INVALID');
    if(repositoryId!==undefined&&meta.id!==repositoryId)fail('SYNC_REPOSITORY_CHANGED');
    const ref=await call('/git/ref/heads/main'),head=ref.object?.sha;
    if(!sha(head))fail('SYNC_REMOTE_INVALID');
    const commit=await call('/git/commits/'+head),tree=commit.tree?.sha;
    if(!sha(tree))fail('SYNC_REMOTE_INVALID');
    const listing=await call('/git/trees/'+tree+'?recursive=1');
    if(listing.truncated!==false||!Array.isArray(listing.tree))fail('SYNC_TREE_LIMIT');
    const entries=new Map(listing.tree.map(row=>[row.path,row]));
    if(circleOnly)return {head,tree,entries,repositoryId:meta.id};
    for(const path of ['Memory','Memory/Companions'])if(entries.has(path)&&entries.get(path).type!=='tree')fail('SYNC_REMOTE_INVALID');
    const at=entries.get(manifestPath);
    if(at&&(at.type!=='blob'||at.mode!=='100644'))fail('SYNC_REMOTE_INVALID');
    const manifest=at?validateManifest(await blob(at.sha)):empty();
    const indexed=new Set(manifest.companions.map(row=>fileFor(row.id)));
    for(const path of indexed){const row=entries.get(path);if(row?.type!=='blob'||row.mode!=='100644'||!sha(row.sha))fail('SYNC_MANIFEST_INVALID');}
    for(const path of entries.keys())if(/^Memory\/Companions\/[^/]+\/snapshot\.json$/.test(path)&&!indexed.has(path))fail('SYNC_UNINDEXED_SNAPSHOT');
    return {head,tree,entries,manifest,repositoryId:meta.id};
  }
  async function read(remote,row){
    const value=await blob(remote.entries.get(fileFor(row.id))?.sha);
    if(hash(value)!==row.hash)fail('SYNC_HASH_MISMATCH');
    return value;
  }
  async function publish(remote,snapshots){
    if(!snapshots.length)return remote.head;
    const rows=new Map(remote.manifest.companions.map(row=>[row.id,row]));
    const tree=[];
    async function add(path,value){
      const content=canonical(value)+'\n';
      if(Buffer.byteLength(content)>LIMIT)fail('SYNC_LIMIT');
      const result=await call('/git/blobs','POST',{content,encoding:'utf-8'});
      if(!sha(result.sha))fail('SYNC_REMOTE_INVALID');
      tree.push({path,mode:'100644',type:'blob',sha:result.sha});
    }
    for(const s of snapshots){
      const directory=fileFor(s.id).split('/').slice(0,-1).join('/');
      if(remote.entries.has(directory)&&remote.entries.get(directory).type!=='tree')fail('SYNC_REMOTE_INVALID');
      if(rows.has(s.id)&&!remote.entries.has(fileFor(s.id)))fail('SYNC_REMOTE_INVALID');
      rows.set(s.id,{id:s.id,name:s.name,hash:hash(s.value)});
      await add(fileFor(s.id),s.value);
    }
    await add(manifestPath,{version:1,companions:[...rows.values()].sort((a,b)=>a.id.localeCompare(b.id))});
    return publishTree(remote,tree,'Update selected companion memory snapshots');
  }
  async function publishTree(remote,tree,message){
    const t=await call('/git/trees','POST',{base_tree:remote.tree,tree});
    if(!sha(t.sha))fail('SYNC_REMOTE_INVALID');
    const c=await call('/git/commits','POST',{message,tree:t.sha,parents:[remote.head]});
    if(!sha(c.sha))fail('SYNC_REMOTE_INVALID');
    // Check the ref immediately before a non-forced update. A competing sibling
    // commit is rejected by GitHub even if it arrives after this check.
    const before=await call('/git/ref/heads/main');
    if(before.object?.sha!==remote.head)fail('SYNC_REMOTE_CONFLICT');
    const updated=await call('/git/refs/heads/main','PATCH',{sha:c.sha,force:false});
    if(updated.object?.sha!==c.sha)fail('SYNC_COMMIT_UNCONFIRMED');
    const after=await call('/git/ref/heads/main');
    if(after.object?.sha!==c.sha)fail('SYNC_COMMIT_UNCONFIRMED');
    return c.sha;
  }
  function circleEntry(remote){
    const directory=remote.entries.get('Circle'),entry=remote.entries.get(circlePath);
    if((directory&&(directory.type!=='tree'||directory.mode!=='040000'))||
      (entry&&(!directory||entry.type!=='blob'||entry.mode!=='100644'||!sha(entry.sha))))fail('SYNC_REMOTE_INVALID');
    return entry;
  }
  async function readCircle(remote){
    const entry=circleEntry(remote);
    return entry?blob(entry.sha):null;
  }
  async function publishCircle(remote,value){
    circleEntry(remote);
    const content=canonical(value)+'\n';
    if(Buffer.byteLength(content)>LIMIT)fail('SYNC_LIMIT');
    const result=await call('/git/blobs','POST',{content,encoding:'utf-8'});
    if(!sha(result.sha))fail('SYNC_REMOTE_INVALID');
    return publishTree(remote,[{path:circlePath,mode:'100644',type:'blob',sha:result.sha}],'Update companion circle text snapshot');
  }
  return {inspect,read,publish,readCircle,publishCircle};
}

export function syncDirection({localHash,remoteHash,receipt}){
  if(!localHash&&!remoteHash)return 'missing';
  if(!localHash)return 'restore';
  if(localHash===remoteHash)return 'unchanged';
  if(!remoteHash)return receipt?'conflict':'upload';
  if(receipt?.remoteHash===remoteHash)return receipt.localHash===localHash?'unchanged':'upload';
  return 'conflict';
}
