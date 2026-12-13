// 会の設定：店名、飲み放題の有無と時間、コース単価（飲み放題ありなら開始時に必須）、メンバー、開始時刻
// まだ始まっていない会は「準備中」として保存でき（予定メンバーを含む）、当日は「この会を開始」を押すだけで始められる
import * as db from '../db.js';
import { buildPresence, defaultMembers } from '../timeline.js';
import { esc, go, hhmm, readInt, parseTimeInput, setFlash, toast } from '../ui.js';

/** チェック欄の初期値（考え方は timeline.js の defaultMembers を参照） */
function initialMembers(session, sessions, participants, logs) {
  const earlier = sessions.filter((s) => s.number < session.number);
  return defaultMembers({
    order: participants.map((p) => p.id),
    planned: session.plannedMemberIds ?? null,
    prevPlanned: earlier.at(-1)?.plannedMemberIds ?? null, // 手前にある最後の会（途中の会を削除して番号が欠けても見つける）
    startedPresences: earlier.filter((s) => s.startAt != null)
      .map((s) => buildPresence(logs.filter((l) => l.sessionId === s.id))),
  });
}

const SOURCE_TEXT = {
  planned: '予定メンバーを選んでいます。',
  previousEnd: '前の会の終了時点で在席していた人を選んでいます。',
  previousPlan: '1つ前の会の予定メンバーを選んでいます。',
  all: '',
};

export async function render(app, eventId, sessionId) {
  const data = await db.loadEvent(eventId);
  if (!data) throw new Error('イベントが見つかりません');
  const { participants, sessions, logs } = data;
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) throw new Error('会が見つかりません');

  const started = session.startAt != null;
  const isFirstSetup = !started && session.plannedMemberIds == null && !session.shopName
    && session.allYouCanDrinkMinutes == null && session.coursePrice == null; // 準備中として保存済みなら、保存した内容のまま出す
  const aycdOn = isFirstSetup ? session.number === 1 : session.allYouCanDrinkMinutes != null;
  const init = started ? null : initialMembers(session, sessions, participants, logs);
  const members = new Set(started
    ? Object.keys(buildPresence(logs.filter((l) => l.sessionId === sessionId)))
    : init.ids);
  const nameOf = (id) => participants.find((p) => p.id === id)?.name ?? '';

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

    <h2>${started ? '開始メンバー' : 'メンバー（予定・開始）'}</h2>
    ${started
      ? `<p class="muted">開始済み（${hhmm(session.startAt)}）。途中参加はライブ記録の「＋途中参加」から追加します。</p>
         <p>${participants.filter((p) => members.has(p.id)).map((p) => esc(p.name)).join('、') || 'なし'}</p>`
      : `<p class="muted">${SOURCE_TEXT[init.source]}</p>
         ${init.excluded.length ? `<p class="warn">途中退出した ${init.excluded.map((id) => esc(nameOf(id))).join('、')} を外しています（予定メンバーですが、途中退出したあと前の会の終わりにもいませんでした）。この会にも参加するならチェックしてください。</p>` : ''}
         ${init.absent.length ? `<p class="warn">予定メンバーの ${init.absent.map((id) => esc(nameOf(id))).join('、')} は前の会の終わりにいませんでした（チェックは付けたままです）。来ていなければチェックを外してください。</p>` : ''}
         ${init.unplanned.length ? `<p class="warn">予定外の ${init.unplanned.map((id) => esc(nameOf(id))).join('、')} が前の会の終わりにいました。この会にも参加するならチェックしてください。</p>` : ''}
         <section class="card">
           ${participants.map((p) => `
             <label class="check"><input type="checkbox" class="member" value="${esc(p.id)}" ${members.has(p.id) ? 'checked' : ''}>
               ${esc(p.name)} ${p.payment === 'cash' ? '<span class="badge cash">現金のみ</span>' : ''}
               ${init.absent.includes(p.id) ? '<span class="badge unplanned">前の会にいなかった予定メンバー</span>' : ''}
               ${init.unplanned.includes(p.id) ? '<span class="badge unplanned">予定外（前の会にいた人）</span>' : ''}</label>`).join('')}
         </section>
         <h2>開始時刻</h2>
         <input id="start-time" type="time" value="" aria-label="開始時刻">
         <p class="muted">空欄のままなら「この会を開始」を押した時刻にします。直すときだけ入力してください（今より後の時刻は入力できません）。</p>`}

    <p id="msg" class="error" hidden></p>
    ${started ? '' : '<p style="margin-top:32px"><button id="del" class="danger block">この会を削除</button></p>'}
    <div class="bottom-bar"><div class="inner">
      ${started ? '' : '<button id="prep">保存（準備中）</button>'}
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
  const checkedIds = () => [...app.querySelectorAll('.member:checked')].map((c) => c.value);

  // 準備中として保存：空欄があってもよい（コース単価が未定など）。開始時に確認する
  $('#prep')?.addEventListener('click', async () => {
    if (saving) return;
    const aycd = $('#aycd').checked;
    const minutes = aycd ? readInt($('#aycd-min')) : null;
    const course = aycd ? readInt($('#course')) : null;
    if (aycd && (minutes == null || minutes < 1)) return showError('飲み放題時間を1以上の整数で入力してください');
    if (aycd && course != null && course < 1) return showError('コース単価は1以上の整数で入力してください');
    saving = true;
    await db.patchSession(sessionId, {
      shopName: $('#shop').value.trim(),
      allYouCanDrinkMinutes: minutes,
      coursePrice: course,
      plannedMemberIds: checkedIds(),
    });
    setFlash(() => toast(`${session.number}次会を準備中として保存しました`)); // 画面を切り替えたあとに出す
    go(`#/event/${eventId}`);
  });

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
      const ids = checkedIds();
      if (ids.length === 0) return showError('開始メンバーを1人以上選んでください');
      let startAt;
      try {
        // 空欄なら押した時刻（分に切り捨て）。入力があればその時刻
        const v = $('#start-time').value;
        startAt = v ? parseTimeInput(v) : Math.floor(Date.now() / 60000) * 60000;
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
