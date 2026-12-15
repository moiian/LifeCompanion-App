import {existsSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {profileName} from '../companions/profiles.mjs';
import {githubClient,hash,validId,fail,syncDirection} from './github.mjs';
import {captureCompanion,restoreCompanion,validateSnapshot,recoverCloudRestores} from './snapshot.mjs';

const errorCode=e=>typeof e?.code==='string'&&/^(?:SYNC|COMPANION|MEMORY)_[A-Z0-9_]{1,100}$/.test(e.code)?e.code:'SYNC_OPERATION_FAILED';
const receiptPath=runtime=>join(runtime.directory,'memory-sync-receipts.json');
const receiptKey=(repository,id)=>repository.toLowerCase()+'|'+id;
const repositoryKey=repository=>hash(repository.toLowerCase());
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
export function restoreChoiceToken(repository,remoteHash,binding) {
  return hash([repositoryKey(repository),remoteHash,binding.memorySpaceId,binding.revision,binding.state]);
}
async function list(runtime,remote,repository,known,{github,preview=false}={}) {
  const local=new Map((await runtime.store.profiles()).map(p=>[p.id,p]));
  const cloud=new Map(remote.manifest.companions.map(p=>[p.id,p]));
  const spaces=await runtime.memorySpaces.list(),items=[];
  for(const id of [...new Set([...local.keys(),...cloud.keys(),...spaces.map(s=>s.companionId)])].filter(validId)){
    const binding=await runtime.memorySpaces.current(id),row=cloud.get(id);
    const purgeFence=spaces.some(s=>s.companionId===id&&['purging','purged'].includes(s.state));
    const state=local.has(id)?(binding?.cloudRestore?'recovering':'active'):
      purgeFence?'blocked':binding?.cloudRestore?'partial':binding?.state==='retained'?'retained':binding?.state==='active'?'partial':binding?'blocked':'empty';
    const legacy=binding?.state==='retained'&&!Object.hasOwn(binding,'archiveFence');
    let code=null,counts=null;
    if(state==='blocked')code='SYNC_RESTORE_PURGE_FENCE';
    if(state==='recovering')code='SYNC_RESTORE_RECOVERY_CONFLICT';
    if(binding?.restoreOperation&&state!=='active')code='SYNC_RESTORE_NATIVE_PENDING';
    if(binding?.sourceCaptureBoundary&&binding.sourceCaptureBoundary!=='seq:0'&&state!=='active')code='SYNC_RESTORE_PURGE_FENCE';
    if(binding?.cloudRestore&&row&&(binding.cloudRestore.remoteHash!==row.hash||binding.cloudRestore.repositoryKey!==repositoryKey(repository)))code='SYNC_RESTORE_PENDING_OTHER';
    if(state==='retained'||state==='partial'){
      if(legacy&&row&&known[receiptKey(repository,id)]?.remoteHash!==row.hash)code='SYNC_RESTORE_LEGACY_UNVERIFIED';
      if(binding.state==='retained'&&!legacy&&row&&binding.archiveFence!==row.hash)code='SYNC_RESTORE_ARCHIVE_DIVERGED';
      if(preview&&row&&!code){
        try{const snapshot=validateSnapshot(await github.read(remote,row),id);
          counts={messages:snapshot.messages.length,records:snapshot.memory.records.length};
        }catch(error){code=errorCode(error);}
      }
    }
    const name=local.has(id)?profileName(local.get(id),runtime.locale()):row?.name??(typeof binding?.displayName==='string'?binding.displayName:id);
    items.push({id,name,local:local.has(id),remote:!!row,state,legacy,code,counts,
      ...(row&&binding&&['retained','partial'].includes(state)&&!code?{restoreChoice:restoreChoiceToken(repository,row.hash,binding)}:{})});
  }
  return items;
}
function validateInput(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).some(k=>!['operation','repository','token','ids','confirmed','restoreChoices'].includes(k))||
    !['inspect','sync'].includes(input.operation))fail('SYNC_INVALID_INPUT');
  if(input.operation==='sync'&&(input.confirmed!==true||!Array.isArray(input.ids)||!input.ids.length||
    input.ids.length>100||input.ids.some(id=>!validId(id))||new Set(input.ids).size!==input.ids.length))fail('SYNC_INVALID_SELECTION');
  if(input.restoreChoices!==undefined&&(input.operation!=='sync'||!input.restoreChoices||typeof input.restoreChoices!=='object'||Array.isArray(input.restoreChoices)||Object.entries(input.restoreChoices).some(([id,choice])=>!input.ids.includes(id)||typeof choice!=='string'||!/^[a-f0-9]{64}$/.test(choice))))fail('SYNC_INVALID_SELECTION');
}
export function createNativeMemorySync(ctx,{clientFactory=githubClient,capture=captureCompanion,restore=restoreCompanion}={}){
  let busy=false;
  return async function run(input,signal){
    validateInput(input);
    if(busy)fail('SYNC_ALREADY_RUNNING');
    const runtime=ctx.get('droyCompanions');
    if(!runtime||runtime.closed||!runtime.memorySpaces||ctx.get('droyLifecycle')?.stopping)fail('SYNC_NOT_READY');
    busy=true;
    try{
      const github=clientFactory({repository:input.repository,token:input.token,signal});
      await recoverCloudRestores(runtime);
      const remote=await github.inspect(),known=receipts(runtime);
      const items=await list(runtime,remote,input.repository,known,{github,preview:input.operation==='inspect'});
      if(input.operation==='inspect')return {items};
      const local=new Map(items.filter(x=>x.local).map(x=>[x.id,x]));
      const cloud=new Map(remote.manifest.companions.map(x=>[x.id,x]));
      const byId=new Map(items.map(x=>[x.id,x])),results=[],uploads=[],restores=[];
      for(const id of input.ids){
        signal?.throwIfAborted();
        try{
          const item=byId.get(id),row=cloud.get(id);
          if(item?.code)fail(item.code);
          if(item?.restoreChoice&&input.restoreChoices?.[id]!==item.restoreChoice)fail('SYNC_RESTORE_CONFIRM_REQUIRED');
          if(item?.state==='retained'&&!row)fail('SYNC_RESTORE_NATIVE_ARCHIVE_ONLY');
          const binding=await runtime.memorySpaces.current(id);
          const value=local.has(id)?await capture(runtime,id):null;
          if(local.has(id)&&!value)fail('SYNC_LOCAL_CHANGED');
          const localHash=value?hash(value):null,remoteHash=row?.hash??null,key=receiptKey(input.repository,id);
          // Durable registry receipt repairs a failed controller receipt write.
          const durable=binding?.cloudReceipt;
          if(durable?.repositoryKey===repositoryKey(input.repository)&&durable.remoteHash===remoteHash&&(!known[key]||known[key].remoteHash===remoteHash))known[key]={localHash:durable.localHash,remoteHash:durable.remoteHash};
          const direction=syncDirection({localHash,remoteHash,receipt:known[key]});
          if(row&&['upload','unchanged','restore'].includes(direction)) {
            const snapshot=await github.read(remote,row);
            validateSnapshot(snapshot,id);
            if(direction==='restore')restores.push({id,snapshot,remoteHash,key,expectedSpace:binding?{memorySpaceId:binding.memorySpaceId,revision:binding.revision}:undefined,allowLegacy:item?.legacy===true});
          }
          if(direction==='upload')uploads.push({id,name:local.get(id).name,value,localHash,key});
          else if(direction==='restore'){}else if(direction==='unchanged'){
            known[key]={localHash,remoteHash};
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
            known[item.key]={localHash:item.localHash,remoteHash:item.localHash};
            results.push({id:item.id,status:'uploaded'});
          }
        }catch(error){for(const item of uploads)results.push({id:item.id,status:'failed',code:errorCode(error)});}
      }
      for(const item of restores){
        try{
          signal?.throwIfAborted();
          trace(runtime,'restore-import','completed');
          const result=await restore(runtime,item.snapshot,{repositoryKey:repositoryKey(input.repository),receipt:known[item.key],expectedSpace:item.expectedSpace,allowLegacy:item.allowLegacy});
          const localHash=result.localHash;
          if(localHash)known[item.key]={localHash,remoteHash:item.remoteHash};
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
