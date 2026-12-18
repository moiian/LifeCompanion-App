'use strict';
// Runs from a signed APK asset with the APK's Node, without importing a live
// runtime or any user plugins. Only fixed retired buckets are addressable.
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK} = fs.constants;
const sha = b => createHash('sha256').update(b).digest('hex');
const stamp = s => [Buffer.byteLength(s), sha(s)];
const modelFiles = {
  'sensevoice-int8': {
    'model.int8.onnx': [239233841,'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'],
    'tokens.txt': [315894,'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'],
    'silero_vad.onnx': [643854,'9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'],
    '.verified': stamp('1d1f8f51839d24d5eb6257a11f5eb51d0720479461752ca584fc4cdc76706a5d')
  },
  'voice-wake': {
    'encoder.onnx':[4600657,'2ca84d6bfe73e1ea3c9c49f600f7cad1c9ddd423c53c906b8bfe802444dd78d5'],
    'decoder.onnx':[759829,'63a22dd60f40fff082ac3e09afa507f6787da36df76ded2fbe145fa233e22c21'],
    'joiner.onnx':[86629,'190d4067b4cc20b72a42a1916e69d92052000fb7051a427ebb1bc72a69207dc1'],
    'tokens.txt':[1928,'2d3f32311f9b692b964da3c90e830258d3e78e013cb0c992dbfb15cd5a1a71b0'],
    'en.phone':[3330061,'f7000ec3a90544c0c7c16090d8951779c2b322e14dad5006290f498567d439ea'],
    '.verified':stamp('kws-20251220-zh-en-v2')
  }
};
// The TTS trees are handled by exact package identities too: neither unknown
// downloads nor custom voices are enumerated outside the two named buckets.
const ttsFiles = {
  "melo-zh-fp32": {
    "LICENSE": [
      1053,
      "88a50e5a02bbc2a5c2f084dc19da751aa97b1690f5fda76cd8005c8634d1ca70"
    ],
    "date.fst": [
      59154,
      "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718"
    ],
    "lexicon.txt": [
      6837671,
      "7236884b02435ac5d10cf69b4be40a61b45aa676b5300f0e412f185748fee528"
    ],
    "model.onnx": [
      170429550,
      "bf30582eb1b012250a35b1a4a80e7dfbcf8485e7bb9de0d95efbbeef0e4ad86d"
    ],
    "number.fst": [
      64482,
      "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd"
    ],
    "phone.fst": [
      88630,
      "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7"
    ],
    "tokens.txt": [
      655,
      "d18664a7e12bd7ea1022ddaf951e534e136815016c5a809d6b64156bffb4369d"
    ],
    ".verified": [
      64,
      "e07c8444cb097e61efc766414af6c34214f0e998f5e7c6b25adcd3ec01ecafc7"
    ]
  },
  "qwen3-customvoice-q4": {
    "qwen-talker-0.6b-customvoice-Q4_K_M.gguf": [
      604878080,
      "b3a7e6613d80f8a703c06267fc1e94d48ce91932ab82ab6e31c50f4ca4868e1e"
    ],
    "qwen-tokenizer-12hz-Q4_K_M.gguf": [
      254974752,
      "cf3788b4d50aaa665fb6e57c170396aae03a3555fea52d2b5d0cda902d658039"
    ],
    ".verified": [
      64,
      "41d17cfb4eb6fea8ce5e4127596f27de89208c712783add40d47ebf96b732202"
    ]
  }
};
const changed = () => { throw new Error('retain'); };
const anchor = fd => '/proc/self/fd/' + fd;
function child(fd, name) {
  if (!name || name === '.' || name === '..' || /[\/\\\0]/.test(name)) changed();
  return anchor(fd) + '/' + name;
}
function mount(fd) {
  const m = /^mnt_id:\s*(\d+)$/m.exec(fs.readFileSync('/proc/self/fdinfo/' + fd, 'utf8'));
  if (!m) changed();
  return m[1];
}
function directory(path, ctx, cb) {
  const fd = fs.openSync(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd,{bigint:true}), m = mount(fd);
    if (!st.isDirectory() || (ctx && (m !== ctx.m || st.dev !== ctx.dev || st.uid !== ctx.uid))) changed();
    return cb(fd, ctx || {m,dev:st.dev,uid:st.uid});
  } finally { fs.closeSync(fd); }
}
const same = (a,b) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid;
const stable = (a,b) => same(a,b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.nlink === b.nlink;
function specFromObject(obj) {
  return new Map(Object.entries(obj));
}
// A name already absent is success (process death/retry). Unknown siblings,
// non-directories, size/hash drift, external links or changed identity veto
// this entire bucket before any deletion. Never descend into an unknown name.
function removeVerified(parent, name, spec, ctx, afterUnlink = ()=>{}) {
  const p = child(parent,name);
  const hook = (walk, action) => directory(p,ctx,(dir)=>{
    const first = fs.fstatSync(dir,{bigint:true});
    walk(dir,spec,action);
    if(action) {
      if(!same(first,fs.lstatSync(p,{bigint:true}))) changed();
      fs.rmdirSync(p);
    }
  });
  const verified = new Map(), buf = Buffer.allocUnsafe(128*1024);
  function walk(dir, allowed, erase, rel = '') {
    const names = fs.readdirSync(anchor(dir));
    if(names.some(n => !allowed.has(n))) changed();
    for(const n of names.sort()) {
      const q = child(dir,n), entry = allowed.get(n), key = rel + '/' + n;
      const at = fs.lstatSync(q,{bigint:true});
      if(entry instanceof Map) {
        if(!at.isDirectory()) changed();
        directory(q,ctx,(d)=>{
          if(!same(at,fs.fstatSync(d,{bigint:true}))) changed();
          walk(d,entry,erase,key);
        });
        if(erase) {
          if(!same(at,fs.lstatSync(q,{bigint:true}))) changed();
          fs.rmdirSync(q);
        }
      } else {
        if(!at.isFile() || at.nlink !== 1n || at.size !== BigInt(entry[0]) || at.uid !== ctx.uid || at.dev !== ctx.dev) changed();
        if(erase) {
          if(!verified.has(key) || !stable(verified.get(key),at)) changed();
          fs.unlinkSync(q); afterUnlink();
        } else {
          const fd = fs.openSync(q,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
          try {
            if(!stable(at,fs.fstatSync(fd,{bigint:true})) || mount(fd)!==ctx.m) changed();
            const hash = createHash('sha256');
            let done=0n, count;
            while((count=fs.readSync(fd,buf))!==0) {
              done += BigInt(count); if(done>at.size) changed();
              hash.update(buf.subarray(0,count));
            }
            if(done!==at.size || hash.digest('hex')!==entry[1] || !stable(at,fs.fstatSync(fd,{bigint:true}))) changed();
            verified.set(key,at);
          } finally {fs.closeSync(fd);}
        }
      }
    }
  }
  hook(walk,false); hook(walk,true);
}
function optional(fn) { try { fn(); } catch(e) { if(e.code !== 'ENOENT') return false; } return true; }
const OWNER = '.droy-runtime-staging-v1';
const INSTALLED = '.installed-sha256';
function readMarker(dir,n,ctx,valid) {
  const p=child(dir,n), st=fs.lstatSync(p,{bigint:true});
  if(!st.isFile() || st.nlink!==1n || st.size>64n || st.uid!==ctx.uid || st.dev!==ctx.dev) changed();
  const fd=fs.openSync(p,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  try {
    if(!stable(st,fs.fstatSync(fd,{bigint:true})) || mount(fd)!==ctx.m) changed();
    const buf=Buffer.alloc(65), count=fs.readSync(fd,buf);
    if(BigInt(count)!==st.size || !valid(buf.subarray(0,count).toString('latin1')) ||
      !stable(st,fs.fstatSync(fd,{bigint:true}))) changed();
    return st;
  } finally {fs.closeSync(fd);}
}
function removeSlot(root,n,ctx,staging) {
  const p=child(root,n);
  directory(p,ctx,dir=>{
    const start=fs.fstatSync(dir,{bigint:true});
    const check=n=>readMarker(dir,n,ctx,s=>n===OWNER?s==='droy-runtime-staging-v1':/^[0-9a-f]{64}$/.test(s));
    let marker=INSTALLED, owned;
    if(staging) {
      try { owned=check(OWNER);marker=OWNER; }
      catch(e){if(e.code!=='ENOENT')throw e;}
    }
    try { owned ??= check(marker); }
    catch(e) {
      // No marker means no recursive authority; an empty slot is safe,
      // including death after unlinking marker and before the final rmdir.
      if(e.code!=='ENOENT' || fs.readdirSync(anchor(dir)).length) changed();
    }
    const original=new Map();
    function walk(fd,erase,rel='') {
      for(const name of fs.readdirSync(anchor(fd))) {
        if(!rel && name===marker) continue;
        const q=child(fd,name), key=rel+'/'+name, at=fs.lstatSync(q,{bigint:true});
        if(at.dev!==ctx.dev || at.uid!==ctx.uid || (erase && !(at.isDirectory() ? same : stable)(at,original.get(key)??{}))) changed();
        if(!erase) original.set(key,at);
        if(at.isDirectory()) {
          directory(q,ctx,d=>{
            if(!same(at,fs.fstatSync(d,{bigint:true}))) changed();
            walk(d,erase,key);
          });
          if(erase) {
            if(!same(at,fs.lstatSync(q,{bigint:true}))) changed();
            fs.rmdirSync(q);
          }
        } else {
          if(at.isFile()) {
            if(at.nlink!==1n) changed();
            const f=fs.openSync(q,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
            try {if(!stable(at,fs.fstatSync(f,{bigint:true})) || mount(f)!==ctx.m) changed();}
            finally {fs.closeSync(f);}
          } else if(!at.isSymbolicLink()) changed();
          if(erase) {
            if(!stable(at,fs.lstatSync(q,{bigint:true}))) changed();
            fs.unlinkSync(q);
          }
        }
      }
    }
    walk(dir,false);
    walk(dir,true);
    if(owned) {
      if(!stable(owned,check(marker)) || fs.readdirSync(anchor(dir)).length!==1) changed();
      fs.unlinkSync(child(dir,marker));
    }
    if(!same(start,fs.lstatSync(p,{bigint:true}))) changed();
    fs.rmdirSync(p);
  });
}
function sweep(files, ready, hooks={}, expected) {
  return directory(files,null,(root,ctx)=>{
    if(ready && expected!==undefined) {
      if(!/^[0-9a-f]{64}$/.test(expected)) changed();
      directory(child(root,'runtime'),ctx,d=>readMarker(d,INSTALLED,ctx,s=>s===expected));
      readMarker(root,'.runtime-ready-'+expected,ctx,s=>s==='');
    }
    let ok = true;
    function bucket(fd,n,spec){ if(!optional(()=>removeVerified(fd,n,spec,ctx,hooks.afterUnlink))) ok=false; }
    if(!optional(()=>directory(child(root,'audio-models'),ctx,audio=>{
      for(const [n,spec] of Object.entries(hooks.models || modelFiles)) bucket(audio,n,specFromObject(spec));
      if(!optional(()=>directory(child(audio,'tts'),ctx,tts=>{
        for(const [n,spec] of Object.entries(ttsFiles)) bucket(tts,n,specFromObject(spec));
      }))) ok=false;
    }))) ok=false;
    for(const name of ['runtime-staging','runtime-staging.h5',...(ready?['runtime-previous','runtime-previous.h5']:[])]) {
      if(!optional(()=>removeSlot(root,name,ctx,name.startsWith('runtime-staging')))) ok=false;
    }
    return ok;
  });
}
function idle(proc=fs, uid=BigInt(process.getuid()), self=process.pid, parent=process.ppid) {
  let names;
  try { names=proc.readdirSync('/proc'); }
  catch(e) { return ['EACCES','EPERM'].includes(e.code) ? 75 : 74; }
  for(const name of names) {
    if(!/^\d+$/.test(name) || Number(name)===self || Number(name)===parent) continue;
    let st;
    try {st=proc.statSync('/proc/'+name,{bigint:true});}
    catch(e) {
      // Android hides other UIDs here. A known same-UID process whose exe
      // is hidden is different: it may be a native host and must veto.
      if(['ENOENT','ESRCH','EACCES','EPERM'].includes(e.code)) continue;
      return 74;
    }
    if(st.uid!==uid) continue;
    try {
      if(!/^\/(?:apex\/[^/]+\/bin|system\/bin)\/app_process(?:32|64)?$/.test(proc.readlinkSync('/proc/'+name+'/exe'))) return 73;
    } catch { return 73; }
  }
  return 0;
}
module.exports={sweep,idle,modelFiles,ttsFiles};
if(process.argv[1] === '--retired-maintenance') {
  try {
    const mode=process.argv[3];
    if(!['probe','staging','healthy'].includes(mode)) process.exitCode=74;
    else {
      process.exitCode=idle();
      if(process.exitCode===0 && mode!=='probe' && !sweep(process.argv[2],mode==='healthy',{},process.argv[4]??'')) process.exitCode=74;
    }
  } catch { process.exitCode=74; }
}
