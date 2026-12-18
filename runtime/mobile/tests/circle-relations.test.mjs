import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { DECAY_HALF_LIVES_MS, RELATION_DEFAULTS } from '../companions/affect-engine.mjs';
import { PEER_RELATION_LIMITS, openPeerRelations } from '../circle/relations.mjs';

const START = 1760000000000;
const MINUTE=60_000;
const f = value=>({affection:value,intimacy:value,trust:value});
function harness(t) {
  const db = new DatabaseSync(':memory:'); t.after(()=>db.close());
  let clock = START;
  const members=[{id:'alpha',nickname:'Alpha',avatar:'/droy/companions/assets/a.webp'}, {id:'beta',displayName:'Beta'}, {id:'gamma',hidden:true}, {id:'delta',active:false}];
  const relations=openPeerRelations({db, now:()=>clock, members:()=>members});
  const record=(sourceId,delta,data={})=>relations.record({selfId:'alpha',targetId:'beta',kind:'reply',sourceId,delta,...data});
  return {db,members,relations,record,advance(ms){clock+=ms;}, now:()=>clock};
}

test('unwritten directional relationships project baseline, bilingual bands and public profiles without any writes',t=>{
  const h=harness(t);
  const get=()=>h.db.prepare('SELECT total_changes() n').get().n;
  const initial=get();
  const [{targetId,nickname,affection,intimacy,trust,axes,trend}]=h.relations.observe('alpha',undefined,{lang:'en-US'});
  assert.deepEqual({targetId,nickname,affection,intimacy,trust},{targetId:'beta',nickname:'Beta',...RELATION_DEFAULTS});
  assert.equal(axes.affection.label,'familiar');
  assert.equal(axes.affection.labels.zh,'渐感熟悉');
  assert.equal(trend.key,'steady');
  assert.equal(h.relations.observe('beta')[0].avatar,'/droy/companions/assets/a.webp');
  assert.deepEqual(h.relations.observe('gamma'),[]);
  for(let n=0;n<100;n++) h.relations.observe('alpha');
  assert.equal(get(),initial);
});

test('direction, duplicate source, 20-min same-kind caps, rolling positive and negative limits',t=>{
  const h=harness(t);
  assert.deepEqual(h.record('a1',f(500)).delta,f(10));
  assert.equal(h.record('a1',f(-100),{kind:'comment'}).reason,'duplicate');
  assert.deepEqual(h.record('a2',f(10)).delta,f(0));
  assert.deepEqual(h.record('a3',f(10),{kind:'comment'}).delta,f(10));
  h.advance(PEER_RELATION_LIMITS.cooldownMs);
  assert.deepEqual(h.record('a4',f(10)).delta,f(4));
  h.advance(PEER_RELATION_LIMITS.cooldownMs);
  assert.deepEqual(h.record('a5',f(10)).delta,f(0));
  for(let i=0;i<3;i++) {
    h.advance(PEER_RELATION_LIMITS.cooldownMs);
    assert.deepEqual(h.record('n'+i,{affection:-90,intimacy:-90,trust:-90}).delta,f(i===2?-8:-10));
  }
  assert.equal(h.relations.observe('beta')[0].affection,40);
  assert.equal(h.relations.observe('alpha')[0].affection,36);
  h.advance(24*60*MINUTE+MINUTE);
  assert.deepEqual(h.record('after',f(10)).delta,f(10));
});

