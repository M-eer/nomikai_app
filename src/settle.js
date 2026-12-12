// 保存データ（イベント・参加者・会・ログ）→ 計算 → 画面に出す日本語、の橋渡し。
// 純粋関数のみ（DOM・IndexedDB には依存しない）。
//
// データの形（db.js で保存するもの）
//   event       ：{ id, name, date, organizerId }
//   participant ：{ id, eventId, name, payment: 'paypay'|'cash', order }
//   session     ：{ id, eventId, number, shopName, allYouCanDrinkMinutes(null=なし), coursePrice,
//                   startAt(ms), endAt(ms|null), bill(円|null), receiverId(端数の受け取り先|null) }
//   log         ：{ id, sessionId, type, participantId, at(ms), targetLogId?, amount? }

import { calcSession, calcProvisional, defaultProvisionalBill, sumEvent } from './calc.js';
import { buildPresence, toCalcParticipants, toMinutes } from './timeline.js';

/** 参加者を並び順に並べた id の配列 */
function orderOf(participants) {
  return [...participants].sort((a, b) => a.order - b.order).map((p) => p.id);
}

function nameMap(participants) {
  return Object.fromEntries(participants.map((p) => [p.id, p.name]));
}

/** 警告コード → 画面に出す日本語 */
export function warningText(w, names, receiverId, organizerId) {
  const name = (id) => names[id] ?? id;
  switch (w.code) {
    case 'ZERO_STAY':
      return `${name(w.id)}：在席0分のため0円です（参加・退出時刻を確認してください）`;
    case 'NEGATIVE_DISTRIBUTABLE':
      return '確定済みの金額の合計が会計額を超えています。確定していない人は0円です（会計額か確定額を確認してください）';
    case 'ZERO_DISTRIBUTABLE':
      return '会計額から確定済みの金額を引くと0円のため、確定していない人は0円です';
    case 'ORGANIZER_ABSENT':
      return receiverId && receiverId !== organizerId
        ? `端数の受け取り先（${name(receiverId)}）がこの会にいない（在席0分・確定済みを含む）ため、受け取り先を選び直してください`
        : '幹事がこの会にいない（在席0分・確定済みを含む）ため、端数の受け取り先を選んでください';
    case 'ORGANIZER_NEGATIVE':
      return `端数の受け取り先（${name(receiverId)}）の金額がマイナスです。受け取り先を選び直してください`;
    default:
      return w.message ?? w.code;
  }
}

/**
 * 1つの会の精算結果。
 * @returns {{ session, status: 'ok'|'pending'|'error', result?, error?, messages: string[],
 *   needsReceiver: boolean, receiverCandidates: string[], receiverId: string }}
 */
export function settleSession({ event, participants, session, logs }) {
  const sessionLogs = logs.filter((l) => l.sessionId === session.id);
  const order = orderOf(participants);
  const names = nameMap(participants);
  const receiverId = session.receiverId ?? event.organizerId;
  const calcParticipants = toCalcParticipants(buildPresence(sessionLogs), order, session.startAt);
  const base = { session, messages: [], needsReceiver: false, receiverCandidates: [], receiverId };

  if (session.startAt == null || session.endAt == null || session.bill == null) return { ...base, status: 'pending' };

  // 受け取り先が確定済み（例：幹事が現金のみでその場精算した）なら「いない」と同じ扱いにして、選び直せるようにする
  const receiverConfirmed = calcParticipants.some((p) => p.id === receiverId && p.confirmedAmount != null);

  const end = toMinutes(session.endAt, session.startAt);
  let result;
  try {
    result = calcSession({
      start: 0, end, bill: session.bill,
      allYouCanDrinkMinutes: session.allYouCanDrinkMinutes ?? null,
      organizerId: receiverConfirmed ? null : receiverId,
      participants: calcParticipants,
    });
  } catch (e) {
    return { ...base, status: 'error', error: e.message };
  }

  const codes = result.warnings.map((w) => w.code);
  const needsReceiver = codes.includes('ORGANIZER_ABSENT') || codes.includes('ORGANIZER_NEGATIVE');
  // 受け取り先の候補：確定していない、在席1分以上の人
  const receiverCandidates = calcParticipants
    .filter((p) => p.confirmedAmount == null && Math.min(p.leaveAt ?? end, end) - Math.max(p.joinAt, 0) > 0)
    .map((p) => p.id);

  return {
    ...base,
    status: 'ok',
    result,
    messages: result.warnings.map((w) => warningText(w, names, receiverId, event.organizerId)),
    needsReceiver,
    receiverCandidates,
    confirmedIds: calcParticipants.filter((p) => p.confirmedAmount != null).map((p) => p.id),
  };
}

/**
 * イベント全体の精算。会は number 順に並べる。
 * 個人合計には「計算できて、端数の受け取り先も決まっている会」だけを足す
 * （受け取り先が未定の会を足すと、合計が会計額と合わなくなるため）。
 * @returns {{ sessions, totals, complete: boolean }} complete：すべての会がそろって合計が確定しているか
 */
export function settleEvent({ event, participants, sessions, logs }) {
  const sorted = [...sessions].sort((a, b) => a.number - b.number);
  const results = sorted.map((session) => settleSession({ event, participants, session, logs }));
  const settled = results.filter((r) => r.status === 'ok' && !r.needsReceiver);
  const totals = sumEvent(settled.map((r) => r.result));
  return { sessions: results, totals, complete: settled.length === results.length };
}

/** 暫定会計額の初期値（コース単価 × その会の人数）。人数は参加を取り消していない人 */
export function defaultBillFor(session, logs) {
  const sessionLogs = logs.filter((l) => l.sessionId === session.id);
  const headcount = Object.keys(buildPresence(sessionLogs)).length;
  return defaultProvisionalBill(session.coursePrice ?? 0, headcount);
}

/**
 * 現金のみの人のその場精算。
 * @returns {{amount?: number, messages: string[], error?: string}}
 */
export function provisionalFor({ participants, session, logs, leaverId, nowMs, provisionalBill }) {
  const sessionLogs = logs.filter((l) => l.sessionId === session.id);
  const names = nameMap(participants);
  if (session.startAt == null) return { messages: [], error: 'この会はまだ開始していません' };
  const calcParticipants = toCalcParticipants(buildPresence(sessionLogs), orderOf(participants), session.startAt);
  try {
    const r = calcProvisional({
      start: 0,
      now: toMinutes(nowMs, session.startAt),
      allYouCanDrinkMinutes: session.allYouCanDrinkMinutes ?? null,
      provisionalBill,
      leaverId,
      participants: calcParticipants,
    });
    return { amount: r.amount, messages: r.warnings.map((w) => warningText(w, names)) };
  } catch (e) {
    return { messages: [], error: e.message };
  }
}
