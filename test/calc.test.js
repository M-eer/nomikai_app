// CLAUDE.md の「テストケース」8件。
// 共通：幹事＝「幹事」、刻み15分、最低負担率50%、丸め100円、傾斜係数100%。
// 時刻は会の開始（0）からの経過分。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calcSession,
  calcProvisional,
  defaultProvisionalBill,
  sumEvent,
} from '../src/calc.js';

const ORG = '幹事';

// 全員の金額の合計＝最終会計額 になっていることを確認する
function assertTotal(amounts, bill) {
  const total = Object.values(amounts).reduce((a, b) => a + b, 0);
  assert.equal(total, bill, `合計 ${total} が会計額 ${bill} と一致しない`);
}

test('#1 飲み放題120分、Aが60分で退出', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 20000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 60 }, { id: 'B' }, { id: 'C' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 2900, B: 5800, C: 5800, [ORG]: 5500 });
  assert.deepEqual(r.warnings, []);
  assertTotal(r.amounts, 20000);
});

test('#2 Aが62分で退出（75分に切り上げ）', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 20000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 62 }, { id: 'B' }, { id: 'C' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 3500, B: 5600, C: 5600, [ORG]: 5300 });
  assertTotal(r.amounts, 20000);
});

test('#3 Aが20分で退出（最低負担率が効く）', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 20000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 20 }, { id: 'B' }, { id: 'C' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 2900, B: 5800, C: 5800, [ORG]: 5500 });
  assertTotal(r.amounts, 20000);
});

test('#4 飲み放題なし、会は90分、Aが45分で退出', () => {
  const r = calcSession({
    start: 0, end: 90, bill: 12000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 45 }, { id: 'B' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 2400, B: 4800, [ORG]: 4800 });
  assertTotal(r.amounts, 12000);
});

test('#5 飲み放題120分だが会は90分で全員一緒に終了', () => {
  const r = calcSession({
    start: 0, end: 90, bill: 10000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 2500, B: 2500, C: 2500, [ORG]: 2500 });
  assertTotal(r.amounts, 10000);
});

test('#6 現金のみのAが飲み放題中に60分で退出して確定', () => {
  const participants = [{ id: 'A', leaveAt: 60 }, { id: 'B' }, { id: 'C' }, { id: ORG }];
  const provisionalBill = defaultProvisionalBill(3000, participants.length);
  assert.equal(provisionalBill, 12000);

  const { amount: confirmed, warnings: pw } = calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: 120, provisionalBill,
    leaverId: 'A', participants,
  });
  assert.equal(confirmed, 1800);
  assert.deepEqual(pw, []);

  const r = calcSession({
    start: 0, end: 120, bill: 12000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 60, confirmedAmount: confirmed }, { id: 'B' }, { id: 'C' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 1800, B: 3400, C: 3400, [ORG]: 3400 });
  assertTotal(r.amounts, 12000);
});

test('#7 現金のみのAが飲み放題なしで60分で退出（その時点6,000円）', () => {
  const participants = [{ id: 'A', leaveAt: 60 }, { id: 'B' }, { id: ORG }];
  const { amount: confirmed, warnings: pw } = calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: null, provisionalBill: 6000,
    leaverId: 'A', participants,
  });
  assert.equal(confirmed, 2000);
  assert.deepEqual(pw, []);

  const r = calcSession({
    start: 0, end: 120, bill: 15000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 60, confirmedAmount: confirmed }, { id: 'B' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 2000, B: 6500, [ORG]: 6500 });
  assertTotal(r.amounts, 15000);
});

test('#8 現金のみAが60分で確定、PayPayのDが90分で退出', () => {
  // A の退出時点では D はまだ在席
  const atALeaves = [{ id: 'A', leaveAt: 60 }, { id: 'D' }, { id: 'B' }, { id: 'C' }, { id: ORG }];
  const provisionalBill = defaultProvisionalBill(4000, atALeaves.length);
  assert.equal(provisionalBill, 20000);

  const { amount: confirmed, warnings: pw } = calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: 120, provisionalBill,
    leaverId: 'A', participants: atALeaves,
  });
  assert.equal(confirmed, 2300);
  assert.deepEqual(pw, []);

  const r = calcSession({
    start: 0, end: 120, bill: 20000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [
      { id: 'A', leaveAt: 60, confirmedAmount: confirmed },
      { id: 'D', leaveAt: 90 },
      { id: 'B' }, { id: 'C' }, { id: ORG },
    ],
  });
  assert.deepEqual(r.amounts, { A: 2300, D: 3600, B: 4800, C: 4800, [ORG]: 4500 });
  assertTotal(r.amounts, 20000);
});

