import {TextDecoder} from 'node:util';
import {achievementPeriods} from './life/achievement.mjs';
import {createLifeAchievements} from './life/achievement-api.mjs';
import {LifeService} from './life/service.mjs';
import {MAX_DOCUMENT_BYTES,lifeError} from './life/contract.mjs';
const base='/droy/native/life';
const maxBody=MAX_DOCUMENT_BYTES+8192;
const fail=code=>{throw lifeError(code);};
function json(res,status,value){
  if(res.destroyed||res.writableEnded)return;
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
}
async function body(req,limit=maxBody){
  if(!/^application\/json(?:\s*;|\s*$)/i.test(req.headers['content-type']??'')||Number(req.headers['content-length'])>limit)fail('LIFE_INVALID_DOCUMENT');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)fail('LIFE_INVALID_DOCUMENT');chunks.push(chunk);}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{fail('LIFE_INVALID_DOCUMENT');}
}
const codes=new Set(['LIFE_INVALID_DOCUMENT','LIFE_STALE_PLAN','LIFE_PLAN_CONFLICT','LIFE_ZONE_CONFLICT','LIFE_SAMPLE_ID_CONFLICT','LIFE_EVENT_CONFLICT',
  'LIFE_STALE_DAY','LIFE_TASK_NOT_FOUND','LIFE_HISTORY_FULL','LIFE_FEEDBACK_TOO_LARGE','LIFE_SCHEMA_UNSUPPORTED','LIFE_COMPANION_NOT_FOUND','LIFE_HOOK_NOT_READY','LIFE_SOURCE_REQUIRED','LIFE_NOT_READY','LIFE_REWARD_CONFLICT','LIFE_REWARD_LIMIT','LIFE_REWARD_NOT_FOUND','LIFE_REWARD_BALANCE','LIFE_REQUIREMENTS_CONFLICT','LIFE_LEDGER_CONFLICT','LIFE_TASK_FULL','LIFE_PLAN_SCHEMA_DOWNGRADE','LIFE_TASK_ARCHIVE_REQUIRED','LIFE_TASK_ID_REUSED','LIFE_HISTORY_CONFLICT','LIFE_ALREADY_REFUNDED','LIFE_SYNC_PENDING','LIFE_SYNC_CONFLICT','LIFE_PLAN_REQUIRED','LIFE_INVALID_ACHIEVEMENT','LIFE_ACHIEVEMENT_NOT_FOUND',
  'LIFE_ACHIEVEMENT_NOT_READY','LIFE_ACHIEVEMENT_NOT_RETRYABLE','LIFE_WISH_EXISTS','LIFE_WISH_NOT_FOUND','LIFE_WISH_LIMIT']);
