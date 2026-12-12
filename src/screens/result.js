// 精算結果：個人ごとの合計と集金チェック、会ごとの内訳、計算の警告、端数の受け取り先の選択
import * as db from '../db.js';
import { settleEvent } from '../settle.js';
import { esc, yen } from '../ui.js';

export async function render(app, eventId) {
  async function draw() {
    const data = await db.loadEvent(eventId);
    if (!data) throw new Error('イベントが見つかりません');
    const { event, participants, collections } = data;
    const names = Object.fromEntries(participants.map((p) => [p.id, p.name]));
    const r = settleEvent(data);
    const col = Object.fromEntries(collections.map((c) => [c.participantId, c]));

    const payers = participants.filter((p) => r.totals[p.id] != null);
    const grand = payers.reduce((a, p) => a + r.totals[p.id], 0);
    const paidSum = payers.filter((p) => col[p.id]?.paid).reduce((a, p) => a + r.totals[p.id], 0);
    const settledBills = r.sessions.filter((s) => s.status === 'ok' && !s.needsReceiver).reduce((a, s) => a + s.session.bill, 0);

    app.innerHTML = `
      <p><a class="back" href="#/event/${esc(eventId)}">← イベント</a></p>
      <h1>${esc(event.name)} の精算</h1>
      ${r.sessions.length === 0 ? '<p class="muted">まだ会がありません</p>' : ''}
      ${!r.complete && r.sessions.length ? '<p class="warn">未確定の会があります。下の「会ごとの内訳」を確認してください。合計は確定した会だけの金額です。</p>' : ''}

      <h2>個人ごとの合計と集金</h2>
      <section class="card">
        <table>
          <thead><tr><th>名前</th><th class="num">合計</th><th>支払い</th></tr></thead>
          <tbody>
            ${payers.map((p) => {
              const c = col[p.id];
              const method = c?.method ?? p.payment;
              return `<tr data-pid="${esc(p.id)}">
                <td>${esc(p.name)}${p.id === event.organizerId ? ' <span class="badge">幹事</span>' : ''}</td>
                <td class="num">${yen(r.totals[p.id])}</td>
                <td>
                  <label class="check"><input type="checkbox" class="c-paid" ${c?.paid ? 'checked' : ''}> 済</label>
                  <div class="seg" role="group" aria-label="支払方法" style="margin-top:4px">
                    <button class="c-method" data-method="paypay" aria-pressed="${method === 'paypay'}">PayPay</button>
                    <button class="c-method" data-method="cash" aria-pressed="${method === 'cash'}">現金</button>
                  </div>
                </td>
              </tr>`;
            }).join('')}
            <tr class="total-row"><td>合計</td><td class="num">${yen(grand)}</td><td class="muted">支払い済み ${yen(paidSum)}</td></tr>
          </tbody>
        </table>
        <p class="muted">確定した会の会計額の合計：${yen(settledBills)}${grand === settledBills ? '（一致）' : '（不一致・下の内訳を確認）'}</p>
      </section>

      <h2>会ごとの内訳</h2>
      ${r.sessions.map((s) => sessionCard(s, names, eventId, event.organizerId)).join('')}
    `;

    // 集金チェック
    for (const tr of app.querySelectorAll('tr[data-pid]')) {
      const pid = tr.dataset.pid;
      const p = participants.find((x) => x.id === pid);
      const current = () => ({ paid: col[pid]?.paid ?? false, method: col[pid]?.method ?? p.payment });
      tr.querySelector('.c-paid').addEventListener('change', async (e) => {
        await db.setCollection({ eventId, participantId: pid, ...current(), paid: e.target.checked });
        draw();
      });
      for (const b of tr.querySelectorAll('.c-method')) {
        b.addEventListener('click', async () => {
          await db.setCollection({ eventId, participantId: pid, ...current(), method: b.dataset.method });
          draw();
        });
      }
    }

    // 端数の受け取り先
    for (const sel of app.querySelectorAll('.receiver')) {
      sel.addEventListener('change', async () => {
        await db.patchSession(sel.dataset.sid, { receiverId: sel.value || null });
        draw();
      });
    }
    for (const b of app.querySelectorAll('.receiver-reset')) {
      b.addEventListener('click', async () => {
        await db.patchSession(b.dataset.sid, { receiverId: null });
        draw();
      });
    }
  }
  await draw();
}

function sessionCard(s, names, eventId, organizerId) {
  const { session } = s;
  const title = `${session.number}次会 ${esc(session.shopName)}`;
  const base = `#/event/${esc(eventId)}/session/${esc(session.id)}`;

  if (s.status === 'pending') {
    const href = session.startAt == null ? `${base}/setup` : session.endAt == null ? `${base}/live` : `${base}/bill`;
    const label = session.startAt == null ? '未開始' : session.endAt == null ? '記録中' : '会計が未入力';
    return `<section class="card"><h2 style="margin-top:0">${title}</h2>
      <p class="muted">${label}</p><a class="button block" href="${href}">開く</a></section>`;
  }
  if (s.status === 'error') {
    return `<section class="card"><h2 style="margin-top:0">${title}</h2>
      <p class="error">計算できません：${esc(s.error)}</p><a class="button block" href="${base}/bill">会計入力を開く</a></section>`;
  }

  const { amounts, remainder } = s.result;
  const confirmedIds = new Set(s.confirmedIds); // 確定済みの人（金額の横に表示）
  const manual = session.receiverId != null && session.receiverId !== organizerId;

  return `<section class="card">
    <h2 style="margin-top:0">${title}</h2>
    <p class="muted">会計 ${yen(session.bill)}</p>
    <table><tbody>
      ${Object.entries(amounts).map(([id, a]) => `<tr>
        <td>${esc(names[id] ?? id)}
          ${id === s.receiverId && !s.needsReceiver ? ' <span class="badge">端数</span>' : ''}
          ${confirmedIds.has(id) ? ' <span class="badge cash">確定済み</span>' : ''}</td>
        <td class="num">${yen(a)}</td></tr>`).join('')}
      ${s.needsReceiver && remainder !== 0 ? `<tr><td class="muted">未割り当ての端数</td><td class="num">${yen(remainder)}</td></tr>` : ''}
    </tbody></table>
    ${s.messages.map((m) => `<p class="warn">${esc(m)}</p>`).join('')}
    ${s.needsReceiver ? (s.receiverCandidates.length
      ? `<label for="rcv-${esc(session.id)}">端数の受け取り先（確定済みの人は選べません）</label>
         <select id="rcv-${esc(session.id)}" class="receiver" data-sid="${esc(session.id)}">
           <option value="">選んでください</option>
           ${s.receiverCandidates.map((id) => `<option value="${esc(id)}">${esc(names[id] ?? id)}</option>`).join('')}
         </select>`
      : '<p class="error">端数を受け取れる人がいません（全員が確定済みか在席0分です）。会計額や時刻を確認してください。</p>') : ''}
    ${manual && !s.needsReceiver ? `<p class="muted">端数の受け取り先：${esc(names[session.receiverId] ?? '')}（手動で選択）</p>
      <button class="receiver-reset block" data-sid="${esc(session.id)}">幹事に戻す</button>` : ''}
    <div class="row" style="margin-top:12px"><a class="button grow" href="${base}/live">ライブ記録</a><a class="button grow" href="${base}/bill">会計入力</a></div>
  </section>`;
}
