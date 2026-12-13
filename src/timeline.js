// 出来事ログ → 在席状況 の変換（純粋関数のみ。DOM・IndexedDB には依存しない）
//
// ログ1件の形：{ id, type, participantId, at, targetLogId?, amount? }
//   id    ：記録順の番号（IndexedDB の autoIncrement）。この順に処理する
//   type  ：join（参加）/ leave（退出）/ confirm（現金のみの人のその場精算。amount 円）
//           undo（targetLogId のログを取り消す）/ fix（targetLogId のログの時刻を at に直す）
//   at    ：出来事の時刻（Date.now() のミリ秒）
// MVP では、1人が1つの会に参加・退出するのは1回ずつ（再参加はしない）。

export const MS_PER_MINUTE = 60_000;

const DAY = 24 * 3600_000;
export const MAX_SESSION_HOURS = 12;

/**
 * 会の中の時刻（"HH:MM"）を、会の開始 startMs 以後で最初に来るその時刻（ミリ秒）にする。
 * 日付をまたぐ会（23:00 開始 → 00:30）も扱え、後日に修正しても日付がずれない。
 * 会の開始から12時間を超える（＝開始より前の時刻を入れた）場合や、now より後（未来）の場合はエラー。
 */
export function parseSessionTime(value, startMs, now = Date.now()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value ?? '');
  if (!m) throw new Error('時刻を入力してください');
  const d = new Date(startMs);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  let ms = d.getTime();
  if (ms < Math.floor(startMs / MS_PER_MINUTE) * MS_PER_MINUTE) ms += DAY;
  if (ms - startMs > MAX_SESSION_HOURS * 3600_000) throw new Error('会の開始より前の時刻は入力できません');
  if (ms > now) throw new Error('未来の時刻は入力できません');
  return ms;
}

/** ミリ秒の時刻を「会の開始からの分」に切り捨てて整数にする */
export function toMinutes(ms, startMs) {
  return Math.floor((ms - startMs) / MS_PER_MINUTE);
}

/**
 * ログから参加者ごとの在席状況を組み立てる。
 * @returns {Record<string, {joinAt:number, leaveAt:number|null, confirmedAmount:number|null,
 *   joinLogId:number, leaveLogId:number|null, confirmLogId:number|null}>}
 *   参加（取り消されていない join）がある人だけが入る
 */
export function buildPresence(logs) {
  const sorted = [...logs].sort((a, b) => a.id - b.id);

  // 取り消されたログ（undo 自体は取り消せない）
  const undone = new Set(sorted.filter((l) => l.type === 'undo').map((l) => l.targetLogId));

  // 時刻修正：取り消されていない最後の fix が効く
  const fixedAt = new Map();
  for (const l of sorted) {
    if (l.type === 'fix' && !undone.has(l.id)) fixedAt.set(l.targetLogId, l.at);
  }
  const timeOf = (l) => (fixedAt.has(l.id) ? fixedAt.get(l.id) : l.at);

  const presence = {};
  for (const l of sorted) {
    if (undone.has(l.id)) continue;
    const id = l.participantId;
    if (l.type === 'join') {
      if (presence[id]) continue; // MVP では再参加しない。2回目の参加は無視する（退出・確定を消さない）
      presence[id] = {
        joinAt: timeOf(l), leaveAt: null, confirmedAmount: null,
        joinLogId: l.id, leaveLogId: null, confirmLogId: null,
      };
    } else if (!presence[id]) {
      continue; // 参加していない人の退出・確定は無視する
    } else if (l.type === 'leave') {
      presence[id].leaveAt = timeOf(l);
      presence[id].leaveLogId = l.id;
    } else if (l.type === 'confirm') {
      // 確定は、取り消されていない退出のあとにあるときだけ有効（退出を取り消して再度退出した場合に古い確定を復活させない）
      if (presence[id].leaveLogId == null) continue;
      presence[id].confirmedAmount = l.amount;
      presence[id].confirmLogId = l.id;
    }
  }
  // 退出していない人の確定は無効（退出だけ取り消された場合など）
  for (const p of Object.values(presence)) {
    if (p.leaveAt == null) {
      p.confirmedAmount = null;
      p.confirmLogId = null;
    }
  }
  return presence;
}

