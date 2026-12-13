// 画面の切り替え（URL の # で決める）。1ページ構成、外部ライブラリなし。
//
//   #/                                   ホーム
//   #/event/:e                           イベント設定（参加者と支払方法、会の一覧）
//   #/event/:e/session/:s/setup          会の設定
//   #/event/:e/session/:s/live           ライブ記録
//   #/event/:e/session/:s/cash/:p        その場精算（現金のみの人の退出）
//   #/event/:e/session/:s/bill           会計入力
//   #/event/:e/result                    精算結果

import { esc, hideToast, closeSheet, takeFlash, toast } from './ui.js';
import * as home from './screens/home.js';
import * as eventScreen from './screens/event.js';
import * as setup from './screens/setup.js';
import * as live from './screens/live.js';
import * as cash from './screens/cash.js';
import * as bill from './screens/bill.js';
import * as result from './screens/result.js';
import { setupServiceWorker } from './pwa.js';

const routes = [
  [/^#?\/?$/, home],
  [/^#\/event\/([^/]+)$/, eventScreen],
  [/^#\/event\/([^/]+)\/session\/([^/]+)\/setup$/, setup],
  [/^#\/event\/([^/]+)\/session\/([^/]+)\/live$/, live],
  [/^#\/event\/([^/]+)\/session\/([^/]+)\/cash\/([^/]+)$/, cash],
  [/^#\/event\/([^/]+)\/session\/([^/]+)\/bill$/, bill],
  [/^#\/event\/([^/]+)\/result$/, result],
];

const app = document.getElementById('app');
let cleanup = null; // 画面を離れるときの後片付け（Wake Lock の解除、タイマーの停止など）
let generation = 0; // 何回目の画面切り替えか。古い画面の描画があとから上書きしないようにする
let shownGeneration = 0; // 描き終わった画面が何回目のものか

async function route() {
  const my = ++generation;
  cleanup?.();
  cleanup = null;
  hideToast();
  closeSheet();
  window.scrollTo(0, 0);

  const hash = location.hash || '#/';
  for (const [pattern, screen] of routes) {
    const m = pattern.exec(hash);
    if (!m) continue;
    try {
      const c = (await screen.render(app, ...m.slice(1).map(decodeURIComponent))) ?? null;
      if (my !== generation) {
        // 描画中に別の画面へ移った：この結果は捨てる。今の画面が先に描き終わっていたら上書きされたので描き直す
        c?.();
        if (shownGeneration === generation) route();
        return;
      }
      cleanup = c;
      shownGeneration = my;
      takeFlash()?.();
    } catch (e) {
      takeFlash(); // 予約されていたトーストは捨てる（別の画面で出さない）
      if (my !== generation) return;
      console.error(e);
      app.innerHTML = `<h1>エラー</h1><p class="error">${esc(e.message)}</p><p><a class="button" href="#/">ホームへ</a></p>`;
    }
    return;
  }
  app.innerHTML = '<h1>ページが見つかりません</h1><p><a class="button" href="#/">ホームへ</a></p>';
}

// 保存の失敗などを、黙って捨てずに画面に出す
window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
  toast(`保存または読み込みに失敗しました：${e.reason?.message ?? e.reason}`);
});

window.addEventListener('hashchange', route);
route();
setupServiceWorker();
