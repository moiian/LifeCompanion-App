import test from 'node:test';
import assert from 'node:assert/strict';
import {lifeFeedbackInstruction,lifeFeedbackReplyRequirements} from '../life/feedback-prompts.mjs';
test('mixed verified facts preserve kind and frozen details, no source IDs or invented user messages',()=>{
 for(const locale of ['zh','en']){
  const facts=[{kind:'check_in',event_id:'private-id',title:'A',completed_at:'2030-01-02T00:00:00Z',sample:false},
  {kind:'reward_redeemed',event_id:'reward:private-id',title:'B',redeemed_at:'2030-01-02T01:00:00Z',cost:2,sample:false}];
  const prompt=lifeFeedbackReplyRequirements(locale,facts);
  const planner=lifeFeedbackInstruction(locale);
  assert.match(planner,/companion_reply/);assert.match(planner,/companion_quiet/);
  assert.doesNotMatch(prompt,/companion_reply|companion_quiet/);
  assert.doesNotMatch(prompt,/private-id|event_id/);
  assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)),[{kind:'check_in',title:'A',completed_at:facts[0].completed_at},{kind:'reward_redeemed',title:'B',redeemed_at:facts[1].redeemed_at,cost:2}]);
 }
});
