function createCompanionInputAdapters({ctx,target,bridge}) {
  const text = key => {
    const language=/^zh\b/i.test(ctx.locale?.getSnapshot?.().active || '')?'zh':'en';
    return DROY_COMPANION_COPY[language][key] || DROY_COMPANION_COPY.en[key] || key;
  };
  const base64 = bytes => {
    let binary='';
    for(let start=0;start<bytes.length;start+=32768) binary+=String.fromCharCode(...bytes.subarray(start,start+32768));
    return target.btoa(binary);
  };
  async function upload(companionId,file,{userAvatar=false}={}) {
    const bytes=new Uint8Array(await file.arrayBuffer());
    const route=userAvatar?'/droy/companions/user-profile/uploads':'/droy/companions/'+encodeURIComponent(companionId)+'/uploads';
    const response=await target.fetch(route,{
      method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name:file.name || 'voice.wav',mediaType:file.type || 'application/octet-stream',base64:base64(bytes)}),
    });
    const result=await response.json();
    if(!response.ok) throw new Error(result.message || text('requestFailed'));
    return result;
  }
  async function chooseFile(kind,companionId) {
    const input=target.document.createElement('input');
    input.type='file';input.accept='*/*';
    input.multiple=true;input.style.display='none';
    target.document.body.appendChild(input);
    try {
      const files=await new Promise(resolve=>{
        input.addEventListener('change',()=>resolve([...input.files]),{once:true});
        input.addEventListener('cancel',()=>resolve([]),{once:true});
        input.click();
      });
      const uploads=[];
      for(const file of files)uploads.push(await upload(companionId,file));
      return uploads;
    } finally {input.remove();}
  }
  async function choosePhoto(kind,companionId,remaining=10) {
    const userAvatar=kind==='user-avatar';
    const single=userAvatar||kind==='avatar'||kind==='background';
    const consumer=userAvatar?'profile':'companion';
    const targetSessionId=userAvatar?'user':'im:'+companionId;
    const before=await bridge.request('mediaInput',{operation:'list'});
    const previous=new Set((before.imports??[]).map(row=>row.id));
    return new Promise((resolve,reject)=>{
      let reading=false,finished=false,operationId;
      const finish=(error,value)=>{
        if(finished)return;finished=true;
        target.removeEventListener('droy-media-input-change',changed);
        if(error)reject(error);else resolve(value);
      };
      const changed=async()=>{
        if(reading||finished)return;reading=true;
        let imported,completing=false;
        const uploads=[];
        try{
          const value=await bridge.request('mediaInput',{operation:'list'});
          const row=(value.imports??[]).find(item=>!previous.has(item.id)&&item.consumer===consumer&&item.targetSessionId===targetSessionId
            // Native import failures are published with a separate error-record ID.
            &&(!operationId||item.id===operationId||item.error));
          if(!row){if(operationId&&!value.pending)finish(null,[]);return;}
          imported=row;
          if(row.error)throw new Error(row.error);
          for(const item of row.items??[]){
            const response=await target.fetch('/droy/media-input/'+encodeURIComponent(row.id)+'/'+encodeURIComponent(item.id),{credentials:'same-origin'});
            if(!response.ok)throw new Error(text('selectUnavailable'));
            const blob=await response.blob();
            uploads.push(await upload(companionId,new target.File([blob],item.name,{type:item.mediaType}),{userAvatar}));
          }
          completing=true;
          await bridge.request('mediaInput',{operation:'complete',id:row.id,consumer});
          finish(null,uploads);
        }catch(error){
          if(imported&&!completing) {
            try {await bridge.request('mediaInput',{operation:'complete',id:imported.id,consumer});}
            catch(cleanupError){error=new Error(error.message+' · '+cleanupError.message,{cause:error});}
          }
          if(uploads.length)error.retainedUploads=uploads;
          finish(error);
        }finally{reading=false;}
      };
      target.addEventListener('droy-media-input-change',changed);
      bridge.request('mediaInput',{operation:'pick',source:kind==='camera'?'camera':'album',remaining:single?1:remaining,targetSessionId,consumer})
        .then(result=>{operationId=result.operationId;return changed();}).catch(error=>finish(error));
    });
  }
  async function discard({companionId,voice}) {
    const response=await target.fetch('/droy/companions/'+encodeURIComponent(companionId)+'/uploads/'+encodeURIComponent(voice.attachmentId),
      {method:'DELETE',credentials:'same-origin'});
    if(!response.ok)throw new Error(text('requestFailed'));
  }
  return {
    media:{pick:(kind,{companionId,remaining=10}={})=>['camera','album','avatar','user-avatar','background'].includes(kind)
      ?choosePhoto(kind,companionId,remaining):chooseFile(kind,companionId)},
    // Old draft audio may still be played, sent as-is or discarded explicitly.
    recording:{discard},
  };
}
