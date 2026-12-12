// 飲み会精算の計算ロジック（純粋関数のみ。DOM・IndexedDB には依存しない）
//
// 単位：金額は円の整数、時刻・時間は分の整数。整数以外はエラーにする。
// 時刻は同じ基準（例：会の開始からの経過分、または 0時からの分）であれば何でもよい。
// 浮動小数点を避けるため、割合はすべて整数の分子で扱い、
// 最後に BigInt で「切り上げ割り算」をする。

export const DEFAULT_SETTINGS = Object.freeze({
  stepMinutes: 15, // 在席時間の切り上げ刻み（分）。1〜60
  minRatePercent: 50, // 最低負担率（%）。0〜100
  roundUnit: 100, // 幹事以外の丸め単位（円）。1以上
});

const DEFAULT_SLOPE_PERCENT = 100; // 傾斜係数（%）。1以上

/**
 * 1つの会の精算。
 * @param {object} session
 * @param {number} session.start 会の開始時刻（分）
 * @param {number} session.end 会の終了時刻（分）
 * @param {number} session.bill 最終会計額（円）
 * @param {number|null} session.allYouCanDrinkMinutes 飲み放題時間（分）。なしは null
 * @param {string} session.organizerId 端数の受け取り先（通常は幹事）
 * @param {Array<{id:string, joinAt?:number, leaveAt?:number, slopePercent?:number, confirmedAmount?:number}>} session.participants
 *   confirmedAmount があれば確定済み（再計算しない）
 * @param {object} [settings]
 * @returns {{amounts: Record<string, number>, remainder: number, warnings: Array<{code:string, message:string, id?:string}>}}
 *   remainder：幹事がいない（在席0分を含む）ときの「会計額 − 全員の合計」（幹事がいれば 0）
 *   warnings の code：
 *     ZERO_STAY（在席0分のため0円。id 付き）
 *     NEGATIVE_DISTRIBUTABLE（配分対象額がマイナスのため確定していない人は0円）
 *     ZERO_DISTRIBUTABLE（配分対象額がちょうど0のため確定していない人は0円）
 *     ORGANIZER_ABSENT（幹事がいない、または在席0分）/ ORGANIZER_NEGATIVE
 */
export function calcSession(session, settings = DEFAULT_SETTINGS) {
  const s = normalizeSettings(settings);
  const { start, end, bill, allYouCanDrinkMinutes, organizerId, participants } = session;
  assertAYCDGiven(allYouCanDrinkMinutes);
  assertInt(start, 'start');
  assertInt(end, 'end');
  assertInt(bill, 'bill', 0);
  if (end <= start) throw new Error('会の終了時刻は開始時刻より後にしてください');
  validateParticipants(participants);

  const elapsed = end - start;
  const T = allYouCanDrinkMinutes == null
    ? elapsed
    : Math.min(assertInt(allYouCanDrinkMinutes, 'allYouCanDrinkMinutes', 1), elapsed);

  const organizer = participants.find((p) => p.id === organizerId);
  if (organizer && organizer.confirmedAmount != null) {
    throw new Error('端数の受け取り先は確定済みにできません');
  }
  // 在席0分の幹事は「その会にいない」と同じ扱い（0円にして配分から外し、端数は remainder で返す）
  const organizerPresent = organizer != null && presence(organizer, start, end) > 0;

  const confirmed = participants.filter((p) => p.confirmedAmount != null);
  const open = participants.filter((p) => p.confirmedAmount == null);
  const target = bill - sum(confirmed.map((p) => p.confirmedAmount)); // 配分対象額

  const warnings = [];
  const weights = open.map((p) => {
    const t = presence(p, start, end);
    if (t === 0) {
      warnings.push(zeroStayWarning(p.id));
    }
    return weight(t, T, p.slopePercent, s);
  });
  const totalWeight = sum(weights);
  const hasOpenOthers = open.some((p) => !(organizerPresent && p.id === organizerId));
  if (target < 0) {
    warnings.push(negativeDistributableWarning());
  } else if (target === 0 && hasOpenOthers) {
    warnings.push(zeroDistributableWarning());
  }

  const amounts = {};
  for (const p of confirmed) amounts[p.id] = p.confirmedAmount;
  open.forEach((p, i) => {
    if (organizerPresent && p.id === organizerId) return;
    amounts[p.id] = target <= 0 || weights[i] === 0 ? 0 : ceilShare(target, weights[i], totalWeight, s.roundUnit);
  });

  let remainder = 0;
  const othersSum = sum(Object.values(amounts));
  if (organizerPresent) {
    amounts[organizerId] = bill - othersSum;
    if (amounts[organizerId] < 0) {
      warnings.push({ code: 'ORGANIZER_NEGATIVE', message: '幹事の金額がマイナスです。端数の受け取り先を選び直してください' });
    }
  } else {
    remainder = bill - othersSum;
    warnings.push({ code: 'ORGANIZER_ABSENT', message: '幹事がこの会にいません（または在席0分です）。端数の受け取り先を選んでください' });
  }

  // 元の並び順で返す
  const ordered = {};
  for (const p of participants) ordered[p.id] = amounts[p.id];
  return { amounts: ordered, remainder, warnings };
}

