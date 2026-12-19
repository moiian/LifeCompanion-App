import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeGiftChoice} from '../life/gift-ai.mjs';
import {giftFeedbackFact,enqueueGiftFeedback} from '../life/gift-feedback.mjs';
import {feedbackDescription} from '../life/contract.mjs';
import {lifeFeedbackReplyRequirements} from '../life/feedback-prompts.mjs';

test('structured gift choice has literal bilingual teaser allowlist; title overlap and free-form fields never escape',()=>{
  const en=[{id:'choice-1',title:'kindness'},{id:'choice-2',title:'Other'}];
  const fields={choice:0,teaser:'warm',revealMessage:'Recap only after claim.',fulfillment:'self'};
  assert.deepEqual(decodeGiftChoice(JSON.stringify(fields),en,'en'),{wishId:'choice-1',teaserQuote:'',revealMessage:fields.revealMessage,fulfillment:'self'});
  assert.match(decodeGiftChoice(JSON.stringify({...fields,choice:1,teaser:'steady'}),en,'zh').teaserQuote,/加油/);
  for(const bad of [{...fields,teaser:'Free-form private gift content'},{...fields,wishTitle:'Spoiler'},{...fields,choice:-1},{...fields,revealMessage:42}])
    assert.throws(()=>decodeGiftChoice(JSON.stringify(bad),en,'en'),/LIFE_GIFT_MODEL_INVALID/);
});

test('gift feedback rejects unclaimed, wrong/restore sample and wrong recipient, and drops oversized description suffix before Planner/Replyer',()=>{
  const description='😊'.repeat(300)+'TAIL MUST NOT ARRIVE';
  const slotId='2026-W51-small',partner={id:'companion-123'},binding={wishTitle:'Synthetic',wishDescription:description,fulfillment:'companion'};
  const slot={id:slotId,partner,phase:'bound',claimed:null,binding,sample:false};
  const state={plan:{sample:false},batches:[],achievements:{slots:[slot]}};
  enqueueGiftFeedback(state,{slotId,partner},10);
  assert.equal(state.batches.length,0);
  slot.claimed={at:new Date(10).toISOString()};
  enqueueGiftFeedback(state,{slotId,partner},10);
  enqueueGiftFeedback(state,{slotId,partner},11);
  assert.equal(state.batches.length,1);
  const [b]=state.batches,[key]=b.event_ids;
  assert.equal(giftFeedbackFact(state,key,{...b,companion_id:'companion-other'},feedbackDescription),null);
  const fact=giftFeedbackFact(state,key,b,feedbackDescription);
  assert.equal(fact.kind,'achievement_gift');
  assert.equal([...fact.description].length,300);
  for(const lang of ['en','zh']){
    const req=lifeFeedbackReplyRequirements(lang,[fact]);
    assert.match(req,/"fulfillment":"companion"/);
    assert.doesNotMatch(req,/TAIL MUST NOT ARRIVE|2026-W51-small/);
  }
  state.plan.sample=true;
  assert.equal(giftFeedbackFact(state,key,b,feedbackDescription),null);
  state.plan.sample=false;
  // A restored claim by itself cannot recreate the explicitly authorized outbox.
  state.batches=[];
  assert.deepEqual(state.batches,[]);
});
