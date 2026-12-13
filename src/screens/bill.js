// 会計入力：会の終了時刻と最終会計額
// 飲み放題ありの会は「コース単価 × その会の人数 ＋ コース外の注文」を初期値にする（その場精算と同じ考え方）
import * as db from '../db.js';
import { buildPresence, parseSessionTime } from '../timeline.js';
import { defaultBillFor } from '../settle.js';
import { esc, go, hhmm, yen, readInt } from '../ui.js';

export async function render(app, eventId, sessionId) {
  const data = await db.loadEvent(eventId);
  if (!data) throw new Error('イベントが見つかりません');
  const { participants, sessions, logs } = data;
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) throw new Error('会が見つかりません');
  if (session.startAt == null) { go(`#/event/${eventId}/session/${sessionId}/setup`); return; }

  const presence = buildPresence(logs.filter((l) => l.sessionId === sessionId));
  const members = participants.filter((p) => presence[p.id]);
  const confirmed = members.filter((p) => presence[p.id].confirmedAmount != null);
  const confirmedSum = confirmed.reduce((a, p) => a + presence[p.id].confirmedAmount, 0);

  // 飲み放題ありの会：コース分（コース単価 × この会に参加した人数。途中参加・途中退出・確定済みの人を含む）
  const course = session.allYouCanDrinkMinutes != null && session.coursePrice != null
    ? { base: defaultBillFor(session, logs), price: session.coursePrice, count: members.length }
    : null;
  const initialBill = session.bill ?? course?.base ?? '';
  const initialExtra = course ? (session.bill != null ? session.bill - course.base : 0) : 0;

  app.innerHTML = `
    <p><a class="back" href="#/event/${esc(eventId)}/session/${esc(sessionId)}/live">← ライブ記録</a></p>
    <h1>${session.number}次会 ${esc(session.shopName)} の会計</h1>
    <section class="card stack">
      <div><label for="end">終了時刻（開始 ${hhmm(session.startAt)}）</label>
        <input id="end" type="time" value="${hhmm(session.endAt ?? Date.now())}"></div>
      ${course ? `
      <p>コース ${yen(course.price)} × ${course.count}人 = <strong>${yen(course.base)}</strong></p>
      <div><label for="extra">コース外の注文（円）</label>
        <input id="extra" type="number" inputmode="numeric" step="1" value="${esc(initialExtra)}"></div>` : ''}
      <div><label for="bill">最終会計額（円）</label>
        <input id="bill" type="number" inputmode="numeric" min="1" step="1" value="${esc(initialBill)}" placeholder="伝票の金額"></div>
      ${course ? '<p class="muted">コース外の注文を入れると最終会計額が変わります。割引などで伝票と違うときは、最終会計額を直接直してください（コース外の注文は差額になります）。</p>' : ''}
    </section>
    <h2>この会の参加者（${members.length}人）</h2>
    <ul class="list card">
      ${members.map((p) => {
        const st = presence[p.id];
        const note = st.confirmedAmount != null ? `確定 ${yen(st.confirmedAmount)}` : st.leaveAt != null ? `${hhmm(st.leaveAt)} 退出` : '最後まで';
        return `<li class="row"><span class="grow">${esc(p.name)}</span><span class="muted">${esc(note)}</span></li>`;
      }).join('')}
    </ul>
    ${confirmed.length ? `<p class="muted">確定済みの合計 ${yen(confirmedSum)}。残りを他の人で分けます。</p>` : ''}
    <p id="msg" class="error" hidden></p>
    <div class="bottom-bar"><div class="inner">
      <button id="save" class="primary">保存して精算結果へ</button>
    </div></div>
  `;

  const $ = (s) => app.querySelector(s);
  if (course) {
    // コース外の注文 ⇄ 最終会計額 をつなぐ（どちらを直しても、もう一方を合わせる）
    // コース外の注文は、最終会計額を直接直したときにマイナス（割引分）になることがあるので符号付きで読む
    const readSigned = (el) => (/^-?\d+$/.test(el.value.trim()) ? Number(el.value.trim()) : null);
    $('#extra').addEventListener('input', () => {
      const extra = readSigned($('#extra'));
      if (extra != null) $('#bill').value = String(course.base + extra);
    });
    $('#bill').addEventListener('input', () => {
      const bill = readInt($('#bill'));
      if (bill != null) $('#extra').value = String(bill - course.base);
    });
  }
  $('#save').addEventListener('click', async (ev) => {
    if (ev.currentTarget.disabled) return;
    const fail = (m) => { $('#msg').textContent = m; $('#msg').hidden = false; };
    let endAt;
    try {
      // 終了時刻を変えていなければ、保存済みの値をそのまま使う（後日に会計額だけ直す場合など）
      endAt = session.endAt != null && $('#end').value === hhmm(session.endAt)
        ? session.endAt
        : parseSessionTime($('#end').value, session.startAt);
    } catch (e) {
      return fail(e.message);
    }
    if (Math.floor((endAt - session.startAt) / 60000) < 1) return fail('終了時刻は開始から1分以上あとにしてください');
    const bill = readInt($('#bill'));
    if (bill == null || bill < 1) return fail('最終会計額を1以上の整数で入力してください');
    ev.currentTarget.disabled = true;
    await db.patchSession(sessionId, { endAt, bill });
    go(`#/event/${eventId}/result`);
  });
}
