'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const {sweep, runtimeSpec, modelFiles, ttsFiles}=require('../../app/src/main/assets/retired-install.cjs');
const spec=runtimeSpec(fs.readFileSync(path.join(__dirname,'../../app/src/main/assets/retired-runtime-v9.gz')));
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const file=s=>[Buffer.byteLength(s),digest(s)];
const stamp='kws-20251220-zh-en-v2';
function put(root,p,content) { const dest=path.join(root,p);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,content);return dest; }
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'retired-fixture-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const sentinels = ['dsh-home/profiles/mobile/node_modules/custom/index.js','dsh-home/memory/session',
    'dsh-home/archive/keep','workspace/data','media-input/recording','keys/signing','unknown/store'];
  for(const p of sentinels) put(root,p,'private-fixture:'+p);
  const hashes=()=>sentinels.map(p=>digest(fs.readFileSync(path.join(root,p))));
  const initial=hashes();
  t.after(()=>{}); return {root,unchanged(){assert.deepEqual(hashes(),initial);}};
}
test('H3/H4 official check stamps, empty fresh install, fully separate user trees', t=>{
  const {root,unchanged}=fixture(t);
  assert.equal(sweep(root,spec,false),true);
  const a=put(root,'audio-models/sensevoice-int8/.verified','1d1f8f51839d24d5eb6257a11f5eb51d0720479461752ca584fc4cdc76706a5d');
  const b=put(root,'audio-models/voice-wake/.verified',stamp);
  assert.equal(Object.keys(modelFiles['voice-wake']).length,6);
  assert.equal(Object.keys(modelFiles['sensevoice-int8']).length,4);
  assert.deepEqual(Object.keys(ttsFiles).sort(),['melo-zh-fp32','qwen3-customvoice-q4']);
  for(const [dir,marker] of [['runtime-staging','0e446856ae8d2398fc603f669cc78e6c6946c98d90989dc84047c5ce53548515'],
    ['runtime-previous','0185424e46ea04188c48a7c9f979339d14d934ce54c6fd7f2ad75f6c3bba0744']]) put(root,dir+'/.installed-sha256',marker);
  assert.equal(sweep(root,spec,false),true); assert.ok(!fs.existsSync(a) && !fs.existsSync(b));
  assert.ok(!fs.existsSync(path.join(root,'runtime-staging')));
  assert.ok(fs.existsSync(path.join(root,'runtime-previous/.installed-sha256')));
  assert.equal(sweep(root,spec,true),true); assert.ok(!fs.existsSync(path.join(root,'runtime-previous')));
  assert.equal(sweep(root,spec,true),true); unchanged();
});
test('refuse links at bucket, ancestor, or file; never traverse unknown sibling or TTS package',t=>{
  const {root,unchanged}=fixture(t);
  const audio=path.join(root,'audio-models'), bucket=path.join(audio,'voice-wake');
  fs.symlinkSync(path.join(root,'dsh-home'),audio); assert.equal(sweep(root,spec,true),false);
  fs.unlinkSync(audio);fs.mkdirSync(audio);fs.symlinkSync(path.join(root,'workspace'),bucket);
  assert.equal(sweep(root,spec,true),false);fs.unlinkSync(bucket);fs.mkdirSync(bucket);
  fs.symlinkSync(path.join(root,'keys/signing'),path.join(bucket,'tokens.txt'));
  const marker=put(root,'audio-models/voice-wake/.verified',stamp);
  assert.equal(sweep(root,spec,true),false);assert.ok(fs.existsSync(marker));
  fs.unlinkSync(path.join(bucket,'tokens.txt'));put(root,'audio-models/voice-wake/partial.part','pending');
  assert.equal(sweep(root,spec,true),false);assert.ok(fs.existsSync(marker));
  const custom=put(root,'audio-models/tts/melo-zh-fp32/unknown','custom');
  const other=put(root,'audio-models/tts/custom/user','mine');
  fs.symlinkSync(path.join(root,'workspace'),path.join(root,'runtime-staging'));
  assert.equal(sweep(root,spec,true),false); assert.ok(fs.lstatSync(path.join(root,'runtime-staging')).isSymbolicLink());
  assert.equal(fs.readFileSync(custom,'utf8'),'custom');assert.equal(fs.readFileSync(other,'utf8'),'mine'); unchanged();
});
test('reject correct-sized wrong digest without erasing valid siblings; resume after each interrupted unlink',t=>{
  const {root,unchanged}=fixture(t);
  const models={'voice-wake':{'a':file('a'),'b':file('b'),'c':file('c')}};
  const mk=(name,c)=>put(root,'audio-models/voice-wake/'+name,c);
  const a=mk('a','a'),b=mk('b','!'),c=mk('c','c');
  assert.equal(sweep(root,null,false,{models}),false);assert.ok(fs.existsSync(a));
  mk('b','b');const progress=[];
  for(let i=0;i<3;i++) {
    assert.equal(sweep(root,null,false,{models, afterUnlink:()=>{throw new Error('synthetic interruption');}}),false);
    progress.push([a,b,c].filter(x=>fs.existsSync(x)).length);
  }
  assert.deepEqual(progress,[2,1,0]);assert.equal(sweep(root,null,false,{models}),true);
  assert.ok(!fs.existsSync(path.dirname(a)));unchanged();
});
test('unknown or modified retired runtime stays whole, verified packaged children only',t=>{
  const {root,unchanged}=fixture(t);
  const staged='runtime-previous.h5';
  const mark=put(root,staged+'/.installed-sha256','0185424e46ea04188c48a7c9f979339d14d934ce54c6fd7f2ad75f6c3bba0744');
  const mine=put(root,staged+'/node_modules/private-plugin/mine','keep');
  assert.equal(sweep(root,spec,true),false); assert.ok(fs.existsSync(mark) && fs.existsSync(mine));
  fs.rmSync(path.dirname(mine),{recursive:true});
  assert.equal(sweep(root,spec,true),true); assert.ok(!fs.existsSync(path.join(root,staged)));
  unchanged();
});