test('lower mood encourages candor; persistent low score repairs only via later real interaction',t=>{
  const h=harness(t);
  assert.equal(h.relations.assess('alpha','beta',{mood:{valence:-0.25},emotions:{irritation:.4}}).mode,'frank');
  assert.equal(h.relations.assess('alpha','beta',{}).mode,'ordinary');
  h.record('friction1',f(-10));
  h.advance(21*MINUTE);
  h.record('friction2',f(-10));
  assert.equal(h.relations.assess('alpha','beta',{}).mode,'frank');
  assert.equal(h.relations.observe('alpha')[0].trend.key,'friction');
  h.advance(PEER_RELATION_LIMITS.recoveryMs);
  assert.equal(h.relations.assess('alpha','beta',{},h.now()).mode,'repair');
  assert.equal(h.relations.observe('alpha')[0].affection,20,'time alone does not mutate');
  const repair=h.record('later-reply',f(-9));
  assert.deepEqual(repair.delta,f(3));
  assert.equal(repair.mode,'repair');
  assert.equal(h.relations.observe('alpha')[0].trend.key,'thawing');
});

test('explicit user mediation gives a single bounded repair for the real conflict',t=>{
  const h=harness(t);
  assert.deepEqual(h.record('outside-conflict',f(10),{kind:'mediation'}).delta,f(0));
  h.record('disagree1',f(-10));
  h.advance(PEER_RELATION_LIMITS.cooldownMs);
  h.record('disagree2',f(-10));
  const intervention=h.record('public-user-reply',null,{kind:'mediation'});
  assert.equal(intervention.mode,'repair');
  assert.deepEqual(intervention.delta,f(4));
  assert.equal(h.record('public-user-reply',null,{kind:'mediation'}).reason,'duplicate');
  h.advance(PEER_RELATION_LIMITS.cooldownMs+1);
  assert.deepEqual(h.record('another-user-reply',f(8),{kind:'mediation'}).delta,f(0));
});

test('only committed-source numeric pulse projection affects own prompt state; decays and forgets both directions',t=>{
  const h=harness(t), base={emotions:{joy:0,irritation:.1},mood:{valence:.2},relation:RELATION_DEFAULTS};
  h.record('legit-1',f(-10),{emotion:{irritation:.99,warmth:99,irrelevant:100,shyness:'1',sadness:-1}});
  h.record('legit-2',f(-10),{selfId:'beta',targetId:'alpha',emotion:{joy:.99}});
  const now=h.relations.overlay('alpha',base,h.now());
  assert.equal(now.emotions.irritation,.32);
  assert.equal(now.emotions.warmth,.22);
  assert.equal(now.emotions.shyness,undefined);
  assert.equal(base.emotions.irritation,.1);
  assert.equal(now.relation,base.relation);
  assert.equal(now.mood,base.mood);
  assert.equal(h.relations.experiences('alpha')[0].sourceId,'legit-1');
  assert.equal(h.relations.experiences('beta')[0].sourceId,'legit-2');
  h.advance(DECAY_HALF_LIVES_MS.emotion);
  assert.equal(h.relations.overlay('alpha',base,h.now()).emotions.irritation,.21);
  h.members[1].hidden=true;
  assert.strictEqual(h.relations.overlay('alpha',base,h.now()),base);
  assert.deepEqual(h.relations.experiences('alpha'),[]);
  assert.equal(h.record('no-hidden',f(10)).reason,'ineligible');
  h.relations.clear('beta');
  assert.equal(h.db.prepare('SELECT count(*) n FROM peer_relation_events').get().n,0);
  assert.equal(h.db.prepare('SELECT count(*) n FROM peer_relations').get().n,0);
});

test('unknown identities, counterfeit source grammar and no receiver fail closed',t=>{
  const h=harness(t);
  assert.equal(h.record('legit',f(8),{targetId:'unknown'}).reason,'ineligible');
  assert.equal(h.record('legit',f(8),{targetId:'alpha'}).reason,'ineligible');
  assert.equal(h.record('legit',f(8),{selfId:'me'}).reason,'ineligible');
  assert.equal(h.record('../backup',f(8)).reason,'ineligible');
  assert.equal(h.record('legit',f(8),{targetId:'delta'}).reason,'ineligible');
  assert.equal(h.db.prepare('SELECT count(*) n FROM peer_relation_events').get().n,0);
});
