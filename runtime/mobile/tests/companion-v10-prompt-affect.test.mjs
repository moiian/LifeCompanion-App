import test from 'node:test';
import assert from 'node:assert/strict';
import { createBaselineState, foldAffectEvent, formatAffectPrompt, narrowAppraisal } from '../companions/affect-engine.mjs';
import { activeEmotions, moodBaseKey, moodSemanticKey, observationTone } from '../companions/affect-semantics.mjs';
import { buildPlannerPrompt } from '../companions/maibot-prompts.mjs';
import { profileFromTemplate, upgradeCompanionPreset } from '../companions/profiles.mjs';
import { proactiveDecisionPrompt } from '../companions/proactive-policy.mjs';
import { scheduledPersonaPrompt } from '../companions/scheduled-persona.mjs';

const now = 100000;
const baseline = () => createBaselineState({ companionId:'fixture', now });
const fold = (s,proposal,algorithmVersion) =>
  foldAffectEvent(s,{ observedAt:s.asOf+1000, proposal, algorithmVersion }).state;
const zh = {
  joy:['心情轻快','开心愉悦','兴奋欲动'], warmth:['觉得贴心','感动温暖','柔情难抑'],
  sadness:['有点失落','心里难过','心碎欲绝'], selfBlame:['过意不去','心怀愧疚','难以自恕'],
  irritation:['有点不满','烦躁不耐','愤怒难抑'], anxiety:['有些挂心','忧心忡忡','方寸大乱'],
  shyness:['有些局促','害羞脸红','羞赧难抑'],
};
test('all seven continuous axes project to the same three text tiers in both prompts and stage', () => {
  for(const [key,words] of Object.entries(zh)){
    assert.equal(activeEmotions({[key]:0.049999}).length,0);
    const enLabels=new Set();
    for(const [strength,tier] of [[0.05,1],[0.29999,1],[0.30,2],[0.64999,2],[0.65,3],[1,3]]){
      const state={...baseline(),affectRevision:1,emotions:{[key]:strength}};
      for(const lang of ['zh','en']){
        const tone=observationTone(state.mood,state.emotions,lang), top=tone.emotions[0], badge=tone.primaryBadge;
        assert.equal(top.strength,strength);assert.equal(top.tier,tier);assert.equal(top.labels.zh,words[tier-1]);
        assert.match(top.labels.en,/^[a-z][a-z -]+$/);enLabels.add(top.labels.en);
        assert.equal(top.label,top.labels[lang]);assert.deepEqual(badge,{source:'emotion',key,tier,label:top.label,labels:top.labels});
        for(const role of ['planner','replyer']){
          const prompt=formatAffectPrompt(state,{role,locale:lang});assert.ok(prompt.includes(top.label));assert.doesNotMatch(prompt,/\d/);
        }
      }
    }
    assert.equal(enLabels.size,3);
  }
  const complete=observationTone({valence:0},Object.fromEntries(Object.keys(zh).map(k=>[k,0.7])),'zh');
  assert.equal(complete.activeEmotions.length,7);assert.equal(complete.emotions.length,3);assert.equal(complete.primaryBadge.key,'joy');
});
test('five slow bands, mixed feelings, semantic relation/habits, contrast and action boundaries', () => {
  for(const [valence,key,label] of [[1,'warm_lively','明朗轻快'],[0.45,'warm_lively','明朗轻快'],[0.4499,'calm_positive','平和愉悦'],[0.15,'calm_positive','平和愉悦'],[0.1499,'neutral','平静稳定'],[-0.1499,'neutral','平静稳定'],[-0.15,'low_quiet','有些低落'],[-0.4499,'low_quiet','有些低落'],[-0.45,'tense_uneasy','明显低沉'],[-1,'tense_uneasy','明显低沉']]){
    const mood={valence,arousal:0.5};assert.equal(moodBaseKey(mood),key);assert.equal(moodSemanticKey(mood,{}),key);
    const badge=observationTone(mood,{joy:0.04999},'zh').primaryBadge;
    assert.equal(badge.source,'mood');assert.equal(badge.label,label);assert.equal(badge.tier,null);
  }
  for(const lang of ['zh','en']){
    const state={...baseline(),affectRevision:1,mood:{valence:-0.25,arousal:0.5},emotions:{joy:0.65,sadness:0.22},traits:{directness:0.4,patience:-0.1,'fixture9':0.8}};
    const render=(s,role)=>formatAffectPrompt(s,{locale:lang,role});
    const p=render(state,'planner'),q=render(state,'replyer'),english=lang==='en';
    assert.match(p,english?/somewhat low, but right now you feel bursting with excitement/:/有些低落，但眼下这轮互动让你兴奋欲动/);
    assert.match(p,english?/mixed feelings/:/思绪交织/);assert.match(p,english?/stead[y]|familiar/:/渐感熟悉/);
    assert.match(p,english?/directness noticeably stronger/:/直率程度明显增强/);assert.match(p,english?/patience slightly weaker/:/耐心程度略有减弱/);
    assert.doesNotMatch(p,/fixture|\d/);assert.doesNotMatch(p,english?/Mild emotions/:/轻度情绪影响/);
    assert.match(q,english?/inner feelings.*words and expression.*change what you do.*open up, push back, or express attachment/s:/内心感受.*语言与神态.*主动改变行为.*袒露心声、反驳或表达依恋/s);
    assert.match(q,english?/tool succeeded.*confirmed tasks, reminders and life receipts.*do-not-disturb and stop/s:/工具操作.*任务、提醒或生活回执.*免打扰与停止控制/s);
    assert.doesNotMatch(q,/\d/);assert.doesNotMatch(render({...state,emotions:{sadness:0.8}},'planner'),english?/, but /:/但眼下/);
    assert.match(render({...state,mood:{valence:0.3},emotions:{sadness:0.8}},'planner'),english?/, but right now/:/但眼下/);
  }
  assert.equal(formatAffectPrompt(baseline(),{}),'');assert.equal(formatAffectPrompt({...baseline(),dirty:true},{includeBaseline:true}),'');
});
test('new pulses are symmetric; strong negative cues reach low mood within three turns even from a v9 baseline', () => {
  for(const id of ['kaka','maimai','dafeiyu','claude'])assert.equal(createBaselineState({profile:{templateId:id},now}).baseline.moodValence,0);
  const b=baseline(),pos=fold(b,{kind:'direct',emotions:{joy:1}});
  for(const key of ['irritation','anxiety','sadness','selfBlame']){
    const neg=fold(b,{kind:'direct',emotions:{[key]:1}});
    assert.equal(neg.mood.valence,-pos.mood.valence);assert.ok(neg.mood.arousal>b.mood.arousal);
    assert.equal(moodBaseKey(neg.mood),'low_quiet');assert.equal(moodBaseKey(pos.mood),'calm_positive');
  }
  for(const cue of ['loss','harshness','selfFault']){
    let state={...b,baseline:{...b.baseline,moodValence:0.1},mood:{...b.mood,valence:0.1}},turns=0;
    while(moodBaseKey(state.mood)!=='low_quiet'&&turns<3){
      const id='root'+turns,prop=narrowAppraisal({sourceIds:[id],cues:{[cue]:3}},{allowedSources:new Set([id])});
      assert.equal(prop.status,'validated');state=fold(state,prop);turns++;
    }
    assert.ok(state.mood.valence<=-0.15,cue+' after '+turns+' turns');
  }
  const old=fold(b,{kind:'direct',emotions:{sadness:1}},'v9.1');
  assert.equal(old.mood.valence,-0.03);assert.equal(old.mood.arousal,0.25);
  const next=fold(old,{kind:'direct',emotions:{sadness:1}});assert.ok(next.mood.valence < -0.18);assert.equal(next.algorithmVersion,'v10.1');
});
test('bilingual appraisals, contact backoff and appointment contracts survive removal of D006 wording', () => {
  const profile=profileFromTemplate('kaka');
  for(const lang of ['zh','en']){
    const en=lang==='en',planner=buildPlannerPrompt({profile,locale:lang});
    assert.match(planner,en?/flirting.*confiding.*cold shoulder/:/夸赞、关心、打趣、调戏、倾诉烦恼，或责备、嫌弃、冷落/);
    assert.match(planner,/quotedOrFictional=true/);assert.match(planner,/sourceIds/);
    const proactive=proactiveDecisionPrompt(lang);
    assert.doesNotMatch(proactive,/不表达委屈|索取回应|制造负担|express hurt|create obligation/);
    assert.match(proactive,en?/lengthen the interval; do not nag/:/延长间隔，不重复催促/);assert.match(proactive,en?/evidence/:/来源/);
    const scheduled=scheduledPersonaPrompt({record:{appointmentKind:'contact',dueAtUtc:now},locale:lang}).system;
    assert.doesNotMatch(scheduled,/不索取情绪价值|guilt-trip/);assert.match(scheduled,/confirmation.*due/);
    assert.match(scheduled,en?/start a chat yourself/:/你主动找用户聊天/);
  }
});
test('upgrade shipped v2 style per locale, preserving edited text, overrides, identity and revisions', () => {
  const old={
    kaka:[['回复长度随内容变化','日常回应以一个完整气泡为主，长度随内容变化'],['Let the content determine the reply length.','Ordinary replies use one coherent message bubble, with length suited to the content.']],
    claude:[['回复可以很短','日常回应以一个完整气泡为主，可以很短'],['Replies can be very short','Ordinary replies use one coherent message bubble; they can be very short']],
    dafeiyu:[['允许短反应','日常回应以一个完整气泡为主，允许短反应'],['Allow brief reactions','Ordinary replies use one coherent message bubble, allowing brief reactions']],
  };
  for(const [id,[zh,en]] of Object.entries(old)){
    const current=profileFromTemplate(id), saved={...current,templateVersion:2,personaRevision:7,replyStyleOverride:'my override',
      replyStyle:{zh:current.replyStyle.zh.replace(...zh),en:current.replyStyle.en.replace(...en)}};
    const next=upgradeCompanionPreset(saved);assert.deepEqual(next.replyStyle,current.replyStyle);
    assert.equal(next.replyStyleOverride,'my override');assert.equal(next.personaRevision,7);assert.equal(upgradeCompanionPreset(next),next);
    const edited={...saved,replyStyle:{...saved.replyStyle,en:saved.replyStyle.en+' Personal edit.'}};
    assert.equal(upgradeCompanionPreset(edited).replyStyle.en,edited.replyStyle.en);assert.equal(upgradeCompanionPreset(edited).replyStyle.zh,current.replyStyle.zh);
  }
});
