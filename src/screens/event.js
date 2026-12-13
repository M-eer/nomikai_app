// イベント設定：名前・日付、参加者（支払方法・幹事）、会の一覧
import * as db from '../db.js';
import { esc, go, yen, toast } from '../ui.js';

function sessionStatus(s, participants) {
  if (s.startAt == null) {
    const n = s.plannedMemberIds?.filter((id) => participants.some((p) => p.id === id)).length; // 削除した人は数えない
    return { label: n != null ? `準備中・予定${n}人` : '準備中', href: 'setup' };
  }
  if (s.endAt == null) return { label: '記録中', href: 'live' };
  if (s.bill == null) return { label: '会計待ち', href: 'bill' };
  return { label: `会計 ${yen(s.bill)}`, href: 'bill' };
}

export async function render(app, eventId) {
  async function draw() {
    const data = await db.loadEvent(eventId);
    if (!data) throw new Error('イベントが見つかりません');
    const { event, participants, sessions, logs } = data;
    const used = new Set(logs.map((l) => l.participantId));
    const typing = app.querySelector('#p-new')?.value ?? ''; // 描き直しで、入力途中の名前を消さない

    app.innerHTML = `
      <p><a class="back" href="#/">← ホーム</a></p>
      <h1>${esc(event.name)}</h1>
      <section class="card stack">
        <div><label for="ev-name">名前</label><input id="ev-name" type="text" value="${esc(event.name)}" autocomplete="off"></div>
        <div><label for="ev-date">日付</label><input id="ev-date" type="date" value="${esc(event.date)}"></div>
      </section>

      <h2>参加者（${participants.length}人）</h2>
      <section class="card">
        <ul class="list">
          ${participants.map((p) => `
            <li class="stack" data-pid="${esc(p.id)}">
              <div class="row">
                <input class="grow p-name" type="text" value="${esc(p.name)}" aria-label="名前" autocomplete="off">
                ${used.has(p.id) ? '' : '<button class="danger p-del" aria-label="削除">削除</button>'}
              </div>
              <div class="seg" role="group" aria-label="支払方法">
                <button class="p-pay" data-pay="paypay" aria-pressed="${p.payment === 'paypay'}">PayPay可</button>
                <button class="p-pay" data-pay="cash" aria-pressed="${p.payment === 'cash'}">現金のみ</button>
              </div>
            </li>`).join('')}
        </ul>
        <div class="row" style="margin-top:12px">
          <input id="p-new" class="grow" type="text" placeholder="名前（例：Aさん）" autocomplete="off">
          <button id="p-add" class="primary">追加</button>
        </div>
      </section>

      <h2>幹事（端数の受け取り先）</h2>
      <select id="organizer" aria-label="幹事">
        <option value="">（未設定）</option>
        ${participants.map((p) => `<option value="${esc(p.id)}" ${p.id === event.organizerId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select>

      <h2>会</h2>
      ${sessions.length === 0 ? '<p class="muted">まだありません</p>' : `
        <ul class="list card">
          ${sessions.map((s) => {
            const st = sessionStatus(s, participants);
            return `<li><a class="row" href="#/event/${esc(eventId)}/session/${esc(s.id)}/${st.href}" style="text-decoration:none;color:inherit;min-height:48px">
              <span class="grow">${s.number}次会 ${esc(s.shopName)}</span><span class="badge">${esc(st.label)}</span>
            </a></li>`;
          }).join('')}
        </ul>`}
      <p><button id="s-add" class="block" ${participants.length === 0 ? 'disabled' : ''}>＋ ${sessions.length + 1}次会を追加</button></p>
      <p><a class="button primary block" href="#/event/${esc(eventId)}/result">精算結果を見る</a></p>
      <p style="margin-top:32px"><button id="ev-del" class="danger block">このイベントを削除</button></p>
    `;

    // イベントの名前・日付
    app.querySelector('#ev-name').addEventListener('change', async (e) => {
      await db.patchEvent(eventId, { name: e.target.value.trim() || event.name });
      draw();
    });
    app.querySelector('#ev-date').addEventListener('change', async (e) => {
      await db.patchEvent(eventId, { date: e.target.value || event.date });
      draw();
    });

    // 参加者
    for (const li of app.querySelectorAll('[data-pid]')) {
      const p = participants.find((x) => x.id === li.dataset.pid);
      li.querySelector('.p-name').addEventListener('change', async (e) => {
        const name = e.target.value.trim();
        if (!name) { e.target.value = p.name; return; }
        await db.patchParticipant(p.id, { name });
        draw();
      });
      for (const b of li.querySelectorAll('.p-pay')) {
        b.addEventListener('click', async () => {
          await db.patchParticipant(p.id, { payment: b.dataset.pay });
          draw();
        });
      }
      li.querySelector('.p-del')?.addEventListener('click', async () => {
        if (!confirm(`${p.name} を削除しますか？`)) return;
        await db.deleteParticipant(p.id);
        if (event.organizerId === p.id) await db.patchEvent(eventId, { organizerId: null });
        draw();
      });
    }
    app.querySelector('#p-new').value = typing;
    let adding = false; // 保存中に次の追加が走らないように
    let addAgain = false; // 保存中に押された Enter は、保存のあとで処理する
    const add = async () => {
      if (adding) { addAgain = true; return; }
      const input = app.querySelector('#p-new');
      const name = input.value.trim();
      if (!name) return;
      if (participants.some((p) => p.name === name)) {
        toast(`${name} はすでにいます`);
        return;
      }
      adding = true;
      input.value = ''; // 先に空にして、保存中に打った文字が前の名前に混ざらないようにする
      const order = participants.length === 0 ? 0 : Math.max(...participants.map((p) => p.order)) + 1;
      await db.addParticipant({ eventId, name, payment: 'paypay', order });
      await draw(); // draw() でこのハンドラごと作り直される（adding も新しい変数になる）
      app.querySelector('#p-new').focus();
      if (addAgain) app.querySelector('#p-add').click();
    };
    app.querySelector('#p-add').addEventListener('click', add);
    app.querySelector('#p-new').addEventListener('keydown', (e) => {
      // 日本語入力の変換確定の Enter（isComposing）では追加しない
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) add();
    });

    app.querySelector('#organizer').addEventListener('change', async (e) => {
      await db.patchEvent(eventId, { organizerId: e.target.value || null });
      draw();
    });

    // 会
    app.querySelector('#s-add').addEventListener('click', async (ev) => {
      if (ev.currentTarget.disabled) return;
      ev.currentTarget.disabled = true; // 連打で同じ番号の会が2つできないように
      const number = sessions.length === 0 ? 1 : Math.max(...sessions.map((s) => s.number)) + 1;
      const s = await db.createSession({ eventId, number });
      go(`#/event/${eventId}/session/${s.id}/setup`);
    });

    app.querySelector('#ev-del').addEventListener('click', async () => {
      if (!confirm(`「${event.name}」と、その記録をすべて削除します。元に戻せません。よろしいですか？`)) return;
      await db.deleteEvent(eventId);
      go('#/');
    });
  }
  await draw();
}
