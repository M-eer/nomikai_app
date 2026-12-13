// 出来事ログ → 在席状況 の変換（src/timeline.js）のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMinutes, buildPresence, toCalcParticipants, membersAtEnd, parseSessionTime, defaultMembers } from '../src/timeline.js';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 14, 10, 0); // 会の開始（ミリ秒）

// ログを作る小さな関数。id は記録順（IndexedDB の autoIncrement と同じ）
let nextId = 1;
function log(type, participantId, at, extra = {}) {
  return { id: nextId++, type, participantId, at, ...extra };
}

test('toMinutes は会の開始からの分に切り捨てる', () => {
  assert.equal(toMinutes(T0, T0), 0);
  assert.equal(toMinutes(T0 + 59_999, T0), 0);
  assert.equal(toMinutes(T0 + MIN, T0), 1);
  assert.equal(toMinutes(T0 + 60 * MIN + 30_000, T0), 60);
});

test('参加・退出をそのまま組み立てる', () => {
  const logs = [log('join', 'A', T0), log('join', 'B', T0), log('leave', 'A', T0 + 60 * MIN)];
  const p = buildPresence(logs);
  assert.equal(p.A.joinAt, T0);
  assert.equal(p.A.leaveAt, T0 + 60 * MIN);
  assert.equal(p.B.leaveAt, null);
});

test('取り消し（undo）で退出がなかったことになる', () => {
  const join = log('join', 'A', T0);
  const leave = log('leave', 'A', T0 + 30 * MIN);
  const logs = [join, leave, log('undo', 'A', T0 + 30 * MIN, { targetLogId: leave.id })];
  assert.equal(buildPresence(logs).A.leaveAt, null);
});

test('参加を取り消すと、その人はその会にいないことになる', () => {
  const join = log('join', 'E', T0 + 10 * MIN);
  const logs = [log('join', 'A', T0), join, log('undo', 'E', T0 + 10 * MIN, { targetLogId: join.id })];
  assert.deepEqual(Object.keys(buildPresence(logs)), ['A']);
});

test('時刻修正（fix）は最後の修正が効き、修正の取り消しで1つ前に戻る', () => {
  const join = log('join', 'A', T0);
  const leave = log('leave', 'A', T0 + 90 * MIN);
  const fix1 = log('fix', 'A', T0 + 60 * MIN, { targetLogId: leave.id });
  const fix2 = log('fix', 'A', T0 + 45 * MIN, { targetLogId: leave.id });
  const base = [join, leave, fix1, fix2];
  assert.equal(buildPresence(base).A.leaveAt, T0 + 45 * MIN);

  const undoFix2 = log('undo', 'A', T0, { targetLogId: fix2.id });
  assert.equal(buildPresence([...base, undoFix2]).A.leaveAt, T0 + 60 * MIN);
});

test('確定（confirm）と、確定の取り消しで PayPay 扱いに戻る', () => {
  const join = log('join', 'A', T0);
  const leave = log('leave', 'A', T0 + 60 * MIN);
  const confirm = log('confirm', 'A', T0 + 60 * MIN, { amount: 1800 });
  const logs = [join, leave, confirm];
  assert.equal(buildPresence(logs).A.confirmedAmount, 1800);

  const undo = log('undo', 'A', T0 + 61 * MIN, { targetLogId: confirm.id });
  const p = buildPresence([...logs, undo]);
  assert.equal(p.A.confirmedAmount, null);
  assert.equal(p.A.leaveAt, T0 + 60 * MIN); // 退出時刻は残る
});

test('ログの並びが記録順でなくても id 順に処理する', () => {
  const leave = { id: 2, type: 'leave', participantId: 'A', at: T0 + 30 * MIN };
  const fix = { id: 3, type: 'fix', participantId: 'A', at: T0 + 20 * MIN, targetLogId: 2 };
  const join = { id: 1, type: 'join', participantId: 'A', at: T0 };
  assert.equal(buildPresence([fix, leave, join]).A.leaveAt, T0 + 20 * MIN);
});

