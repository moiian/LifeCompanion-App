import {validateCircleSyncInput,runCircleSync} from '../circle/sync.mjs';
import {existsSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {validRetainedPurgeId} from './retained-purge-response.mjs';
import {profileName} from '../companions/profiles.mjs';
import {githubClient,hash,validId,fail,syncDirection} from './github.mjs';
import {captureCompanion,restoreCompanion,validateSnapshot,recoverCloudRestores,checkRetainedSnapshot} from './snapshot.mjs';

const errorCode=e=>typeof e?.code==='string'&&/^(?:SYNC|COMPANION|MEMORY)_[A-Z0-9_]{1,100}$/.test(e.code)?e.code:'SYNC_OPERATION_FAILED';
const receiptPath=runtime=>join(runtime.directory,'memory-sync-receipts.json');
const receiptKey=(repository,id)=>repository.toLowerCase()+'|'+id;
const repositoryKey=(repository,repoId)=>hash([repository.toLowerCase(),repoId]);
const trace=(runtime,stage,finish,error)=>runtime.contextTrace?.emit('memory-sync',null,{stage,finish,...(error?{error:errorCode(error)}:{})});
function receipts(runtime){
  const path=receiptPath(runtime);
  if(!existsSync(path))return Object.create(null);
  const value=JSON.parse(readFileSync(path,'utf8'));
  if(value?.version!==1||!value.entries||Array.isArray(value.entries)||typeof value.entries!=='object')fail('SYNC_RECEIPT_INVALID');
  return Object.assign(Object.create(null),value.entries);
}
function saveReceipts(runtime,value){
  const path=receiptPath(runtime),temp=path+'.'+randomUUID()+'.tmp';
  try{writeFileSync(temp,JSON.stringify({version:1,entries:value})+'\n',{flag:'wx',mode:0o600});renameSync(temp,path);}
  finally{rmSync(temp,{force:true});}
}
export function restoreChoiceToken(repository,repoId,remoteHash,binding) {
  return hash([repositoryKey(repository,repoId),remoteHash,binding?.memorySpaceId??null,binding?.revision??null,binding?.state??'empty']);
}
function archiveName(binding,locale,fallback) {
  const name=binding?.displayName;
  const localized=typeof name==='string'?name:profileName({displayName:name,id:name?.en},locale);
  return typeof localized==='string'&&localized.trim()&&localized!==binding?.companionId?localized:fallback;
}
const archiveChoice=s=>hash([s.companionId,s.memorySpaceId,s.epoch,s.revision,s.state]);
async function localArchives(runtime,input) {
  const remove=input.operation==='purge-retained';
  const keys=remove?['operation','id','choice','confirmed','operationId']:['operation'];
  if(Object.keys(input).some(k=>!keys.includes(k))||
     (remove&&(!validId(input.id)||input.confirmed!==true||typeof input.choice!=='string'||(input.operationId!==undefined&&!validRetainedPurgeId(input.operationId)))))fail('SYNC_INVALID_INPUT');
  const active=new Set((await runtime.store.profiles()).map(p=>p.id)),items=[];
  for(const row of await runtime.memorySpaces.list()){
    const id=row.companionId;
    if(row.state!=='retained'||!validId(id)||active.has(id)||(remove&&id!==input.id))continue;
    const s=await runtime.memorySpaces.current(id);
    if(s?.state!=='retained'||s.companionId!==id||s.memorySpaceId!==row.memorySpaceId||s.restoreOperation||s.cloudRestore)continue;
    const choice=archiveChoice(s);
    if(remove){
      if(choice!==input.choice)fail('SYNC_INVALID_SELECTION');
      return runtime.purgeRetainedArchive(s,input.operationId);
    }
    items.push({id,name:archiveName(s,runtime.locale(),id),choice});
  }
  if(remove)fail('SYNC_INVALID_SELECTION');
  return {items};
}
async function list(runtime,remote,repository,known,{github,preview=false}={}) {
  const local=new Map((await runtime.store.profiles()).map(p=>[p.id,p]));
  const cloud=new Map(remote.manifest.companions.map(p=>[p.id,p]));
  const spaces=await runtime.memorySpaces.list(),items=[];
  for(const id of [...new Set([...local.keys(),...cloud.keys(),...spaces.map(s=>s.companionId)])].filter(validId)){
    const binding=await runtime.memorySpaces.current(id),row=cloud.get(id);
    const purgeFence=spaces.some(s=>s.companionId===id&&['purging','purged'].includes(s.state));
    if(!row&&!local.has(id)&&purgeFence&&binding?.state!=='retained')continue;
    const state=local.has(id)?(binding?.cloudRestore?'recovering':'active'):
      purgeFence?'blocked':binding?.cloudRestore?'partial':binding?.state==='retained'?'retained':binding?.state==='active'?'partial':binding?'blocked':'empty';
    const legacy=binding?.state==='retained'&&!Object.hasOwn(binding,'archiveFence');
    let code=null,counts=null;
    if(state==='blocked')code='SYNC_RESTORE_PURGE_FENCE';
    if(state==='recovering')code='SYNC_RESTORE_RECOVERY_CONFLICT';
    if(binding?.restoreOperation&&state!=='active')code='SYNC_RESTORE_NATIVE_PENDING';
    if(binding?.sourceCaptureBoundary&&binding.sourceCaptureBoundary!=='seq:0'&&state!=='active')code='SYNC_RESTORE_PURGE_FENCE';
    if(binding?.cloudRestore&&row&&(binding.cloudRestore.remoteHash!==row.hash||binding.cloudRestore.repositoryKey!==repositoryKey(repository,remote.repositoryId)))code='SYNC_RESTORE_PENDING_OTHER';
    const saved=known[receiptKey(repository,id)];
    if(saved?.repositoryKey&&saved.repositoryKey!==repositoryKey(repository,remote.repositoryId))code='SYNC_REPOSITORY_CHANGED';
    if(state==='retained'||state==='partial'){
      if(legacy&&row&&(known[receiptKey(repository,id)]?.remoteHash!==row.hash||known[receiptKey(repository,id)]?.localHash!==row.hash))code='SYNC_RESTORE_LEGACY_UNVERIFIED';
      if(binding.state==='retained'&&!legacy&&row&&binding.archiveFence!==row.hash)code='SYNC_RESTORE_ARCHIVE_DIVERGED';
      if(preview&&row&&!code){
        try{const snapshot=validateSnapshot(await github.read(remote,row),id);
          counts={messages:snapshot.messages.length,records:snapshot.memory.records.length};
          if(binding.state==='retained')await checkRetainedSnapshot(runtime.memorySpaces,binding,snapshot,{receipt:known[receiptKey(repository,id)],allowLegacy:legacy});
        }catch(error){code=errorCode(error);}
      }
    }
    const name=local.has(id)?profileName(local.get(id),runtime.locale()):archiveName(binding,runtime.locale(),row?.name??id);
    items.push({id,name,local:local.has(id),remote:!!row,state,legacy,code,counts,
      ...(row&&['empty','retained','partial'].includes(state)&&!code?{restoreChoice:restoreChoiceToken(repository,remote.repositoryId,row.hash,binding)}:{})});
  }
  return items;
}
function validateInput(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).some(k=>!['operation','repository','repositoryId','token','ids','confirmed','restoreChoices'].includes(k))||
    !['inspect','sync'].includes(input.operation))fail('SYNC_INVALID_INPUT');
  if(input.repositoryId!==undefined&&(!Number.isSafeInteger(input.repositoryId)||input.repositoryId<1))fail('SYNC_CONFIG_INVALID');
  if(input.operation==='sync'&&(input.confirmed!==true||!Array.isArray(input.ids)||!input.ids.length||
    input.ids.length>100||input.ids.some(id=>!validId(id))||new Set(input.ids).size!==input.ids.length))fail('SYNC_INVALID_SELECTION');
  if(input.restoreChoices!==undefined&&(input.operation!=='sync'||!input.restoreChoices||typeof input.restoreChoices!=='object'||Array.isArray(input.restoreChoices)||Object.entries(input.restoreChoices).some(([id,choice])=>!input.ids.includes(id)||typeof choice!=='string'||!/^[a-f0-9]{64}$/.test(choice))))fail('SYNC_INVALID_SELECTION');
}
export function createNativeMemorySync(ctx,{clientFactory=githubClient,capture=captureCompanion,restore=restoreCompanion}={}){
  let busy=false;
  return async function run(input,signal){
    const localOnly=['archives','purge-retained'].includes(input?.operation);
    const circleOnly=['circle-inspect','circle-sync'].includes(input?.operation);
    if(circleOnly)validateCircleSyncInput(input);
    else if(!localOnly)validateInput(input);
    if(busy)fail('SYNC_ALREADY_RUNNING');
    const runtime=ctx.get('droyCompanions');
    if(!runtime||runtime.closed||!runtime.memorySpaces||ctx.get('droyLifecycle')?.stopping)fail('SYNC_NOT_READY');
    busy=true;
    try{
      if(localOnly)return await localArchives(runtime,input);
      const github=clientFactory({repository:input.repository,...(input.repositoryId!==undefined?{repositoryId:input.repositoryId}:{}),token:input.token,signal});
      if(circleOnly)return await runCircleSync({store:runtime.circleStore,github,input,signal});
      await recoverCloudRestores(runtime,{resumeRuntime:true});
      const remote=await github.inspect(),known=receipts(runtime);
      if(!Number.isSafeInteger(remote.repositoryId)||remote.repositoryId<1)fail('SYNC_REMOTE_INVALID');
      if(input.repositoryId!==undefined&&remote.repositoryId!==input.repositoryId)fail('SYNC_REPOSITORY_CHANGED');
      const items=await list(runtime,remote,input.repository,known,{github,preview:input.operation==='inspect'});
      if(input.operation==='inspect')return {items,repositoryId:remote.repositoryId};
      const local=new Map(items.filter(x=>x.local).map(x=>[x.id,x]));
      const cloud=new Map(remote.manifest.companions.map(x=>[x.id,x]));
      const byId=new Map(items.map(x=>[x.id,x])),results=[],uploads=[],restores=[];
      for(const id of input.ids){
        signal?.throwIfAborted();
        try{
          const item=byId.get(id),row=cloud.get(id);
          if(item?.code)fail(item.code);
          if(Object.hasOwn(input.restoreChoices??{},id)&&input.restoreChoices[id]!==item?.restoreChoice)fail('SYNC_RESTORE_REFRESH');
          if(item?.restoreChoice&&input.restoreChoices?.[id]!==item.restoreChoice)fail('SYNC_RESTORE_CONFIRM_REQUIRED');
          if(item?.state==='retained'&&!row)fail('SYNC_RESTORE_NATIVE_ARCHIVE_ONLY');
          const binding=await runtime.memorySpaces.current(id);
          if(item?.restoreChoice&&restoreChoiceToken(input.repository,remote.repositoryId,row.hash,binding)!==item.restoreChoice)fail('SYNC_RESTORE_REFRESH');
          const value=local.has(id)?await capture(runtime,id):null;
          if(local.has(id)&&!value)fail('SYNC_LOCAL_CHANGED');
          const localHash=value?hash(value):null,remoteHash=row?.hash??null,key=receiptKey(input.repository,id);
          // Durable registry receipt repairs a failed controller receipt write.
          const durable=binding?.cloudReceipt;
          if(durable?.repositoryKey===repositoryKey(input.repository,remote.repositoryId)&&durable.remoteHash===remoteHash&&(!known[key]||known[key].remoteHash===remoteHash))known[key]={localHash:durable.localHash,remoteHash:durable.remoteHash,repositoryKey:durable.repositoryKey};
          const direction=syncDirection({localHash,remoteHash,receipt:known[key]});
          if(row&&['upload','unchanged','restore'].includes(direction)) {
            const snapshot=await github.read(remote,row);
            validateSnapshot(snapshot,id);
            if(direction==='restore')restores.push({id,snapshot,remoteHash,key,expectedSpace:binding?{memorySpaceId:binding.memorySpaceId,revision:binding.revision}:undefined,allowLegacy:item?.legacy===true});
          }
          if(direction==='upload')uploads.push({id,name:local.get(id).name,value,localHash,key});
          else if(direction==='restore'){}else if(direction==='unchanged'){
            known[key]={localHash,remoteHash,repositoryKey:repositoryKey(input.repository,remote.repositoryId)};
            results.push({id,status:'unchanged'});
          }else results.push({id,status:'conflict',code:direction==='missing'?'SYNC_NOT_FOUND':'SYNC_DIVERGED'});
        }catch(error){results.push({id,status:'failed',code:errorCode(error)});}
      }
      // One commit for all selected uploads, with the old tree as base. Other
      // folders and unselected identities are preserved, and no ref is forced.
      let commit=null;
      if(uploads.length){
        try{
          signal?.throwIfAborted();
          commit=await github.publish(remote,uploads);
          for(const item of uploads){
            known[item.key]={localHash:item.localHash,remoteHash:item.localHash,repositoryKey:repositoryKey(input.repository,remote.repositoryId)};
            results.push({id:item.id,status:'uploaded'});
          }
        }catch(error){for(const item of uploads)results.push({id:item.id,status:'failed',code:errorCode(error)});}
      }
      for(const item of restores){
        try{
          signal?.throwIfAborted();
          trace(runtime,'restore-import');
          const result=await restore(runtime,item.snapshot,{repositoryKey:repositoryKey(input.repository,remote.repositoryId),receipt:known[item.key],expectedSpace:item.expectedSpace,allowLegacy:item.allowLegacy});
          const localHash=result.localHash;
          trace(runtime,'restore-committed','completed');
          if(localHash)known[item.key]={localHash,remoteHash:item.remoteHash,repositoryKey:repositoryKey(input.repository,remote.repositoryId)};
          results.push({id:item.id,status:result.restartRequired?'restored-restart':'restored',
            ...(result.renamed?{renamed:true}:{}),...(!localHash?{code:'SYNC_RECEIPT_UNCONFIRMED'}:{})});
        }catch(error){trace(runtime,'restore-failed','error',error);results.push({id:item.id,status:'failed',code:errorCode(error)});}
      }
      let receiptSaved=true;
      try{saveReceipts(runtime,known);}catch{receiptSaved=false;}
      trace(runtime,'restore-receipt',receiptSaved?'completed':'error');
      return {results,commit,receiptSaved};
    }finally{busy=false;}
  };
}