/**
 * calc.js に渡す参加者の配列にする（時刻は会の開始からの分）。
 * @param presence buildPresence の結果
 * @param {string[]} order 参加者 id の並び順（イベントの参加者順）
 * @param {number} startMs 会の開始（ミリ秒）
 */
export function toCalcParticipants(presence, order, startMs) {
  const result = [];
  for (const id of order) {
    const p = presence[id];
    if (!p) continue;
    const item = { id, joinAt: toMinutes(p.joinAt, startMs) };
    if (p.leaveAt != null) item.leaveAt = toMinutes(p.leaveAt, startMs);
    if (p.confirmedAmount != null) item.confirmedAmount = p.confirmedAmount;
    result.push(item);
  }
  return result;
}

/** 会の終了時点で在席している人（退出していない人）の id。次の会の開始メンバーの初期値に使う */
export function membersAtEnd(presence, order) {
  return order.filter((id) => presence[id] && presence[id].leaveAt == null);
}

/**
 * まだ始まっていない会の設定画面で、メンバーのチェック欄に最初から付けておく人。
 *
 * @param {object} a
 * @param {string[]} a.order            参加者の id（表示順）。削除された人はここに無い
 * @param {string[]|null} a.planned     この会の予定メンバー（未設定は null）
 * @param {string[]|null} a.prevPlanned 1つ前の会（この会より番号が小さい会のうち最後のもの）の予定メンバー（未設定・会が無いときは null）
 * @param {object[]} a.startedPresences それまでに始まった会の buildPresence の結果（番号順）
 * @returns {{ids: string[], excluded: string[], unplanned: string[], absent: string[], source: 'planned'|'previousEnd'|'previousPlan'|'all'}}
 *   excluded ：予定メンバーのうち、それまでの会で途中退出し、直前に始まった会の終了時点にもいない人（チェックなし）
 *   unplanned：予定メンバーではないが、直前に始まった会の終了時点で在席していた人（チェックなし。画面で「予定外」と出す）
 *   absent   ：予定メンバーでチェックは付けたが、直前に始まった会の終了時点にいなかった人（途中退出の記録は無い。画面で注意を出す）
 */
export function defaultMembers({ order, planned, prevPlanned, startedPresences }) {
  const lastPresence = startedPresences.at(-1);
  const atLastEnd = new Set(lastPresence ? membersAtEnd(lastPresence, order) : []);
  if (planned != null) {
    // 外す人：それまでの会で途中退出（確定済みを含む）し、かつ直前の会の終了時点で在席していない人。
    // 途中で抜けても、あとの会に合流して最後までいた人は外さない。気づかれないまま請求しないための確認は、外した人の表示で行う
    const leftSomewhere = new Set(startedPresences.flatMap((p) => Object.keys(p).filter((id) => p[id].leaveAt != null)));
    const gone = (id) => leftSomewhere.has(id) && !atLastEnd.has(id);
    const plannedIds = order.filter((id) => planned.includes(id));
    return {
      ids: plannedIds.filter((id) => !gone(id)),
      excluded: plannedIds.filter(gone),
      unplanned: order.filter((id) => atLastEnd.has(id) && !planned.includes(id)),
      // 前の会に来なかった（退出の記録が無いので外さない）が、気づけるように知らせる
      absent: lastPresence ? plannedIds.filter((id) => !gone(id) && !atLastEnd.has(id)) : [],
      source: 'planned',
    };
  }
  // 予定が無く、前に始まった会がある（当日）：直前に始まった会の終了時点の在席者
  if (startedPresences.length > 0) {
    return { ids: [...atLastEnd], excluded: [], unplanned: [], absent: [], source: 'previousEnd' };
  }
  // 事前の準備：1つ前の会の予定メンバー。それも無ければ全員
  if (prevPlanned != null) {
    return { ids: order.filter((id) => prevPlanned.includes(id)), excluded: [], unplanned: [], absent: [], source: 'previousPlan' };
  }
  return { ids: [...order], excluded: [], unplanned: [], absent: [], source: 'all' };
}
