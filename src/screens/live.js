// ライブ記録：タップ1回で退出を記録（確認ダイアログなし、「取り消す」を5秒表示）、長押しで時刻修正、
// 「＋途中参加」、「この会を終了 → 会計入力」。現金のみの人のタップは「その場精算」画面へ。
import * as db from '../db.js';
import { buildPresence, parseSessionTime } from '../timeline.js';
import { esc, go, hhmm, duration, toast, openSheet, closeSheet, keepScreenOn } from '../ui.js';

const LONG_PRESS_MS = 550;

/** タップと長押しを区別する */
function bindPress(el, onTap, onLong) {
  let timer = null;
  let long = false;
  let sx = 0;
  let sy = 0;
  el.addEventListener('pointerdown', (e) => {
    long = false;
    sx = e.clientX;
    sy = e.clientY;
    timer = setTimeout(() => { long = true; onLong(); }, LONG_PRESS_MS);
  });
  el.addEventListener('pointermove', (e) => {
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) clearTimeout(timer);
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, () => clearTimeout(timer));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    if (long) { e.preventDefault(); return; }
    onTap();
  });
}

export async function render(app, eventId, sessionId) {
  let releaseWakeLock = () => {};
  let clockTimer = null;
  let busy = false; // 連続タップで二重に記録しないため
  let disposed = false; // 画面を離れたあとは描き直さない

  async function draw() {
    if (disposed) return;
    const data = await db.loadEvent(eventId);
    if (disposed) return;
    if (!data) throw new Error('イベントが見つかりません');
    const { participants, sessions, logs } = data;
    const session = sessions.find((s) => s.id === sessionId);
    if (!session) throw new Error('会が見つかりません');
    if (session.startAt == null) { go(`#/event/${eventId}/session/${sessionId}/setup`); return; }

    const sessionLogs = logs.filter((l) => l.sessionId === sessionId);
    const presence = buildPresence(sessionLogs);
    const members = participants.filter((p) => presence[p.id]);
    const others = participants.filter((p) => !presence[p.id]);
    const ended = session.endAt != null;
    const presentCount = members.filter((p) => presence[p.id].leaveAt == null).length;

    const headInfo = () => {
      const now = Date.now();
      const elapsed = Math.max(0, Math.floor((now - session.startAt) / 60000));
      let aycd = '';
      if (session.allYouCanDrinkMinutes != null) {
        const rest = session.allYouCanDrinkMinutes - elapsed;
        aycd = rest > 0 ? `飲み放題 残り${duration(rest)}` : '飲み放題 終了';
      }
      return `<span class="clock num">${hhmm(now)}</span>
        <span class="muted">開始 ${hhmm(session.startAt)}・経過 ${duration(elapsed)}${aycd ? `・${aycd}` : ''}</span>`;
    };

    app.innerHTML = `
      <p><a class="back" href="#/event/${esc(eventId)}">← イベント</a></p>
      <h1>${session.number}次会 ${esc(session.shopName)}</h1>
      <div class="live-head" id="head">${headInfo()}</div>
      <p class="muted">在席 ${presentCount}人／${members.length}人。タップで退出、長押しで時刻修正。</p>
      ${ended ? `<p class="warn">この会は ${hhmm(session.endAt)} に終了しています。時刻の修正は長押しでできます。</p>` : ''}
      <div class="tiles">
        ${members.map((p) => {
          const st = presence[p.id];
          const left = st.leaveAt != null;
          let sub;
          if (st.confirmedAmount != null) sub = `${hhmm(st.leaveAt)} 退出・確定 ${st.confirmedAmount.toLocaleString('ja-JP')}円`;
          else if (left) sub = `${hhmm(st.leaveAt)} 退出`;
          else if (st.joinAt > session.startAt) sub = `${hhmm(st.joinAt)} から参加`;
          else sub = '在席';
          return `<button class="tile ${left ? 'left' : ''} ${p.payment === 'cash' ? 'cash' : ''}" data-pid="${esc(p.id)}">
            <span>${esc(p.name)}</span>
            <span class="sub">${esc(sub)}${p.payment === 'cash' ? '・現金のみ' : ''}</span>
          </button>`;
        }).join('')}
      </div>
      <div class="bottom-bar"><div class="inner">
        <button id="join">＋途中参加</button>
        <a class="button primary" href="#/event/${esc(eventId)}/session/${esc(sessionId)}/bill">この会を終了 → 会計入力</a>
      </div></div>
    `;

    clearInterval(clockTimer);
    clockTimer = setInterval(() => {
      const head = app.querySelector('#head');
      if (head) head.innerHTML = headInfo();
    }, 15_000);

    // ---- タイル ----
    for (const el of app.querySelectorAll('.tile')) {
      const p = participants.find((x) => x.id === el.dataset.pid);
      bindPress(el, () => onTap(p, presence[p.id], ended), () => openEditor(p, presence[p.id], session));
    }

    app.querySelector('#join').addEventListener('click', () => openJoin(others));
  }

  async function onTap(p, st, ended) {
    if (busy) return;
    if (st.leaveAt != null) { toast('退出済みです。長押しで時刻を修正できます'); return; }
    if (ended) { toast('この会は終了しています。長押しで時刻を修正できます'); return; }
    if (p.payment === 'cash') { go(`#/event/${eventId}/session/${sessionId}/cash/${p.id}`); return; }
    busy = true;
    try {
      const now = Date.now();
      const saved = await db.addLog({ sessionId, eventId, type: 'leave', participantId: p.id, at: now });
      await draw();
      toast(`${p.name} ${hhmm(now)} 退出`, {
        label: '取り消す',
        onClick: async () => {
          await db.addLog({ sessionId, eventId, type: 'undo', participantId: p.id, at: Date.now(), targetLogId: saved.id });
          await draw();
        },
      });
    } finally {
      busy = false;
    }
  }

  /** 長押し：参加・退出の時刻修正、退出・確定・参加の取り消し */
  function openEditor(p, st, session) {
    const left = st.leaveAt != null;
    const confirmed = st.confirmedAmount != null;
    const { el, close } = openSheet(`
      <h2 style="margin-top:0">${esc(p.name)}</h2>
      <div class="stack">
        <div><label for="t-join">参加時刻</label>
          <div class="row"><input id="t-join" class="grow" type="time" value="${hhmm(st.joinAt)}"><button id="s-join">修正</button></div></div>
        ${left ? `<div><label for="t-leave">退出時刻</label>
          <div class="row"><input id="t-leave" class="grow" type="time" value="${hhmm(st.leaveAt)}"><button id="s-leave">修正</button></div>
          ${confirmed ? '<p class="muted">確定済みの金額は、時刻を直しても変わりません。</p>' : ''}</div>` : ''}
        <p class="muted">今より後の時刻、会の開始より前の時刻は入力できません。</p>
        <p id="e-msg" class="error" hidden></p>
        ${confirmed ? `<button id="u-confirm" class="block">確定（${st.confirmedAmount.toLocaleString('ja-JP')}円）を取り消してPayPay扱いに戻す</button>` : ''}
        ${left ? '<button id="u-leave" class="block">退出を取り消す（在席に戻す）</button>' : ''}
        <button id="u-join" class="danger block">この会への参加を取り消す</button>
        <button id="close" class="block">閉じる</button>
      </div>
    `);
    const $ = (s) => el.querySelector(s);
    const fail = (msg) => { $('#e-msg').textContent = msg; $('#e-msg').hidden = false; };
    const write = async (logs) => { await db.addLogs(logs); close(); await draw(); };
    const base = { sessionId, eventId, participantId: p.id };

    $('#close').addEventListener('click', close);
    $('#s-join').addEventListener('click', async () => {
      try {
        const at = parseSessionTime($('#t-join').value, session.startAt);
        if (left && at > st.leaveAt) return fail('参加時刻は退出時刻より前にしてください');
        await write([{ ...base, type: 'fix', at, targetLogId: st.joinLogId }]);
      } catch (e) { fail(e.message); }
    });
    $('#s-leave')?.addEventListener('click', async () => {
      try {
        const at = parseSessionTime($('#t-leave').value, session.startAt);
        if (at < st.joinAt) return fail('退出時刻は参加時刻より後にしてください');
        await write([{ ...base, type: 'fix', at, targetLogId: st.leaveLogId }]);
      } catch (e) { fail(e.message); }
    });
    $('#u-confirm')?.addEventListener('click', () =>
      write([{ ...base, type: 'undo', at: Date.now(), targetLogId: st.confirmLogId }]));
    $('#u-leave')?.addEventListener('click', () => {
      // 確定済みなら確定も一緒に取り消す
      const undo = [{ ...base, type: 'undo', at: Date.now(), targetLogId: st.leaveLogId }];
      if (confirmed) undo.push({ ...base, type: 'undo', at: Date.now(), targetLogId: st.confirmLogId });
      write(undo);
    });
    $('#u-join').addEventListener('click', () => {
      if (!confirm(`${p.name} をこの会にいなかったことにしますか？`)) return;
      const undo = [{ ...base, type: 'undo', at: Date.now(), targetLogId: st.joinLogId }];
      if (left) undo.push({ ...base, type: 'undo', at: Date.now(), targetLogId: st.leaveLogId });
      if (confirmed) undo.push({ ...base, type: 'undo', at: Date.now(), targetLogId: st.confirmLogId });
      write(undo);
    });
  }

  /** 途中参加：イベントの参加者から選ぶか、新しい人を追加する */
  function openJoin(others) {
    const { el, close } = openSheet(`
      <h2 style="margin-top:0">途中参加（${hhmm(Date.now())}）</h2>
      ${others.length ? `<div class="stack">${others.map((p) => `
        <button class="block j-pick" data-pid="${esc(p.id)}">${esc(p.name)}${p.payment === 'cash' ? '（現金のみ）' : ''}</button>`).join('')}</div>`
        : '<p class="muted">登録済みの人は全員この会にいます。</p>'}
      <h2>新しい人</h2>
      <div class="stack">
        <input id="j-name" type="text" placeholder="名前（例：Eさん）" autocomplete="off">
        <div class="seg" role="group" aria-label="支払方法">
          <button class="j-pay" data-pay="paypay" aria-pressed="true">PayPay可</button>
          <button class="j-pay" data-pay="cash" aria-pressed="false">現金のみ</button>
        </div>
        <button id="j-add" class="primary block">追加して参加</button>
        <button id="close" class="block">閉じる</button>
      </div>
    `);
    let payment = 'paypay';
    for (const b of el.querySelectorAll('.j-pay')) {
      b.addEventListener('click', () => {
        payment = b.dataset.pay;
        for (const x of el.querySelectorAll('.j-pay')) x.setAttribute('aria-pressed', String(x === b));
      });
    }
    let joining = false;
    const join = async (p) => {
      if (joining) return; // 連打で参加ログが2件できないように
      joining = true;
      const now = Date.now();
      const saved = await db.addLog({ sessionId, eventId, type: 'join', participantId: p.id, at: now });
      close();
      await draw();
      toast(`${p.name} ${hhmm(now)} 途中参加`, {
        label: '取り消す',
        onClick: async () => {
          await db.addLog({ sessionId, eventId, type: 'undo', participantId: p.id, at: Date.now(), targetLogId: saved.id });
          await draw();
        },
      });
    };
    for (const b of el.querySelectorAll('.j-pick')) {
      b.addEventListener('click', () => join(others.find((p) => p.id === b.dataset.pid)));
    }
    el.querySelector('#j-add').addEventListener('click', async () => {
      const name = el.querySelector('#j-name').value.trim();
      if (!name || joining) return;
      joining = true;
      const data = await db.loadEvent(eventId);
      if (data.participants.some((p) => p.name === name)) {
        joining = false;
        toast(`${name} はすでに登録されています。上の一覧から選んでください`);
        return;
      }
      const order = data.participants.length ? Math.max(...data.participants.map((p) => p.order)) + 1 : 0;
      const p = await db.addParticipant({ eventId, name, payment, order });
      joining = false;
      await join(p);
    });
    el.querySelector('#close').addEventListener('click', close);
  }

  await draw();
  releaseWakeLock = keepScreenOn(); // draw() が失敗したときに Wake Lock が残らないよう、描画のあとで取る
  return () => {
    disposed = true;
    clearInterval(clockTimer);
    releaseWakeLock();
    closeSheet();
  };
}
