import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@droyagent/memory/schema') return { url: new URL('../../memory/schema.mjs', import.meta.url).href, shortCircuit: true };
    if (specifier === '@droyagent/memory/memos') return { url: new URL('../../memory/memos/store.mjs', import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const { syncDirection, validateManifest, fileFor, githubClient } = await import('../memory-sync/github.mjs');
const { portableMessage, verifyNoSecrets } = await import('../memory-sync/snapshot.mjs');

test('sync decisions never overwrite a divergent or removed remote identity',()=>{
  const receipt={localHash:'a',remoteHash:'a'};
  for(const [localHash,remoteHash,previous,expected] of [
    ['a',null,null,'upload'],[null,'a',null,'restore'],['a','a',null,'unchanged'],
    ['b','a',receipt,'upload'],['a','b',receipt,'conflict'],['b','c',receipt,'conflict'],
    ['a',null,receipt,'conflict'],['a','b',null,'conflict'],[null,null,null,'missing'],
    ['b','a',{localHash:'b',remoteHash:'a'},'unchanged']
  ])assert.equal(syncDirection({localHash,remoteHash,receipt:previous}),expected);
});
test('same display name never selects the same path; invalid IDs fail',()=>{
  const rows=['companion-a','companion-b'].map(id=>({id,name:'同名',hash:'a'.repeat(64)}));
  assert.equal(validateManifest({version:1,companions:rows}).companions.length,2);
  assert.notEqual(fileFor(rows[0].id),fileFor(rows[1].id));
  assert.throws(()=>fileFor('../Task'));
  assert.throws(()=>validateManifest({version:1,companions:[rows[0],rows[0]]}));
});
test('media bytes and attachment references are removed; obvious secrets blocked',()=>{
  const result=portableMessage({id:'message-a',role:'user',createdAt:'2026-01-01T00:00:00.000Z',
    type:'image',text:'文字保留',attachments:[{id:'image-a',mediaType:'image/png',ref:{path:'private.png'},base64:'example'}]});
  assert.match(result.text,/文字保留/);
  assert.match(result.text,/image omitted/);
  assert.equal(result.attachments,undefined);
  assert.doesNotMatch(JSON.stringify(result),/private.png|base64|example/);
  assert.throws(()=>verifyNoSecrets({text:'github_pat_'+'x'.repeat(30)}));
  assert.throws(()=>verifyNoSecrets({text:'data:image/png;base64,AAAA'}));
});
test('public target refused before any Git data requests',async()=>{
  const calls=[];
  const client=githubClient({repository:'example/test',token:'github_pat_'+'x'.repeat(30),
    request:async(url,options)=>{calls.push({url,method:options.method});return new Response(JSON.stringify({
      private:false,visibility:'public',full_name:'example/test',default_branch:'main'}));}});
  await assert.rejects(client.inspect(),{code:'SYNC_PRIVATE_MAIN_REQUIRED'});
  assert.deepEqual(calls,[{url:'https://api.github.com/repos/example/test',method:'GET'}]);
});