/** Called only after the shared native API's requireMobileSession succeeds. */
export function createNativeLife(ctx){
  let service,achievements,lastGiftPeriod;
  // Only a newly committed real completion can wake the gift worker. One signal
  // per local week/month pair suffices; plan/wish edits and retries arm separately.
  const afterCompletion=receipt=>{
    const e=receipt.event;
    if(!receipt.changed || e?.type!=='complete' || e.sample!==false)return;
    const {week,month}=achievementPeriods(e.day), key=week.key+'/'+month.key;
    if(key!==lastGiftPeriod){achievements.arm();lastGiftPeriod=key;}
  };
  const get=()=>{
    const rt=ctx.get?.('droyCompanions')??ctx.droyCompanions;
    if(!rt||rt.closed||typeof rt.directory!=='string'||!rt.maintenance)fail('LIFE_NOT_READY');
    if(!service){service=new LifeService(rt);achievements=createLifeAchievements(service);}
    return service;
  };
  return {
    start(){
      // A failure in the optional life feature must not stop normal chat startup.
      try{get().arm();achievements.arm();}catch{ctx.logger?.warn('LIFE_START_NOT_READY');}
    },
    dispose(){achievements?.close();service?.close();service=achievements=lastGiftPeriod=undefined;},
    async handle(req,res,signal){
      try{
        const url=new URL(req.url,'http://127.0.0.1'),path=url.pathname;
        if(url.search||!path.startsWith(base))fail('LIFE_INVALID_DOCUMENT');
        const route=path.slice(base.length),s=get();
        let result;
        if(route===''&&req.method==='GET')result=await s.view();
        else if(req.method==='GET'&&route==='/achievements')result=await achievements.overview();
        else if(req.method==='GET'&&route==='/wish-pool')result=achievements.wishes();
        else if(req.method==='POST'){
          const input=await body(req,route==='/sync-preview'?4*MAX_DOCUMENT_BYTES+16384:route==='/ledger-preview'?3*MAX_DOCUMENT_BYTES+8192:maxBody);signal?.throwIfAborted();
          switch(route){
            case '/wish-pool/edit':result=achievements.edit(input);break;
            case '/achievements/history':result=await achievements.list(input);break;
            case '/achievements/season':result=await achievements.detail(input);break;
            case '/achievements/review':result=await achievements.review(input);break;
            case '/achievements/retry':result=await achievements.retry(input);break;
            case '/achievements/claim':result=await achievements.claim(input);break;
            case '/preview':result=s.preview(input);break;
            case '/import':s.import(input);result=await s.view();break;
            case '/action':afterCompletion(s.action(input));result=await s.view();break;
            case '/preview-checked':result=s.previewChecked(input);break;
            case '/import-checked':s.importChecked(input);result=await s.view();break;
            case '/edit-plan':{const receipt=s.editPlan(input);result={receipt,view:await s.view()};break;}
            case '/edit-task':{const receipt=s.editTask(input);result={receipt,view:await s.view()};break;}
            case '/check-in':{const receipt=s.checkIn(input);afterCompletion(receipt);result={receipt,view:await s.view()};break;}
            case '/preferences':s.preferences(input);result=await s.view();break;
            case '/history':result=s.history(input);break;
            case '/statistics':result=s.statistics(input);break;
            case '/sync-status':result=s.syncStatus(input);break;
            case '/sync-preview':result=s.syncPreview(input);break;
            case '/sync-prepare':result=s.syncPrepare(input);break;
            case '/sync-begin':result=s.syncBegin(input);break;
            case '/sync-finish':result=s.syncFinish(input);break;
            case '/sync-abandon':result=s.syncAbandon(input);break;
            case '/settings':await s.settings(input);result=await s.view();break;
            case '/requirements':s.requirements(input);result=await s.view();break;
            case '/ledger-preview':result=s.ledgerPreview(input);break;
            case '/ledger-restore':s.ledgerRestore(input);result=await s.view();break;
            case '/reward':s.reward(input);result=await s.view();break;
            case '/reward-action':{const receipt=s.reward(input);result={receipt,view:await s.view()};break;}
            case '/feedback':
              if(!input||Object.keys(input).length!==1||!Object.hasOwn(input,'revision'))fail('LIFE_INVALID_DOCUMENT');
              result=s.feedback(input.revision);break;
            default:fail('LIFE_INVALID_DOCUMENT');
          }
          if(['/import','/import-checked','/edit-plan','/edit-task','/settings','/ledger-restore'].includes(route)
              || route==='/sync-finish'&&result.status==='success')achievements.arm();
        }else fail('LIFE_INVALID_DOCUMENT');
        json(res,200,{ok:true,result});
      }catch(e){
        const code=codes.has(e?.code)?e.code:'LIFE_OPERATION_FAILED';
        const status=code==='LIFE_NOT_READY'||code==='LIFE_HOOK_NOT_READY'?503:code==='LIFE_OPERATION_FAILED'?500:
          ['LIFE_ACHIEVEMENT_NOT_FOUND','LIFE_WISH_NOT_FOUND'].includes(code)?404:
          /CONFLICT|STALE/.test(code)||['LIFE_ACHIEVEMENT_NOT_READY','LIFE_ACHIEVEMENT_NOT_RETRYABLE','LIFE_WISH_EXISTS','LIFE_PLAN_REQUIRED'].includes(code)?409:400;
        json(res,status,{ok:false,error:{code,message:code}});
      }
    }
  };
}