/**
 * 現金のみの人が途中退出するときの、その場での確定額。
 * - 飲み放題あり：基準時間＝飲み放題時間。まだ在席中の他の人は
 *   「参加時刻から max(飲み放題の終わり（開始＋飲み放題時間）, now) までいる」とみなす
 * - 飲み放題なし：「今この会を締めたら」として計算（基準時間＝開始から now まで）
 * - 既に退出した人は実際の在席時間、既に確定済みの人は暫定会計額から差し引いて配分から外す
 * - 在席0分の人は配分から外す。退出する本人が0分、または配分対象額が0以下なら 0 円で、理由を warnings に入れる
 * @param {object} p
 * @param {number} p.start 会の開始時刻（分）
 * @param {number} p.now 退出時刻（分）
 * @param {number|null} p.allYouCanDrinkMinutes
 * @param {number} p.provisionalBill 暫定会計額（円）
 * @param {string} p.leaverId 退出する人の id
 * @param {Array} p.participants その会の参加者（calcSession と同じ形）
 * @param {object} [settings]
 * @returns {{amount: number, warnings: Array<{code:string, message:string, id?:string}>}}
 *   amount：丸め単位で切り上げた確定額（円）
 *   warnings の code：ZERO_STAY / NEGATIVE_DISTRIBUTABLE / ZERO_DISTRIBUTABLE
 */
export function calcProvisional(p, settings = DEFAULT_SETTINGS) {
  const s = normalizeSettings(settings);
  const { start, now, allYouCanDrinkMinutes, provisionalBill, leaverId, participants } = p;
  assertAYCDGiven(allYouCanDrinkMinutes);
  assertInt(start, 'start');
  assertInt(now, 'now');
  assertInt(provisionalBill, 'provisionalBill', 0);
  if (now <= start) throw new Error('退出時刻は会の開始より後にしてください');
  validateParticipants(participants);

  const leaver = participants.find((x) => x.id === leaverId);
  if (!leaver) throw new Error(`退出する人（${leaverId}）がこの会の参加者にいません`);
  if (leaver.confirmedAmount != null) throw new Error(`${leaverId} は既に確定済みです`);

  const hasAYCD = allYouCanDrinkMinutes != null;
  const T = hasAYCD ? assertInt(allYouCanDrinkMinutes, 'allYouCanDrinkMinutes', 1) : now - start;

  const others = participants.filter((x) => x.id !== leaverId);
  const target = provisionalBill - sum(others.filter((x) => x.confirmedAmount != null).map((x) => x.confirmedAmount));

  const warnings = [];
  const leaverStay = presence({ ...leaver, leaveAt: now }, start, now);
  if (leaverStay === 0) warnings.push(zeroStayWarning(leaverId));
  const leaverWeight = weight(leaverStay, T, leaver.slopePercent, s);

  // 在席中の人が「いるとみなす」終わりの時刻（飲み放題なしなら今）
  const assumedEnd = hasAYCD ? Math.max(start + T, now) : now;
  let totalWeight = leaverWeight;
  for (const x of others) {
    if (x.confirmedAmount != null) continue;
    const stillHere = x.leaveAt == null || x.leaveAt > now; // 同じ分に帰った人は「帰った人」
    const t = stillHere
      ? presence({ joinAt: x.joinAt }, start, assumedEnd)
      : presence(x, start, now);
    if (t === 0) warnings.push(zeroStayWarning(x.id));
    totalWeight += weight(t, T, x.slopePercent, s);
  }

  if (target < 0) warnings.push(negativeDistributableWarning());
  else if (target === 0) warnings.push(zeroDistributableWarning());

  const amount = leaverWeight === 0 || target <= 0 ? 0 : ceilShare(target, leaverWeight, totalWeight, s.roundUnit);
  return { amount, warnings };
}

