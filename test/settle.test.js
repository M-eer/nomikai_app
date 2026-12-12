// 保存データ → 計算 → 日本語の警告（src/settle.js）のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settleSession, settleEvent, provisionalFor, defaultBillFor } from '../src/settle.js';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 14, 10, 0);

const event = { id: 'ev1', name: 'テスト忘年会', organizerId: 'K' };
const people = [
  { id: 'A', name: 'Aさん', payment: 'cash', order: 0 },
  { id: 'B', name: 'Bさん', payment: 'paypay', order: 1 },
  { id: 'C', name: 'Cさん', payment: 'paypay', order: 2 },
  { id: 'E', name: 'Eさん', payment: 'paypay', order: 3 },
  { id: 'K', name: '幹事', payment: 'paypay', order: 4 },
];

let nextId = 1;
function log(sessionId, type, participantId, at, extra = {}) {
  return { id: nextId++, sessionId, type, participantId, at, ...extra };
}
function joinAll(sessionId, ids, at) {
  return ids.map((id) => log(sessionId, 'join', id, at));
}

test('ケース#1をログから組み立てても同じ金額になる（秒は切り捨て）', () => {
  const s = { id: 's1', number: 1, startAt: T0, endAt: T0 + 120 * MIN + 40_000, bill: 20000, allYouCanDrinkMinutes: 120 };
  const logs = [...joinAll('s1', ['A', 'B', 'C', 'K'], T0), log('s1', 'leave', 'A', T0 + 60 * MIN + 59_000)];
  const r = settleSession({ event, participants: people, session: s, logs });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.result.amounts, { A: 2900, B: 5800, C: 5800, K: 5500 });
  assert.deepEqual(r.messages, []);
});

test('会計額か終了時刻が未入力の会は pending', () => {
  const s = { id: 's1', number: 1, startAt: T0, endAt: null, bill: null, allYouCanDrinkMinutes: null };
  const r = settleSession({ event, participants: people, session: s, logs: joinAll('s1', ['A', 'K'], T0) });
  assert.equal(r.status, 'pending');
});

test('ケース#6：その場精算（暫定会計額の初期値＝コース単価×その会の人数）', () => {
  const s = { id: 's1', number: 1, startAt: T0, endAt: null, bill: null, allYouCanDrinkMinutes: 120, coursePrice: 3000 };
  const logs = joinAll('s1', ['A', 'B', 'C', 'K'], T0);
  assert.equal(defaultBillFor(s, logs), 12000);

  const p = provisionalFor({ participants: people, session: s, logs, leaverId: 'A', nowMs: T0 + 60 * MIN + 10_000, provisionalBill: 12000 });
  assert.equal(p.amount, 1800);
  assert.deepEqual(p.messages, []);

  const done = { ...s, endAt: T0 + 120 * MIN, bill: 12000 };
  const logs2 = [...logs, log('s1', 'leave', 'A', T0 + 60 * MIN), log('s1', 'confirm', 'A', T0 + 60 * MIN, { amount: p.amount })];
  const r = settleSession({ event, participants: people, session: done, logs: logs2 });
  assert.deepEqual(r.result.amounts, { A: 1800, B: 3400, C: 3400, K: 3400 });
});

test('ケース#11：延長中の途中参加（Eは130分から）', () => {
  const s = { id: 's1', number: 1, startAt: T0, endAt: null, bill: null, allYouCanDrinkMinutes: 120, coursePrice: 3000 };
  const logs = [...joinAll('s1', ['A', 'B', 'K'], T0), log('s1', 'join', 'E', T0 + 130 * MIN)];
  const p = provisionalFor({ participants: people, session: s, logs, leaverId: 'A', nowMs: T0 + 150 * MIN, provisionalBill: 12000 });
  assert.equal(p.amount, 3500);

  const done = { ...s, endAt: T0 + 180 * MIN, bill: 15000 };
  const logs2 = [...logs, log('s1', 'leave', 'A', T0 + 150 * MIN), log('s1', 'confirm', 'A', T0 + 150 * MIN, { amount: 3500 })];
  const r = settleSession({ event, participants: people, session: done, logs: logs2 });
  assert.deepEqual(r.result.amounts, { A: 3500, B: 4600, E: 2300, K: 4600 });
});