// ---- 仕様の補足（警告・イベント合計）----

test('幹事がその会にいない場合は警告を返し、端数は remainder で返す', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 10000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
  });
  assert.deepEqual(r.amounts, { A: 3400, B: 3400, C: 3400 });
  assert.equal(r.remainder, -200);
  assert.deepEqual(r.warnings.map((w) => w.code), ['ORGANIZER_ABSENT']);
});

test('幹事の在席が0分の会は、幹事がいない会と同じ扱い（ORGANIZER_ABSENT）', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 10000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: ORG, joinAt: 120 }],
  });
  // 幹事は在席0分なので0円で配分から外し、A・B・C は切り上げ。端数は remainder で返す
  assert.deepEqual(r.amounts, { A: 3400, B: 3400, C: 3400, [ORG]: 0 });
  assert.equal(r.remainder, -200);
  assert.deepEqual(r.warnings.map((w) => w.code), ['ZERO_STAY', 'ORGANIZER_ABSENT']);
});

test('幹事の金額がマイナスになる場合は警告を返す', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 10000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A', confirmedAmount: 9000 }, { id: 'B' }, { id: ORG }],
  });
  // 配分対象1,000円 → B 500、幹事 = 10000 - 9000 - 500 = 500
  assert.deepEqual(r.amounts, { A: 9000, B: 500, [ORG]: 500 });

  const r2 = calcSession({
    start: 0, end: 120, bill: 10000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A', confirmedAmount: 10050 }, { id: 'B' }, { id: ORG }],
  });
  // 配分対象額が -50 → B は0円、幹事は 10000 - 10050 - 0 = -50
  assert.deepEqual(r2.amounts, { A: 10050, B: 0, [ORG]: -50 });
  assert.deepEqual(r2.warnings.map((w) => w.code), ['NEGATIVE_DISTRIBUTABLE', 'ORGANIZER_NEGATIVE']);
  assertTotal(r2.amounts, 10000);
});

test('#9 現金のみAが飲み放題中に退出、Eは60分から途中参加（在席中の人は飲み放題の終わりまでとみなす）', () => {
  const atALeaves = [{ id: 'A', leaveAt: 60 }, { id: 'B' }, { id: 'E', joinAt: 60 }, { id: ORG }];
  const { amount: confirmed, warnings: pw } = calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: 120, provisionalBill: 12000,
    leaverId: 'A', participants: atALeaves,
  });
  assert.equal(confirmed, 2000);
  assert.deepEqual(pw, []);

  const r = calcSession({
    start: 0, end: 120, bill: 12000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 60, confirmedAmount: confirmed }, { id: 'B' }, { id: 'E', joinAt: 60 }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 2000, B: 4000, E: 2000, [ORG]: 4000 });
  assert.deepEqual(r.warnings, []);
  assertTotal(r.amounts, 12000);
});

test('#10 在席0分の人は0円で配分対象から外し、警告を返す', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 9000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A' }, { id: 'B' }, { id: 'C', joinAt: 120 }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 3000, B: 3000, C: 0, [ORG]: 3000 });
  assert.deepEqual(r.warnings.map((w) => w.code), ['ZERO_STAY']);
  assertTotal(r.amounts, 9000);
});

test('配分対象額がマイナスなら、確定していない人は0円にして警告（幹事がいない会でも）', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 10000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A', confirmedAmount: 15000 }, { id: 'B' }, { id: 'C' }],
  });
  assert.deepEqual(r.amounts, { A: 15000, B: 0, C: 0 });
  assert.equal(r.remainder, -5000);
  assert.deepEqual(r.warnings.map((w) => w.code), ['NEGATIVE_DISTRIBUTABLE', 'ORGANIZER_ABSENT']);
});

test('slopePercent が null の人は未指定（100%）として扱う', () => {
  const r = calcSession({
    start: 0, end: 120, bill: 12000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A' }, { id: 'B', slopePercent: null }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 4000, B: 4000, [ORG]: 4000 });
});

test('暫定精算：同じ分に先に帰った人は「最後までいる」扱いにしない', () => {
  // B は60分で退出済み（r=0.5）。A の確定額は 12000 × 0.5 ÷ (0.5+0.5+1+1) = 2000
  const { amount: confirmed, warnings: pw } = calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: 120, provisionalBill: 12000, leaverId: 'A',
    participants: [{ id: 'A' }, { id: 'B', leaveAt: 60 }, { id: 'C' }, { id: ORG }],
  });
  assert.equal(confirmed, 2000);
  assert.deepEqual(pw, []);
});

