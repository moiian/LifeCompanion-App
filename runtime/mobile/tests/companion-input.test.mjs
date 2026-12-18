import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile(new URL('../companions/input-adapters.js',import.meta.url),'utf8');
function photoFixture({cancel=false,foreign=false,nativeError=false,secondUploadFails=false,completeFails=false}={}) {
  const calls=[],listeners=new Map();let picked,uploads=0;
  const target={File,btoa:value=>Buffer.from(value,'binary').toString('base64'),
    addEventListener:(name,listener)=>listeners.set(name,listener),removeEventListener:name=>listeners.delete(name),
    document:{createElement(){throw new Error('Photos must use the native picker');}},
    async fetch(url,options={}) {
      calls.push({url,method:options.method||'GET',body:options.body&&JSON.parse(options.body)});
      if(url.startsWith('/droy/media-input/'))return new Response(new Uint8Array([1,2,3]),{headers:{'Content-Type':'image/png'}});
      if(secondUploadFails&&++uploads===2)return Response.json({message:'Fictional second upload failure'},{status:503});
      return Response.json({id:'uploaded-image',url:url.replace('/uploads','/attachments/uploaded-image')},{status:201});
    }};
  const bridge={async request(action,args){
    calls.push({action,...args});
    if(args.operation==='pick'){picked=args;return {operationId:'operation-one'};}
    if(args.operation==='complete'){if(completeFails)throw new Error('Fictional completion failure');return {completed:true};}
    return {pending:null,imports:picked&&!cancel?[{id:nativeError?'separate-error-record':'operation-one',consumer:foreign?'work':picked.consumer,
      targetSessionId:foreign?'work-session':picked.targetSessionId,...(nativeError?{error:'Fictional image decoding failure'}:{}),
      items:[{id:'image-one',name:'fixture.png',mediaType:'image/png'},...(secondUploadFails?[{id:'image-two',name:'second.png',mediaType:'image/png'}]:[])]}]:[]};
  }};
  const create=vm.runInNewContext(source+'\ncreateCompanionInputAdapters',{DROY_COMPANION_COPY:{en:{}}});
  return {adapter:create({ctx:{},target,bridge}),calls,listeners};
}

test('album, avatar and background use the system photo picker with their actual selection limit',async()=>{
  for(const kind of ['album','camera','avatar','background']) {
    const f=photoFixture();const selected=await f.adapter.media.pick(kind,{companionId:'kaka',remaining:4});
    assert.equal(selected.length,1);
    const picked=f.calls.find(call=>call.operation==='pick');
    assert.equal(picked.source,kind==='camera'?'camera':'album');
    assert.equal(picked.remaining,['avatar','background'].includes(kind)?1:4);
    assert.equal(picked.consumer,'companion');assert.equal(picked.targetSessionId,'im:kaka');
    assert.ok(f.calls.some(call=>call.url==='/droy/companions/kaka/uploads'));
    assert.ok(f.calls.some(call=>call.operation==='complete'&&call.consumer==='companion'));
    assert.equal(f.listeners.size,0);
  }
});

test('the shared user avatar has its own native consumer and upload scope',async()=>{
  const f=photoFixture();await f.adapter.media.pick('user-avatar');
  const picked=f.calls.find(call=>call.operation==='pick');
  assert.equal(picked.consumer,'profile');assert.equal(picked.targetSessionId,'user');assert.equal(picked.remaining,1);
  assert.ok(f.calls.some(call=>call.url==='/droy/companions/user-profile/uploads'));
  assert.ok(f.calls.some(call=>call.operation==='complete'&&call.consumer==='profile'));
  assert.equal(f.calls.some(call=>call.url?.includes('/kaka/')||call.url?.includes('/maimai/')),false);
});

test('cancelled selections and imports owned by another surface never upload a photo',async()=>{
  for(const options of [{cancel:true},{foreign:true}]) {
    const f=photoFixture(options);const selected=await f.adapter.media.pick('album',{companionId:'maimai'});
    assert.equal(selected.length,0);assert.equal(f.calls.some(call=>call.url),false);assert.equal(f.listeners.size,0);
  }
});

test('native image import errors with a separate record ID are visible failures, never cancellation',async()=>{
  const f=photoFixture({nativeError:true});
  await assert.rejects(f.adapter.media.pick('album',{companionId:'kaka'}),/Fictional image decoding failure/);
  assert.ok(f.calls.some(call=>call.operation==='complete'&&call.id==='separate-error-record'));
  assert.equal(f.calls.some(call=>call.url),false);assert.equal(f.listeners.size,0);
});

test('partial uploads remain available to the UI when a later upload or native completion fails',async()=>{
  for(const options of [{secondUploadFails:true},{completeFails:true}]) {
    const f=photoFixture(options);let failure;
    try {await f.adapter.media.pick('album',{companionId:'kaka'});}catch(error){failure=error;}
    assert.ok(failure);assert.equal(failure.retainedUploads.length,1);
    assert.equal(failure.retainedUploads[0].id,'uploaded-image');
    assert.ok(f.calls.some(call=>call.operation==='complete'&&call.id==='operation-one'));
    assert.equal(f.listeners.size,0);
  }
});

test('chat input exposes no microphone or retry actions and keeps the original media picker and explicit draft discard', () => {
  const f=photoFixture(); assert.deepEqual(Object.keys(f.adapter.recording),['discard']);
  assert.equal(typeof f.adapter.media.pick,'function'); assert.equal(f.calls.length,0);
});