test('幹事がいない会は受け取り先の候補を返し、選ぶとその人が端数を受け取る', () => {
  const s = { id: 's2', number: 2, startAt: T0, endAt: T0 + 120 * MIN, bill: 10000, allYouCanDrinkMinutes: null, receiverId: null };
  const logs = [
    ...joinAll('s2', ['A', 'B', 'C'], T0),
    log('s2', 'leave', 'A', T0 + 60 * MIN),
    log('s2', 'confirm', 'A', T0 + 60 * MIN, { amount: 2000 }),
  ];
  const r = settleSession({ event, participants: people, session: s, logs });
  assert.equal(r.needsReceiver, true);
  assert.deepEqual(r.receiverCandidates, ['B', 'C']); // 確定済みのAは選べない
  assert.match(r.messages[0], /端数の受け取り先を選んでください/);

  const r2 = settleSession({ event, participants: people, session: { ...s, receiverId: 'C' }, logs });
  assert.equal(r2.needsReceiver, false);
  assert.deepEqual(r2.result.amounts, { A: 2000, B: 4000, C: 4000 });
});

test('警告は名前入りの日本語にする', () => {
  const s = { id: 's1', number: 1, startAt: T0, endAt: T0 + 120 * MIN, bill: 9000, allYouCanDrinkMinutes: null };
  const logs = [...joinAll('s1', ['A', 'B', 'K'], T0), log('s1', 'join', 'C', T0 + 120 * MIN)];
  const r = settleSession({ event, participants: people, session: s, logs });
  assert.deepEqual(r.result.amounts, { A: 3000, B: 3000, C: 0, K: 3000 });
  assert.equal(r.messages.length, 1);
  assert.match(r.messages[0], /Cさん.*在席0分/);
});

test('計算できない入力はエラーメッセージで返す（例：終了が開始と同じ分）', () => {
  const s = { id: 's1', number: 1, startAt: T0, endAt: T0 + 30_000, bill: 5000, allYouCanDrinkMinutes: null };
  const r = settleSession({ event, participants: people, session: s, logs: joinAll('s1', ['A', 'K'], T0) });
  assert.equal(r.status, 'error');
  assert.match(r.error, /終了時刻/);
});

test('イベントの個人合計は計算できた会だけを足す', () => {
  const s1 = { id: 's1', number: 1, startAt: T0, endAt: T0 + 120 * MIN, bill: 20000, allYouCanDrinkMinutes: 120 };
  const s2 = { id: 's2', number: 2, startAt: T0 + 130 * MIN, endAt: T0 + 190 * MIN, bill: 6000, allYouCanDrinkMinutes: null };
  const s3 = { id: 's3', number: 3, startAt: T0 + 200 * MIN, endAt: null, bill: null, allYouCanDrinkMinutes: null };
  const logs = [
    ...joinAll('s1', ['A', 'B', 'C', 'K'], T0),
    log('s1', 'leave', 'A', T0 + 60 * MIN),
    ...joinAll('s2', ['B', 'K'], T0 + 130 * MIN),
    ...joinAll('s3', ['B', 'K'], T0 + 200 * MIN),
  ];
  const r = settleEvent({ event, participants: people, sessions: [s2, s1, s3], logs });
  assert.deepEqual(r.sessions.map((x) => [x.session.id, x.status]), [['s1', 'ok'], ['s2', 'ok'], ['s3', 'pending']]);
  assert.deepEqual(r.totals, { A: 2900, B: 8800, C: 5800, K: 8500 });
});

test('受け取り先（幹事）が確定済みなら「いない」と同じ扱いにし、選び直せる', () => {
  const s = { id: 's1', number: 1, startAt: T0, endAt: T0 + 120 * MIN, bill: 10000, allYouCanDrinkMinutes: null, receiverId: null };
  const logs = [
    ...joinAll('s1', ['A', 'B', 'K'], T0),
    log('s1', 'leave', 'K', T0 + 60 * MIN),
    log('s1', 'confirm', 'K', T0 + 60 * MIN, { amount: 3000 }),
  ];
  const r = settleSession({ event, participants: people, session: s, logs });
  assert.equal(r.status, 'ok');
  assert.equal(r.needsReceiver, true);
  assert.deepEqual(r.receiverCandidates, ['A', 'B']);

  const r2 = settleSession({ event, participants: people, session: { ...s, receiverId: 'B' }, logs });
  assert.equal(r2.needsReceiver, false);
  assert.deepEqual(r2.result.amounts, { A: 3500, B: 3500, K: 3000 });
});

test('受け取り先が決まっていない会は個人合計に入れず、complete を false にする', () => {
  const s1 = { id: 's1', number: 1, startAt: T0, endAt: T0 + 120 * MIN, bill: 10000, allYouCanDrinkMinutes: null };
  const logs = [...joinAll('s1', ['A', 'B'], T0), log('s1', 'leave', 'A', T0 + 60 * MIN)];
  const r = settleEvent({ event, participants: people, sessions: [s1], logs });
  assert.equal(r.sessions[0].needsReceiver, true);
  assert.deepEqual(r.totals, {});
  assert.equal(r.complete, false);
});
