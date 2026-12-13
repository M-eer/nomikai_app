// PWA：Service Worker の登録と、新しい版のお知らせ
import { esc } from './ui.js';

let userAskedUpdate = false; // 「更新」を押したときだけ再読み込みする（初回の登録では再読み込みしない）

export function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  // 保存したデータを、ブラウザが容量不足のときに消さないよう頼む（Safari が応じるとは限らない）
  navigator.storage?.persist?.().catch(() => {});

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (userAskedUpdate) location.reload();
  });

  // updateViaCache: 'none'：sw.js 自体の更新確認で、ブラウザの HTTP キャッシュを使わない
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    // インストール中の版を見張り、終わったら知らせる。
    // controller がある＝すでに古い版で動いている。初回のインストールでは知らせない
    const watch = (w) => w?.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(reg);
    });

    // すでに待機中の新しい版がある（前回開いたときに見つかった）
    if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg);
    // 登録が終わる前にインストールが始まっていた（updatefound を聞き逃した）
    watch(reg.installing);
    reg.addEventListener('updatefound', () => watch(reg.installing));

    // ホーム画面のアプリは開きっぱなしになりやすいので、前面に戻るたびに新しい版を確認する
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch((e) => console.error('Service Worker の登録に失敗しました', e));
}

function showUpdateBanner(reg) {
  if (document.querySelector('.update-banner')) return;
  const bar = document.createElement('div');
  bar.className = 'update-banner';
  bar.innerHTML = `<span class="grow">${esc('新しい版があります')}</span><button class="primary">更新</button>`;
  bar.querySelector('button').addEventListener('click', () => {
    userAskedUpdate = true;
    bar.querySelector('button').disabled = true;
    // 押した時点で待機している版に切り替える（お知らせのあとに、さらに新しい版が来ていることがある）
    reg.waiting?.postMessage('SKIP_WAITING');
    // 切り替わらなかったときの逃げ道：再読み込みすれば、待機中の版があれば改めて知らせが出る
    setTimeout(() => location.reload(), 3000);
  });
  document.body.prepend(bar);
}

/** いま動いている版の番号。Service Worker が無い・まだ動いていないときは null */
export function getVersion() {
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return Promise.resolve(null);
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => resolve(e.data);
    sw.postMessage('GET_VERSION', [ch.port2]);
    setTimeout(() => resolve(null), 1000);
  });
}