test('toCalcParticipants は計算用の分（整数）に変換し、参加者の並び順にする', () => {
  const logs = [
    log('join', 'B', T0),
    log('join', 'A', T0),
    log('join', 'E', T0 + 60 * MIN + 59_000),
    log('leave', 'A', T0 + 60 * MIN + 30_000),
    log('confirm', 'A', T0 + 60 * MIN + 30_000, { amount: 2000 }),
  ];
  const result = toCalcParticipants(buildPresence(logs), ['A', 'B', 'C', 'E'], T0);
  assert.deepEqual(result, [
    { id: 'A', joinAt: 0, leaveAt: 60, confirmedAmount: 2000 },
    { id: 'B', joinAt: 0 },
    { id: 'E', joinAt: 60 },
  ]);
});

test('membersAtEnd は会の終了時点で在席している人（在席者の引き継ぎ用）', () => {
  const join = log('join', 'C', T0);
  const logs = [
    log('join', 'A', T0), log('join', 'B', T0), join,
    log('leave', 'A', T0 + 60 * MIN),
    log('undo', 'C', T0, { targetLogId: join.id }),
  ];
  assert.deepEqual(membersAtEnd(buildPresence(logs), ['A', 'B', 'C']), ['B']);
});

test('2回目の参加は無視し、退出・確定を消さない（MVPでは再参加しない）', () => {
  const join = log('join', 'A', T0);
  const leave = log('leave', 'A', T0 + 60 * MIN);
  const confirm = log('confirm', 'A', T0 + 60 * MIN, { amount: 2000 });
  const again = log('join', 'A', T0 + 70 * MIN);
  const p = buildPresence([join, leave, confirm, again]);
  assert.equal(p.A.leaveAt, T0 + 60 * MIN);
  assert.equal(p.A.confirmedAmount, 2000);
});

test('退出だけ取り消されたら、確定も無効にする（在席中なのに確定額が残らないように）', () => {
  const join = log('join', 'A', T0);
  const leave = log('leave', 'A', T0 + 60 * MIN);
  const confirm = log('confirm', 'A', T0 + 60 * MIN, { amount: 2000 });
  const undo = log('undo', 'A', T0 + 61 * MIN, { targetLogId: leave.id });
  const p = buildPresence([join, leave, confirm, undo]);
  assert.equal(p.A.leaveAt, null);
  assert.equal(p.A.confirmedAmount, null);
});

test('退出を取り消してから再度退出しても、古い確定は復活しない', () => {
  const join = log('join', 'A', T0);
  const leave = log('leave', 'A', T0 + 60 * MIN);
  const confirm = log('confirm', 'A', T0 + 60 * MIN, { amount: 2000 });
  const undo = log('undo', 'A', T0 + 61 * MIN, { targetLogId: leave.id });
  const leave2 = log('leave', 'A', T0 + 90 * MIN);
  const p = buildPresence([join, leave, confirm, undo, leave2]);
  assert.equal(p.A.leaveAt, T0 + 90 * MIN);
  assert.equal(p.A.confirmedAmount, null);
});

test('parseSessionTime：会の開始以後で最初のその時刻にする（日付またぎ・後日の修正・開始前・未来）', () => {
  const start = new Date(2026, 10, 14, 23, 1).getTime(); // 11/14 23:01 開始（端末の時刻帯）
  const at = (mo, d, h, mi) => new Date(2026, mo, d, h, mi).getTime();
  const nextMorning = at(10, 15, 1, 0);
  assert.equal(parseSessionTime('23:30', start, nextMorning), at(10, 14, 23, 30));
  assert.equal(parseSessionTime('00:10', start, nextMorning), at(10, 15, 0, 10)); // 日付をまたぐ
  assert.equal(parseSessionTime('23:01', start, nextMorning), start); // 開始と同じ分
  // 2日後に会計を直しても、終了時刻は会の当日のまま
  assert.equal(parseSessionTime('00:40', start, new Date(2026, 10, 16, 10, 0).getTime()), at(10, 15, 0, 40));
  assert.throws(() => parseSessionTime('22:00', start, nextMorning), /開始より前/);
  assert.throws(() => parseSessionTime('00:50', start, at(10, 15, 0, 30)), /未来/);
  assert.throws(() => parseSessionTime('', start, nextMorning), /時刻を入力/);
});