test('#11 飲み放題終了後に途中参加したEがいる会で、現金のみAが延長中に退出', () => {
  // 在席中の人は「参加時刻から max(飲み放題の終わり, 今) まで」いるとみなす
  const atALeaves = [{ id: 'A' }, { id: 'B' }, { id: 'E', joinAt: 130 }, { id: ORG }];
  const { amount: confirmed, warnings: pw } = calcProvisional({
    start: 0, now: 150, allYouCanDrinkMinutes: 120, provisionalBill: 12000,
    leaverId: 'A', participants: atALeaves,
  });
  assert.equal(confirmed, 3500);
  assert.deepEqual(pw, []);

  const r = calcSession({
    start: 0, end: 180, bill: 15000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 150, confirmedAmount: confirmed }, { id: 'B' }, { id: 'E', joinAt: 130 }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 3500, B: 4600, E: 2300, [ORG]: 4600 });
  assert.deepEqual(r.warnings, []);
  assertTotal(r.amounts, 15000);
});

test('0円になるときは理由を警告コードで返す', () => {
  // 配分対象額がちょうど0
  const r = calcSession({
    start: 0, end: 120, bill: 10000, allYouCanDrinkMinutes: null, organizerId: ORG,
    participants: [{ id: 'A', confirmedAmount: 10000 }, { id: 'B' }, { id: ORG }],
  });
  assert.deepEqual(r.amounts, { A: 10000, B: 0, [ORG]: 0 });
  assert.deepEqual(r.warnings.map((w) => w.code), ['ZERO_DISTRIBUTABLE']);

  // 暫定精算：退出する本人の在席が0分
  const p1 = calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: 120, provisionalBill: 12000, leaverId: 'A',
    participants: [{ id: 'A', joinAt: 60 }, { id: 'B' }, { id: ORG }],
  });
  assert.equal(p1.amount, 0);
  assert.deepEqual(p1.warnings.map((w) => [w.code, w.id]), [['ZERO_STAY', 'A']]);

  // 暫定精算：確定済みの合計が暫定会計額を超えている
  const p2 = calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: 120, provisionalBill: 12000, leaverId: 'A',
    participants: [{ id: 'A' }, { id: 'B', confirmedAmount: 13000 }, { id: ORG }],
  });
  assert.equal(p2.amount, 0);
  assert.deepEqual(p2.warnings.map((w) => w.code), ['NEGATIVE_DISTRIBUTABLE']);
});

test('allYouCanDrinkMinutes の省略はエラー（飲み放題なしは null を明示）', () => {
  assert.throws(() => calcSession({
    start: 0, end: 120, bill: 10000, organizerId: ORG, participants: [{ id: 'A' }, { id: ORG }],
  }), /allYouCanDrinkMinutes/);
  assert.throws(() => calcProvisional({
    start: 0, now: 60, provisionalBill: 12000, leaverId: 'A', participants: [{ id: 'A' }, { id: ORG }],
  }), /allYouCanDrinkMinutes/);
});

test('入力チェック：整数でない時刻・設定値や範囲外の設定値はエラー', () => {
  const base = {
    start: 0, end: 120, bill: 20000, allYouCanDrinkMinutes: 120, organizerId: ORG,
    participants: [{ id: 'A', leaveAt: 60 }, { id: 'B' }, { id: ORG }],
  };
  assert.throws(() => calcSession({ ...base, participants: [{ id: 'A', leaveAt: 60.0001 }, { id: ORG }] }), /leaveAt/);
  assert.throws(() => calcSession(base, { minRatePercent: 0.5 }), /minRatePercent/);
  assert.throws(() => calcSession(base, { minRatePercent: 101 }), /minRatePercent/);
  assert.throws(() => calcSession(base, { stepMinutes: 0 }), /stepMinutes/);
  assert.throws(() => calcSession(base, { stepMinutes: 61 }), /stepMinutes/);
  assert.throws(() => calcSession({ ...base, participants: [{ id: 'A', slopePercent: 0 }, { id: ORG }] }), /slopePercent/);
  assert.throws(() => calcSession({ ...base, participants: [{ id: 'A', joinAt: '10' }, { id: ORG }] }), /joinAt/);
  assert.throws(() => calcProvisional({
    start: 0, now: 60, allYouCanDrinkMinutes: 120, provisionalBill: 12000, leaverId: 'A',
    participants: [{ id: 'A' }, { id: 'B', confirmedAmount: '1000' }],
  }), /confirmedAmount/);
});

test('イベントの個人合計は会ごとに丸めた金額の合計', () => {
  const s1 = { amounts: { A: 2900, B: 5800, [ORG]: 5500 } };
  const s2 = { amounts: { B: 1500, [ORG]: 1400 } };
  assert.deepEqual(sumEvent([s1, s2]), { A: 2900, B: 7300, [ORG]: 6900 });
});