/** 暫定会計額の初期値（コース単価 × その会の人数）。コース外の注文は画面で足す */
export function defaultProvisionalBill(coursePrice, headcount) {
  return assertInt(coursePrice, 'coursePrice', 0) * assertInt(headcount, 'headcount', 0);
}

/**
 * イベントの個人合計（会ごとに丸めた金額を足すだけ）。
 * @param {Array<{amounts: Record<string, number>}>} sessionResults
 */
export function sumEvent(sessionResults) {
  const totals = {};
  for (const r of sessionResults) {
    for (const [id, yen] of Object.entries(r.amounts)) {
      totals[id] = (totals[id] ?? 0) + yen;
    }
  }
  return totals;
}

// ---- 内部関数 ----

/** 在席時間（分、切り上げ前）。会の範囲 [start, end] で切り取る。0未満は0 */
function presence(p, start, end) {
  const from = Math.max(p.joinAt ?? start, start);
  const to = Math.min(p.leaveAt ?? end, end);
  return Math.max(to - from, 0);
}

/**
 * 重み（整数）。r ＝ clamp(t ÷ T, 最低負担率, 1) を「分母 T×100」の分子で表し、傾斜係数(%)を掛ける。
 * 全員の分母が共通なので、分子どうしの比がそのまま配分比になる。
 * 在席0分なら 0（最低負担率はかけない）。
 */
function weight(t, T, slopePercent, s) {
  if (t === 0) return 0;
  slopePercent ??= DEFAULT_SLOPE_PERCENT; // null も未指定として扱う（null × 数 ＝ 0 になるのを防ぐ）
  const step = s.stepMinutes;
  const tRounded = Math.ceil(t / step) * step; // t も step も整数なので誤差なし
  const rNum = Math.min(Math.max(tRounded * 100, s.minRatePercent * T), T * 100);
  return rNum * slopePercent;
}

/** target × w ÷ totalWeight を unit 円単位で切り上げる（target > 0 前提。BigInt で整数演算） */
function ceilShare(target, w, totalWeight, unit) {
  const num = BigInt(target) * BigInt(w);
  const den = BigInt(totalWeight) * BigInt(unit);
  let q = num / den;
  if (num % den !== 0n) q += 1n;
  return Number(q) * unit;
}

function sum(arr) {
  return arr.reduce((a, b) => a + b, 0);
}

function zeroStayWarning(id) {
  return { code: 'ZERO_STAY', id, message: `${id} の在席時間が0分のため、0円にして配分から外しました` };
}

function negativeDistributableWarning() {
  return { code: 'NEGATIVE_DISTRIBUTABLE', message: '確定済みの合計が会計額を超えています。確定していない人は0円にしました' };
}

function zeroDistributableWarning() {
  return { code: 'ZERO_DISTRIBUTABLE', message: '配分対象額（会計額 − 確定済みの合計）が0円のため、確定していない人は0円にしました' };
}

/** 飲み放題時間の書き忘れを防ぐ（なしは null を明示して渡す） */
function assertAYCDGiven(v) {
  if (v === undefined) throw new Error('allYouCanDrinkMinutes を指定してください（飲み放題なしは null）');
}

function normalizeSettings(settings) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  assertInt(s.stepMinutes, 'stepMinutes', 1, 60);
  assertInt(s.minRatePercent, 'minRatePercent', 0, 100);
  assertInt(s.roundUnit, 'roundUnit', 1);
  return s;
}

function validateParticipants(participants) {
  if (!Array.isArray(participants)) throw new Error('participants は配列で指定してください');
  const ids = new Set();
  for (const p of participants) {
    if (ids.has(p.id)) throw new Error(`参加者 id が重複しています：${p.id}`);
    ids.add(p.id);
    if (p.joinAt != null) assertInt(p.joinAt, 'joinAt');
    if (p.leaveAt != null) assertInt(p.leaveAt, 'leaveAt');
    if (p.slopePercent != null) assertInt(p.slopePercent, 'slopePercent', 1);
    if (p.confirmedAmount != null) assertInt(p.confirmedAmount, 'confirmedAmount', 0);
  }
}

function assertInt(v, name, min = -Infinity, max = Infinity) {
  if (!Number.isSafeInteger(v)) throw new Error(`${name} は整数で指定してください（値：${v}）`);
  if (v < min || v > max) throw new Error(`${name} が範囲外です（値：${v}、範囲：${min}〜${max}）`);
  return v;
}
