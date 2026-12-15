import {existsSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {profileName} from '../companions/profiles.mjs';
import {githubClient,hash,validId,fail,syncDirection} from './github.mjs';
import {captureCompanion,restoreCompanion,validateSnapshot} from './snapshot.mjs';

const errorCode=e=>typeof e?.code==='string'&&/^(?:SYNC|COMPANION|MEMORY)_[A-Z0-9_]{1,100}$/.test(e.code)?e.code:'SYNC_OPERATION_FAILED';
const receiptPath=runtime=>join(runtime.directory,'memory-sync-receipts.json');
const receiptKey=(repository,id)=>repository.toLowerCase()+'|'+id;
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
async function list(runtime,remote){
  const local=new Map((await runtime.store.profiles()).map(p=>[p.id,p]));
  const cloud=new Map(remote.manifest.companions.map(p=>[p.id,p]));
  return [...new Set([...local.keys(),...cloud.keys()])].filter(validId).map(id=>({
    id,name:local.has(id)?profileName(local.get(id),runtime.locale()):cloud.get(id).name,
    local:local.has(id),remote:cloud.has(id)
  }));
}
function validateInput(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).some(k=>!['operation','repository','token','ids','confirmed'].includes(k))||
    !['inspect','sync'].includes(input.operation))fail('SYNC_INVALID_INPUT');
  if(input.operation==='sync'&&(input.confirmed!==true||!Array.isArray(input.ids)||!input.ids.length||
    input.ids.length>100||input.ids.some(id=>!validId(id))||new Set(input.ids).size!==input.ids.length))fail('SYNC_INVALID_SELECTION');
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
      const remote=await github.inspect(),items=await list(runtime,remote);
      if(input.operation==='inspect')return {items};
      const local=new Map(items.filter(x=>x.local).map(x=>[x.id,x]));
      const cloud=new Map(remote.manifest.companions.map(x=>[x.id,x]));
      const known=receipts(runtime),results=[],uploads=[],restores=[];
      for(const id of input.ids){
        signal?.throwIfAborted();
        try{
          const row=cloud.get(id),value=local.has(id)?await capture(runtime,id):null;
          if(local.has(id)&&!value)fail('SYNC_LOCAL_CHANGED');
          const localHash=value?hash(value):null,remoteHash=row?.hash??null,key=receiptKey(input.repository,id);
          const direction=syncDirection({localHash,remoteHash,receipt:known[key]});
          if(row&&['upload','unchanged','restore'].includes(direction)) {
            const snapshot=await github.read(remote,row);
            validateSnapshot(snapshot,id);
            if(direction==='restore')restores.push({id,snapshot,remoteHash,key});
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
          const result=await restore(runtime,item.snapshot);
          let localHash;
          try{const actual=await capture(runtime,item.id);if(actual)localHash=hash(actual);}
          catch{/* Restore is already durable; do not pretend its receipt was verified. */}
          if(localHash)known[item.key]={localHash,remoteHash:item.remoteHash};
          results.push({id:item.id,status:result.restartRequired?'restored-restart':'restored',
            ...(result.renamed?{renamed:true}:{}),...(!localHash?{code:'SYNC_RECEIPT_UNCONFIRMED'}:{})});
        }catch(error){results.push({id:item.id,status:'failed',code:errorCode(error)});}
      }
      let receiptSaved=true;
      try{saveReceipts(runtime,known);}catch{receiptSaved=false;}
      return {results,commit,receiptSaved};
    }finally{busy=false;}
  };
}
