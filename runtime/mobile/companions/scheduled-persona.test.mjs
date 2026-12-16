import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompanionReminders } from './reminders.mjs';
import { parseExplicitAppointment, parseScheduledPersonaPair, scheduledGenerationBudget, scheduledFallbackDue, scheduledFallbackConfirmation, generateScheduledPersona } from './scheduled-persona.mjs';

test('narrow explicit reminder and contact, not ambiguous or absolute',()=>{
  for(const [input,kind,seconds] of [['30秒后提醒我喝水','reminder',30],['30秒后主动找我聊天','contact',30],['message me in 30 seconds','contact',30],['remind me in 2 minutes to drink water','reminder',120],['半小时后找我聊天','contact',1800]]){
    const parsed=parseExplicitAppointment(input);
    assert.equal(parsed.appointmentKind,kind);assert.equal(parsed.delaySeconds,seconds);
  }
  for(const input of ['如果30秒后主动找我聊天','30秒后主动找我聊天？','3秒后主动找我聊天','message me in 30 seconds and tell me the weather','明天10点找我聊天','不要30秒后找我聊天'])assert.equal(parseExplicitAppointment(input),null);
});
const record={appointmentKind:'contact',topic:'聊天',dueAtUtc:30000,state:'armed'};
const pair={confirmation:'好呀，到时候我来找你。',due:'我来啦，你现在有空吗？'};
test('strict pair and fallback actor',()=>{
  assert.deepEqual(parseScheduledPersonaPair(JSON.stringify(pair)),pair);
  for(const value of ['{"confirmation":"x"}','{"confirmation":"x","due":"x"}','{"confirmation":"x","due":"<think>secret</think>"}','{"confirmation":"x","due":"y","extra":1}'])assert.throws(()=>parseScheduledPersonaPair(value));
  assert.equal(scheduledGenerationBudget(record,0),20000);
  assert.equal(scheduledGenerationBudget(record,29000),0);
  assert.match(scheduledFallbackDue(record),/^我来/);
  assert.match(scheduledFallbackConfirmation(record,30001),/已经到了/);
});
test('one bounded model call; error/short/abort/timeout do not move deadline',async()=>{
  let calls=0;
  const run=over=>generateScheduledPersona({record,now:()=>0,generate:async()=>{calls++;return JSON.stringify(pair)},...over});
  assert.deepEqual(await run({}),{kind:'persona',...pair});
  assert.equal((await run({generate:async()=>{throw Error('offline')}})).kind,'fallback');
  assert.equal((await run({generate:()=>new Promise(()=>{}),maxBudgetMs:10})).kind,'fallback');
  assert.equal((await run({now:()=>29500})).kind,'fallback');
  const ac=new AbortController();ac.abort();assert.equal((await run({signal:ac.signal})).kind,'fallback');
  assert.equal(calls,1);assert.equal(record.dueAtUtc,30000);
});
test('SQLite identity, CAS, reload, cancel, reschedule and single claim',()=>{
  const dir=mkdtempSync(join(tmpdir(),'scheduled-persona-'));let db;
  try{
    db=CompanionReminders.open({directory:dir,now:()=>1000});
    const input={companionId:'kaka',sourceMessageId:'msg-1',requestedAtUtc:1000,dueAtUtc:31000,topic:'聊天',text:'我来啦',appointmentKind:'contact',personaPending:true};
    const row=db.upsert(input).record;
    assert.equal(db.upsert(input).record.reminderId,row.reminderId);
    assert.notEqual(row.messageId,row.confirmationMessageId);
    const update={reminderId:row.reminderId,companionId:'kaka',generation:row.generation,...pair};
    assert.equal(db.personalize({...update,companionId:'other'},2000),null);
    assert.equal(db.personalize(update,31000),null);
    assert.equal(db.personalize(update,2000).text,pair.due);
    assert.equal(db.personalize({...update,due:'overwrite'},2001),null);
    db.close();db=CompanionReminders.open({directory:dir});
    assert.equal(db.get(row.reminderId).text,pair.due);
    assert.equal(db.claimDue(30999).length,0);
    assert.equal(db.claimDue(31000).length,1);
    assert.equal(db.claimDue(31001).length,0);
    const replacement=db.upsert({...input,sourceMessageId:'msg-2',reminderId:row.reminderId,dueAtUtc:60000}).record;
    assert.notEqual(replacement.reminderId,row.reminderId);
    assert.equal(db.get(row.reminderId).state,'due_committed');
    assert.equal(db.cancel({companionId:'kaka',reminderId:replacement.reminderId}).length,1);
    assert.equal(db.upsert({...input,sourceMessageId:'msg-2',reminderId:row.reminderId,dueAtUtc:60000}).record.state,'cancelled');
    db.applyNativeRecords([{...row,state:'due_committed',companionId:'other'}]);
    assert.equal(db.get(row.reminderId).text,pair.due);
    db.markChatReconciled(row.reminderId,{generation:row.generation,chatCommittedAtUtc:32000});
    assert.equal(db.get(row.reminderId).state,'chat_reconciled');
  }finally{db?.close();rmSync(dir,{recursive:true,force:true})}
});