// ---- 開始メンバーの初期値（defaultMembers） ----
const ORDER = ['A', 'B', 'C', 'D', 'K']; // K は幹事
const presence = (...logs) => buildPresence(logs);

test('予定あり：途中退出し、直前の会の終了時点にもいない人を外し、外した人を返す（1つ前より前の会・確定済みを含む）', () => {
  // 1次会：C が途中退出、A は現金のみで確定して退出
  const s1 = presence(
    log('join', 'A', T0), log('join', 'B', T0), log('join', 'C', T0), log('join', 'K', T0),
    log('leave', 'C', T0 + 30 * MIN),
    log('leave', 'A', T0 + 60 * MIN), log('confirm', 'A', T0 + 60 * MIN, { amount: 2000 }),
  );
  // 2次会：B・K だけ（C・A はもういない）
  const s2 = presence(log('join', 'B', T0), log('join', 'K', T0));
  const r = defaultMembers({ order: ORDER, planned: ['A', 'B', 'C', 'K'], prevPlanned: null, startedPresences: [s1, s2] });
  assert.deepEqual(r.ids, ['B', 'K']);
  assert.deepEqual(r.excluded, ['A', 'C']); // 1つ前（2次会）ではなく1次会で抜けた人も外す
  assert.equal(r.source, 'planned');
});

test('予定あり：退出を取り消した人は外さない。削除された参加者は予定から落とす', () => {
  const l = log('leave', 'C', T0 + 30 * MIN);
  const s1 = presence(log('join', 'B', T0), log('join', 'C', T0), l, log('undo', 'C', T0 + 31 * MIN, { targetLogId: l.id }));
  const r = defaultMembers({ order: ['B', 'C'], planned: ['B', 'C', 'X'], prevPlanned: null, startedPresences: [s1] });
  assert.deepEqual(r.ids, ['B', 'C']);
  assert.deepEqual(r.excluded, []);
});

test('予定あり・まだどの会も始まっていない（事前の編集）：予定どおり', () => {
  const r = defaultMembers({ order: ORDER, planned: ['K', 'B'], prevPlanned: ['A'], startedPresences: [] });
  assert.deepEqual(r.ids, ['B', 'K']); // 並びは参加者の表示順
  assert.equal(r.source, 'planned');
});

test('予定なし・前に始まった会がある（当日）：直前に始まった会の終了時点の在席者', () => {
  const s1 = presence(log('join', 'A', T0), log('join', 'B', T0), log('leave', 'A', T0 + 10 * MIN));
  const r = defaultMembers({ order: ORDER, planned: null, prevPlanned: ['A', 'B', 'C'], startedPresences: [s1] });
  assert.deepEqual(r.ids, ['B']);
  assert.equal(r.source, 'previousEnd');
});

test('予定なし・どの会も始まっていない（事前の準備）：1つ前の会の予定メンバー。無ければ全員', () => {
  const r1 = defaultMembers({ order: ORDER, planned: null, prevPlanned: ['C', 'A', 'X'], startedPresences: [] });
  assert.deepEqual(r1.ids, ['A', 'C']);
  assert.equal(r1.source, 'previousPlan');
  const r2 = defaultMembers({ order: ORDER, planned: null, prevPlanned: null, startedPresences: [] });
  assert.deepEqual(r2.ids, ORDER);
  assert.equal(r2.source, 'all');
});

test('予定あり：1次会で途中退出しても、2次会に合流して最後までいた人は3次会で外さない（W1）', () => {
  const s1 = presence(log('join', 'A', T0), log('join', 'B', T0), log('join', 'K', T0), log('leave', 'A', T0 + 30 * MIN));
  const s2 = presence(log('join', 'B', T0), log('join', 'K', T0), log('join', 'A', T0 + 20 * MIN)); // A が途中参加して最後まで
  const r = defaultMembers({ order: ORDER, planned: ['A', 'B', 'K'], prevPlanned: null, startedPresences: [s1, s2] });
  assert.deepEqual(r.ids, ['A', 'B', 'K']);
  assert.deepEqual(r.excluded, []);
});

