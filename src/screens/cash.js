// その場精算：現金のみの人が途中退出するとき、暫定額を計算して確定する
//   飲み放題あり：暫定会計額 ＝ コース単価 × その会の人数 ＋ コース外の注文（手入力）
//   飲み放題なし：今の会計額を手入力（「今この会を締めたら」で計算）
import * as db from '../db.js';
import { defaultBillFor, provisionalFor } from '../settle.js';
import { buildPresence } from '../timeline.js';
import { esc, go, hhmm, yen, readInt, setFlash, toast } from '../ui.js';

export async function render(app, eventId, sessionId, participantId) {
  const data = await db.loadEvent(eventId);
  if (!data) throw new Error('イベントが見つかりません');
  const { participants, sessions, logs } = data;
  const session = sessions.find((s) => s.id === sessionId);
  const person = participants.find((p) => p.id === participantId);
  if (!session || !person) throw new Error('会または参加者が見つかりません');

  const liveHash = `#/event/${eventId}/session/${sessionId}/live`;
  const st = buildPresence(logs.filter((l) => l.sessionId === sessionId))[participantId];
  if (!st || st.leaveAt != null) { go(liveHash); return; }

  const nowMs = Date.now(); // この画面を開いた時刻を退出時刻にする
  const aycd = session.allYouCanDrinkMinutes != null;
  const headcount = Object.keys(buildPresence(logs.filter((l) => l.sessionId === sessionId))).length;
  const base = aycd ? defaultBillFor(session, logs) : 0;

  app.innerHTML = `
    <p><a class="back" href="${esc(liveHash)}">← ライブ記録に戻る（記録しない）</a></p>
    <h1>${esc(person.name)} のその場精算</h1>
    <p>現金のみ・退出 <strong>${hhmm(nowMs)}</strong></p>
    <section class="card stack">
      ${aycd ? `
        <p>コース ${yen(session.coursePrice ?? 0)} × ${headcount}人 ＝ <strong>${yen(base)}</strong></p>
        <div><label for="extra">コース外の注文（円）</label>
          <input id="extra" type="number" inputmode="numeric" min="0" step="1" value="0"></div>
        <p class="muted">他の在席者は、飲み放題の終わり（延長中なら今）までいるとみなして計算します。</p>`
      : `
        <div><label for="now-bill">今の会計額（円・必須）</label>
          <input id="now-bill" type="number" inputmode="numeric" min="1" step="1" placeholder="伝票の金額"></div>
        <p class="muted">「今この会を締めたら」として計算します。</p>`}
    </section>
    <h2>その場で受け取る金額</h2>
    <p id="amount" class="clock num">—</p>
    <div id="msgs"></div>
    <div class="bottom-bar"><div class="inner">
      <a class="button" href="${esc(liveHash)}">やめる</a>
      <button id="ok" class="primary" disabled>確定して退出</button>
    </div></div>
  `;

  const $ = (s) => app.querySelector(s);
  let amount = null;

  function recalc() {
    amount = null;
    let bill;
    if (aycd) {
      const extra = readInt($('#extra'));
      bill = extra == null ? null : base + extra;
    } else {
      bill = readInt($('#now-bill'));
    }
    let msgs = '';
    if (bill == null || (!aycd && bill < 1)) {
      msgs = `<p class="warn">${aycd ? 'コース外の注文を0以上の整数で入力してください' : '今の会計額を入力してください'}</p>`;
    } else {
      const r = provisionalFor({ participants, session, logs, leaverId: participantId, nowMs, provisionalBill: bill });
      if (r.error) msgs = `<p class="error">${esc(r.error)}</p>`;
      else {
        amount = r.amount;
        msgs = r.messages.map((m) => `<p class="warn">${esc(m)}</p>`).join('');
      }
    }
    $('#amount').textContent = amount == null ? '—' : yen(amount);
    $('#msgs').innerHTML = msgs;
    $('#ok').disabled = amount == null;
    $('#ok').textContent = amount == null ? '確定して退出' : `${yen(amount)}で確定して退出`;
  }

  $(aycd ? '#extra' : '#now-bill').addEventListener('input', recalc);
  recalc();

  $('#ok').addEventListener('click', async () => {
    if (amount == null) return;
    $('#ok').disabled = true;
    const common = { sessionId, eventId, participantId, at: nowMs };
    let leave;
    let confirmLog;
    try {
      [leave, confirmLog] = await db.addLogs([
        { ...common, type: 'leave' },
        { ...common, type: 'confirm', amount },
      ]);
    } catch (e) {
      $('#ok').disabled = false; // 失敗したらもう一度押せるようにする
      throw e;
    }
    const confirmed = amount;
    setFlash(() => toast(`${person.name} ${yen(confirmed)}で確定`, {
      label: '取り消す',
      onClick: async () => {
        const undo = { sessionId, eventId, participantId, at: Date.now(), type: 'undo' };
        await db.addLogs([{ ...undo, targetLogId: confirmLog.id }, { ...undo, targetLogId: leave.id }]);
        window.dispatchEvent(new HashChangeEvent('hashchange')); // ライブ記録を描き直す
      },
    }));
    go(liveHash);
  });
}
