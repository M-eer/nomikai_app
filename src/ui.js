// 画面で共通に使う小さな関数（HTMLのエスケープ、表示の整形、トースト、ダイアログ、時刻入力）

/** HTML に埋め込む文字列をエスケープする（名前などの入力値は必ずこれを通す） */
export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function yen(n) {
  return `${n.toLocaleString('ja-JP')}円`;
}

/** ミリ秒 → "21:05" */
export function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 経過時間（分）→ "1時間05分" */
export function duration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}時間${String(m).padStart(2, '0')}分` : `${m}分`;
}

export function go(hash) {
  location.hash = hash;
}

/**
 * "HH:MM" の入力を、now 以前で一番近い時刻（ミリ秒）にする。
 * 今日のその時刻が未来なら前日として扱う（日付をまたぐ会のため）。
 * notBefore より前になる場合（＝未来の時刻を入れた、など）はエラー。
 */
export function parseTimeInput(value, { now = Date.now(), notBefore = now - 12 * 3600_000 } = {}) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value ?? '');
  if (!m) throw new Error('時刻を入力してください');
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  let ms = d.getTime();
  if (ms > now) ms -= 24 * 3600_000;
  if (ms < notBefore) {
    throw new Error('未来の時刻、または会の開始より前の時刻は入力できません');
  }
  return ms;
}

/** 整数の入力値を読む。空や整数でなければ null */
export function readInt(input) {
  const v = String(input.value ?? '').trim();
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

// 画面を切り替えた直後に1回だけ実行する処理（例：その場精算から戻ったときの「取り消す」トースト）
let flash = null;
export function setFlash(fn) { flash = fn; }
export function takeFlash() { const f = flash; flash = null; return f; }

let toastTimer = null;

/**
 * 画面下にメッセージを出す。action を渡すとボタン（例：取り消す）を付ける。
 * @param {string} text
 * @param {{label: string, onClick: Function}} [action]
 * @param {number} [ms] 表示時間（初期値5秒）
 */
export function toast(text, action, ms = 5000) {
  hideToast();
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="grow">${esc(text)}</span>${action ? `<button class="primary">${esc(action.label)}</button>` : ''}`;
  if (action) {
    el.querySelector('button').addEventListener('click', async () => {
      hideToast();
      await action.onClick();
    });
  }
  document.body.append(el);
  toastTimer = setTimeout(hideToast, ms);
}

export function hideToast() {
  clearTimeout(toastTimer);
  document.querySelector('.toast')?.remove();
}

/**
 * 下から出るダイアログ。html を表示し、閉じる関数を返す。
 * 背景をタップすると閉じる。
 */
export function openSheet(html) {
  closeSheet();
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  backdrop.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeSheet();
  });
  document.body.append(backdrop);
  return { el: backdrop.querySelector('.sheet'), close: closeSheet };
}

export function closeSheet() {
  document.querySelector('.sheet-backdrop')?.remove();
}

/**
 * 画面が消えないようにする（Screen Wake Lock）。解除する関数を返す。
 * 対応していない環境では何もしない。iPhone のホーム画面アプリでの動作は実機で確認する。
 */
export function keepScreenOn() {
  let lock = null;
  let active = true;
  const request = async () => {
    if (!active || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      const l = await navigator.wakeLock.request('screen');
      if (active) lock = l;
      else l.release().catch(() => {}); // 取得を待つ間に画面を離れていたらすぐ解除
    } catch {
      lock = null; // 省電力モードなどで失敗しても、記録には影響させない
    }
  };
  const onVisible = () => request();
  document.addEventListener('visibilitychange', onVisible);
  request();
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', onVisible);
    lock?.release().catch(() => {});
  };
}
