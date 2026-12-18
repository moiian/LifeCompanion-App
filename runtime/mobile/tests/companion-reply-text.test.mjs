import test from 'node:test';
import assert from 'node:assert/strict';
import { BUBBLE_MARKER, companionReplyText, companionVisibleMessage, parseReplyBubbles } from '../companions/reply-text.mjs';
const header='[msg_id=12345678-1234-1234-1234-123456789abc 2026-10-30T02:21:58.247Z reply_target=87654321-4321-4321-4321-cba987654321]\n';
test('only the legacy leading protocol envelope is removed',()=>{
  assert.equal(companionReplyText(header+'Hello\n\nWorld'),'Hello\n\nWorld');
  for(const text of ['[Hello]','Example:\n'+header+'Body','```\n'+header+'```','[msg_id=example] explanation']) assert.equal(companionReplyText(text),text);
  assert.equal(companionVisibleMessage({role:'user',text:header+'Original'}).text,header+'Original');
});

test('parseReplyBubbles splits explicit semantic bubbles without leaking markers or splitting code/long text',()=>{
  assert.deepEqual(parseReplyBubbles('Just one natural reply.'),['Just one natural reply.']);
  assert.deepEqual(parseReplyBubbles(`Hold on\n${BUBBLE_MARKER}\nI just remembered\n${BUBBLE_MARKER}\nWhat time do you leave?`),
    ['Hold on','I just remembered','What time do you leave?']);
  const codeReply=`Here is the code:\n\`\`\`js\nconst x = 1;\n${BUBBLE_MARKER}\nconst y = 2;\n\`\`\``;
  assert.deepEqual(parseReplyBubbles(codeReply),[codeReply]);
  const longReply='A'.repeat(350)+`\n${BUBBLE_MARKER}\n`+'B'.repeat(350);
  const longParsed=parseReplyBubbles(longReply);
  assert.equal(longParsed.length,1);
  assert.equal(longParsed[0].includes(BUBBLE_MARKER),false);
  assert.deepEqual(parseReplyBubbles(`<think>secret reasoning</think>First bubble\n${BUBBLE_MARKER}\nSecond bubble\n<<<BUBBL`),
    ['First bubble','Second bubble']);
  assert.deepEqual(parseReplyBubbles(`One\n${BUBBLE_MARKER}\nTwo`,{allowMultiple:false}),['One\n\nTwo']);
  const capped=parseReplyBubbles(['1','2','3','4','5','6','7'].join(`\n${BUBBLE_MARKER}\n`),{maxBubbles:5});
  assert.equal(capped.length,5);
  assert.equal(capped[4],'5\n\n6\n\n7');
});

test('short casual paragraphs only, with strict single-message and formatting guards',()=>{
  assert.deepEqual(parseReplyBubbles('好啊\r\n \r\n几点？'),['好啊','几点？']);
  assert.equal(parseReplyBubbles('a\n\nb\n\nc\n\nd').length,4);
  for(const value of ['a\nb','a\n\nb\n\nc\n\nd\n\ne','    code\n\ntext','a\n\n# Title',
      'a\n\n- list','1. first\n\n2. second','a\n\nx | y','a\n\n~~~js\nx\n~~~','a\n\nb\n<<<BUB',
      'a'.repeat(121)+'\n\nb','a\n\nb\nc'])assert.equal(parseReplyBubbles(value).length,1,value);
  for(const options of [{allowMultiple:false},{maxBubbles:1},{maxTotalChars:3}])
    assert.equal(parseReplyBubbles('a\n\nb',options).length,1);
});
