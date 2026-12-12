// 会の設定：店名、飲み放題の有無と時間、コース単価（飲み放題ありなら必須）、開始メンバー、開始時刻
import * as db from '../db.js';
import { buildPresence, membersAtEnd } from '../timeline.js';
import { esc, go, hhmm, readInt, parseTimeInput } from '../ui.js';

/** 開始メンバーの初期値：前の会の終了時点で在席していた人（前の会がなければ全員） */
function defaultMembers(session, sessions, participants, logs) {
  const order = participants.map((p) => p.id);
  const prev = sessions.filter((s) => s.number < session.number && s.startAt != null).at(-1);
  if (!prev) return order;
  return membersAtEnd(buildPresence(logs.filter((l) => l.sessionId === prev.id)), order);
}

export async function render(app, eventId, sessionId) {
  const data = await db.loadEvent(eventId);
  if (!data) throw new Error('イベントが見つかりません');
  const { participants, sessions, logs } = data;
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) throw new Error('会が見つかりません');

  const started = session.startAt != null;
  const isFirstSetup = !started && !session.shopName && session.allYouCanDrinkMinutes == null && session.coursePrice == null;
  const aycdOn = isFirstSetup ? session.number === 1 : session.allYouCanDrinkMinutes != null;
  const members = new Set(started
    ? Object.keys(buildPresence(logs.filter((l) => l.sessionId === sessionId)))
    : defaultMembers(session, sessions, participants, logs));

  app.innerHTML = `
    <p><a class="back" href="#/event/${esc(eventId)}">← イベント</a></p>
    <h1>${session.number}次会の設定</h1>
    <section class="card stack">
      <div><label for="shop">店名</label><input id="shop" type="text" value="${esc(session.shopName)}" autocomplete="off"></div>
      <label class="check"><input id="aycd" type="checkbox" ${aycdOn ? 'checked' : ''}> 飲み放題あり</label>
      <div id="aycd-fields" class="stack" ${aycdOn ? '' : 'hidden'}>
        <div><label for="aycd-min">飲み放題時間（分）</label>
          <input id="aycd-min" type="number" inputmode="numeric" min="1" step="1" value="${esc(session.allYouCanDrinkMinutes ?? 120)}"></div>
        <div><label for="course">コース単価（円・必須）</label>
          <input id="course" type="number" inputmode="numeric" min="1" step="1" value="${esc(session.coursePrice ?? '')}" placeholder="例：4000"></div>
      </div>
    </section>

    <h2>開始メンバー</h2>
    ${started
      ? `<p class="muted">開始済み（${hhmm(session.startAt)}）。途中参加はライブ記録の「＋途中参加」から追加します。</p>
         <p>${participants.filter((p) => members.has(p.id)).map((p) => esc(p.name)).join('、') || 'なし'}</p>`
      : `<p class="muted">${session.number > 1 ? '前の会の終了時点で在席していた人を選んでいます。' : ''}</p>
         <section class="card">
           ${participants.map((p) => `
             <label class="check"><input type="checkbox" class="member" value="${esc(p.id)}" ${members.has(p.id) ? 'checked' : ''}>
               ${esc(p.name)} ${p.payment === 'cash' ? '<span class="badge cash">現金のみ</span>' : ''}</label>`).join('')}
         </section>
         <h2>開始時刻</h2>
         <input id="start-time" type="time" value="${hhmm(Date.now())}" aria-label="開始時刻">
         <p class="muted">今より後の時刻は入力できません。</p>`}

    <p id="msg" class="error" hidden></p>
    ${started ? '' : '<p style="margin-top:32px"><button id="del" class="danger block">この会を削除</button></p>'}
    <div class="bottom-bar"><div class="inner">
      <button id="save" class="primary">${started ? '保存してライブ記録へ' : 'この会を開始'}</button>
    </div></div>
  `;

  const $ = (sel) => app.querySelector(sel);
  $('#aycd').addEventListener('change', (e) => { $('#aycd-fields').hidden = !e.target.checked; });

  const showError = (text) => {
    $('#msg').textContent = text;
    $('#msg').hidden = false;
    $('#msg').scrollIntoView({ block: 'center' });
  };

  $('#del')?.addEventListener('click', async () => {
    if (!confirm(`${session.number}次会を削除しますか？`)) return;
    await db.deleteSession(sessionId);
    go(`#/event/${eventId}`);
  });

  let saving = false; // 連打で参加ログが2件できないように
  $('#save').addEventListener('click', async () => {
    if (saving) return;
    const aycd = $('#aycd').checked;
    const minutes = aycd ? readInt($('#aycd-min')) : null;
    const course = aycd ? readInt($('#course')) : null;
    if (aycd && (minutes == null || minutes < 1)) return showError('飲み放題時間を1以上の整数で入力してください');
    if (aycd && (course == null || course < 1)) return showError('飲み放題ありの会では、コース単価を入力してください（その場精算の暫定会計額に使います）');

    const fields = {
      shopName: $('#shop').value.trim(),
      allYouCanDrinkMinutes: minutes,
      coursePrice: course,
    };

    if (!started) {
      const ids = [...app.querySelectorAll('.member:checked')].map((c) => c.value);
      if (ids.length === 0) return showError('開始メンバーを1人以上選んでください');
      let startAt;
      try {
        startAt = parseTimeInput($('#start-time').value);
      } catch (e) {
        return showError(e.message);
      }
      saving = true;
      await db.patchSession(sessionId, { ...fields, startAt });
      await db.addLogs(ids.map((pid) => ({ sessionId, eventId, type: 'join', participantId: pid, at: startAt })));
    } else {
      saving = true;
      await db.patchSession(sessionId, fields);
    }
    go(`#/event/${eventId}/session/${sessionId}/live`);
  });
}
