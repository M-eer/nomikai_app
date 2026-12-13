// ホーム：イベントの一覧と新規作成
import * as db from '../db.js';
import { esc, go } from '../ui.js';
import { getVersion } from '../pwa.js';

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function render(app) {
  const events = await db.listEvents();
  app.innerHTML = `
    <h1>飲み会精算</h1>
    <section class="card stack">
      <h2 style="margin-top:0">新しいイベント</h2>
      <div><label for="ev-name">名前</label><input id="ev-name" type="text" placeholder="例：忘年会" autocomplete="off"></div>
      <div><label for="ev-date">日付</label><input id="ev-date" type="date" value="${today()}"></div>
      <button id="ev-create" class="primary block">作成して参加者を登録</button>
    </section>
    <h2>イベント</h2>
    ${events.length === 0 ? '<p class="muted">まだありません</p>' : `
      <ul class="list card">
        ${events.map((e) => `
          <li><a class="row" href="#/event/${esc(e.id)}" style="text-decoration:none;color:inherit;min-height:48px">
            <span class="grow">${esc(e.name)}</span><span class="muted">${esc(e.date)}</span>
          </a></li>`).join('')}
      </ul>`}
    <p class="muted" id="app-version" style="margin-top:32px;text-align:center"></p>
  `;

  getVersion().then((v) => {
    const el = app.querySelector('#app-version');
    if (el) el.textContent = v == null ? 'オフライン保存：未設定' : `版 ${v}（オフラインでも使えます）`;
  });

  app.querySelector('#ev-create').addEventListener('click', async () => {
    const name = app.querySelector('#ev-name').value.trim() || '飲み会';
    const date = app.querySelector('#ev-date').value || today();
    const ev = await db.createEvent({ name, date });
    go(`#/event/${ev.id}`);
  });
}