test('予定あり：合流したあと直前の会でまた途中退出した人は外す', () => {
  const s1 = presence(log('join', 'A', T0), log('join', 'K', T0), log('leave', 'A', T0 + 30 * MIN));
  const s2 = presence(log('join', 'K', T0), log('join', 'A', T0 + 20 * MIN), log('leave', 'A', T0 + 50 * MIN));
  const r = defaultMembers({ order: ORDER, planned: ['A', 'K'], prevPlanned: null, startedPresences: [s1, s2] });
  assert.deepEqual(r.ids, ['K']);
  assert.deepEqual(r.excluded, ['A']);
});

test('予定あり：直前の会の終了時点にいたが予定外の人は、チェックなしで unplanned に入る（S4）', () => {
  // 1次会に飛び入りの D が最後までいた。C は途中退出（予定外でも、終了時点にいないので unplanned には入らない）
  const s1 = presence(log('join', 'B', T0), log('join', 'C', T0), log('join', 'K', T0), log('join', 'D', T0 + 40 * MIN),
    log('leave', 'C', T0 + 10 * MIN));
  const r = defaultMembers({ order: ORDER, planned: ['B', 'K'], prevPlanned: null, startedPresences: [s1] });
  assert.deepEqual(r.ids, ['B', 'K']);
  assert.deepEqual(r.unplanned, ['D']);
  assert.deepEqual(r.excluded, []);
});

test('予定あり・まだどの会も始まっていない：unplanned は空', () => {
  const r = defaultMembers({ order: ORDER, planned: ['B'], prevPlanned: null, startedPresences: [] });
  assert.deepEqual(r.unplanned, []);
});

test('予定あり：直前の会がまだ記録中なら、今在席している人を「終了時点の在席者」とみなす', () => {
  const s1 = presence(log('join', 'A', T0), log('join', 'K', T0), log('leave', 'A', T0 + 30 * MIN));
  const s2 = presence(log('join', 'K', T0), log('join', 'A', T0 + 20 * MIN)); // 終了前（記録中）
  const r = defaultMembers({ order: ORDER, planned: ['A', 'K'], prevPlanned: null, startedPresences: [s1, s2] });
  assert.deepEqual(r.ids, ['A', 'K']);
});

test('予定あり：その場精算で確定して退出した人も、次の会に合流して最後までいれば外さない', () => {
  const s1 = presence(log('join', 'A', T0), log('join', 'K', T0),
    log('leave', 'A', T0 + 60 * MIN), log('confirm', 'A', T0 + 60 * MIN, { amount: 2000 }));
  const s2 = presence(log('join', 'K', T0), log('join', 'A', T0 + 10 * MIN));
  const r = defaultMembers({ order: ORDER, planned: ['A', 'K'], prevPlanned: null, startedPresences: [s1, s2] });
  assert.deepEqual(r.ids, ['A', 'K']);
  assert.deepEqual(r.excluded, []);
});

test('予定あり：1次会に最後までいて2次会に来なかった予定メンバーは、3次会でチェックしたまま absent に入る', () => {
  const s1 = presence(log('join', 'A', T0), log('join', 'B', T0), log('join', 'K', T0)); // 全員最後まで
  const s2 = presence(log('join', 'B', T0), log('join', 'K', T0)); // A は来なかった
  const r = defaultMembers({ order: ORDER, planned: ['A', 'B', 'K'], prevPlanned: null, startedPresences: [s1, s2] });
  assert.deepEqual(r.ids, ['A', 'B', 'K']);
  assert.deepEqual(r.absent, ['A']);
  assert.deepEqual(r.excluded, []);
});

test('予定あり：外した人（途中退出）は absent に重ねて入れない。まだどの会も始まっていなければ absent は空', () => {
  const s1 = presence(log('join', 'A', T0), log('join', 'K', T0), log('leave', 'A', T0 + 30 * MIN));
  const r = defaultMembers({ order: ORDER, planned: ['A', 'K'], prevPlanned: null, startedPresences: [s1] });
  assert.deepEqual(r.excluded, ['A']);
  assert.deepEqual(r.absent, []);
  const r0 = defaultMembers({ order: ORDER, planned: ['A', 'K'], prevPlanned: null, startedPresences: [] });
  assert.deepEqual(r0.absent, []);
});
