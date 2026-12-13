// IndexedDB での保存（端末内のみ。サーバーには送らない）
//
// ストア（表）
//   events       ：{ id, name, date, organizerId, createdAt }
//   participants ：{ id, eventId, name, payment: 'paypay'|'cash', order }      index: eventId
//   sessions     ：{ id, eventId, number, shopName, allYouCanDrinkMinutes, coursePrice,
//                    startAt, endAt, bill, receiverId }                          index: eventId
//   logs         ：{ id(自動採番), sessionId, eventId, type, participantId, at, recordedAt,
//                    targetLogId?, amount? }                                     index: sessionId, eventId
//   collections  ：{ eventId, participantId, paid, method, paidAt }              key: [eventId, participantId]
//
// スキーマを変えるときは DB_VERSION を1つ上げ、upgrade() に「oldVersion < 新番号」の処理を足す。

export const DB_NAME = 'nomikai';
export const DB_VERSION = 2;

let dbPromise = null;

function upgrade(db, oldVersion, transaction) { // transaction は今後のデータ移行（既存レコードの書き換え）用
  if (oldVersion < 1) {
    db.createObjectStore('events', { keyPath: 'id' });
    db.createObjectStore('participants', { keyPath: 'id' }).createIndex('eventId', 'eventId');
    db.createObjectStore('sessions', { keyPath: 'id' }).createIndex('eventId', 'eventId');
    const logs = db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
    logs.createIndex('sessionId', 'sessionId');
    logs.createIndex('eventId', 'eventId');
    db.createObjectStore('collections', { keyPath: ['eventId', 'participantId'] });
  }
  if (oldVersion >= 1 && oldVersion < 2) {
    // 版2：会に予定メンバー（plannedMemberIds）を足す。既存の会は「未設定（null）」にするだけで、他は変えない
    const req = transaction.objectStore('sessions').openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      if (cur.value.plannedMemberIds === undefined) cur.update({ ...cur.value, plannedMemberIds: null });
      cur.continue();
    };
  }
}

export function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion, req.transaction);
      req.onsuccess = () => {
        const db = req.result;
        // 新しい版のアプリが別タブで開かれたら閉じて、更新を妨げない
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('別のタブでこのアプリが開いています。閉じてから再読み込みしてください'));
    });
    dbPromise.catch(() => { dbPromise = null; }); // 失敗したら次回また開き直す
  }
  return dbPromise;
}

/** IDBRequest を Promise にする */
function done(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * 1つのトランザクションで fn を実行し、書き込みが終わるまで待つ。
 * 注意：fn の中で await してよいのは IndexedDB のリクエスト（done()）だけ。
 * fetch や setTimeout などを await するとトランザクションが閉じてエラーになる。
 */
async function tx(storeNames, mode, fn) {
  const db = await openDB();
  const t = db.transaction(storeNames, mode);
  // 完了の待ち受けは fn より先に仕掛ける（取りこぼさないため）
  const completed = new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = (e) => reject(e.target.error ?? t.error);
    t.onabort = () => reject(t.error ?? new Error('保存が中断されました'));
  });
  const stores = Object.fromEntries([].concat(storeNames).map((n) => [n, t.objectStore(n)]));
  let result;
  try {
    result = await fn(stores);
  } catch (e) {
    // JS の例外では自動で取り消されないので、途中までの書き込みを捨てる
    completed.catch(() => {});
    try { t.abort(); } catch { /* すでに終わっている */ }
    throw e;
  }
  await completed;
  return result;
}

const newId = () => crypto.randomUUID();

// ---- 読み込み ----

export async function listEvents() {
  const events = await tx('events', 'readonly', (s) => done(s.events.getAll()));
  return events.sort((a, b) => b.createdAt - a.createdAt);
}

/** イベント1件に関係するデータをまとめて読む */
export async function loadEvent(eventId) {
  const names = ['events', 'participants', 'sessions', 'logs', 'collections'];
  return tx(names, 'readonly', async (s) => {
    const [event, participants, sessions, logs, collections] = await Promise.all([
      done(s.events.get(eventId)),
      done(s.participants.index('eventId').getAll(eventId)),
      done(s.sessions.index('eventId').getAll(eventId)),
      done(s.logs.index('eventId').getAll(eventId)),
      done(s.collections.getAll(IDBKeyRange.bound([eventId, ''], [eventId, '￿']))),
    ]);
    if (!event) return null;
    participants.sort((a, b) => a.order - b.order);
    sessions.sort((a, b) => a.number - b.number);
    logs.sort((a, b) => a.id - b.id);
    return { event, participants, sessions, logs, collections };
  });
}

// ---- 書き込み ----

export async function createEvent({ name, date }) {
  const event = { id: newId(), name, date, organizerId: null, createdAt: Date.now() };
  await tx('events', 'readwrite', (s) => done(s.events.put(event)));
  return event;
}

/**
 * 保存されている最新の値を読み直し、fields だけを書き換える。
 * 画面が持っている古いオブジェクトで丸ごと上書きして、直前の変更を消さないため。
 */
async function patch(storeName, id, fields) {
  return tx(storeName, 'readwrite', async (s) => {
    const cur = await done(s[storeName].get(id));
    if (!cur) throw new Error('保存先が見つかりません（削除された可能性があります）');
    const next = { ...cur, ...fields };
    await done(s[storeName].put(next));
    return next;
  });
}

export const patchEvent = (id, fields) => patch('events', id, fields);
export const patchParticipant = (id, fields) => patch('participants', id, fields);
export const patchSession = (id, fields) => patch('sessions', id, fields);

export async function updateEvent(event) {
  await tx('events', 'readwrite', (s) => done(s.events.put(event)));
}

/** イベントと、それに関係するデータをすべて消す */
export async function deleteEvent(eventId) {
  const names = ['events', 'participants', 'sessions', 'logs', 'collections'];
  await tx(names, 'readwrite', async (s) => {
    for (const store of ['participants', 'sessions', 'logs']) {
      const keys = await done(s[store].index('eventId').getAllKeys(eventId));
      for (const k of keys) s[store].delete(k);
    }
    s.collections.delete(IDBKeyRange.bound([eventId, ''], [eventId, '￿']));
    s.events.delete(eventId);
  });
}

export async function addParticipant({ eventId, name, payment = 'paypay', order }) {
  const p = { id: newId(), eventId, name, payment, order };
  await tx('participants', 'readwrite', (s) => done(s.participants.put(p)));
  return p;
}

export async function updateParticipant(p) {
  await tx('participants', 'readwrite', (s) => done(s.participants.put(p)));
}

/** 参加者を消す（どの会のログにも出てこない人だけ。画面側で確認してから呼ぶ） */
export async function deleteParticipant(id) {
  await tx('participants', 'readwrite', (s) => done(s.participants.delete(id)));
}

export async function createSession(fields) {
  const session = {
    id: newId(), shopName: '', allYouCanDrinkMinutes: null, coursePrice: null,
    startAt: null, endAt: null, bill: null, receiverId: null,
    plannedMemberIds: null, // 予定メンバー（準備中の会で保存する）。未設定は null
    ...fields,
  };
  await tx('sessions', 'readwrite', (s) => done(s.sessions.put(session)));
  return session;
}

export async function updateSession(session) {
  await tx('sessions', 'readwrite', (s) => done(s.sessions.put(session)));
}

/** 会を消す（その会のログも消す） */
export async function deleteSession(sessionId) {
  await tx(['sessions', 'logs'], 'readwrite', async (s) => {
    const keys = await done(s.logs.index('sessionId').getAllKeys(sessionId));
    for (const k of keys) s.logs.delete(k);
    s.sessions.delete(sessionId);
  });
}

/**
 * ログを追加する。recordedAt（記録した時刻）は自動で入る。
 * @returns {Promise<object>} id の入ったログ
 */
const LOG_TYPES = ['join', 'leave', 'confirm', 'undo', 'fix'];

/** ログの形を確かめる（eventId・sessionId がないと読み込みにも削除にも出てこなくなるため） */
function validateLog(l) {
  const bad = (why) => new Error(`ログの形が不正です（${why}）：${JSON.stringify(l)}`);
  if (!l.eventId || !l.sessionId || !l.participantId) throw bad('eventId・sessionId・participantId が必要');
  if (!LOG_TYPES.includes(l.type)) throw bad('type が不明');
  if (!Number.isSafeInteger(l.at)) throw bad('at はミリ秒の整数');
  if ((l.type === 'undo' || l.type === 'fix') && l.targetLogId == null) throw bad('targetLogId が必要');
  if (l.type === 'confirm' && !(Number.isSafeInteger(l.amount) && l.amount >= 0)) throw bad('amount は0以上の整数');
}

export async function addLogs(logs) {
  logs.forEach(validateLog);
  const now = Date.now();
  return tx('logs', 'readwrite', async (s) => {
    const saved = [];
    for (const l of logs) {
      const item = { recordedAt: now, ...l };
      item.id = await done(s.logs.add(item));
      saved.push(item);
    }
    return saved;
  });
}

export async function addLog(log) {
  return (await addLogs([log]))[0];
}

export async function setCollection({ eventId, participantId, paid, method }) {
  const c = { eventId, participantId, paid, method, paidAt: paid ? Date.now() : null };
  await tx('collections', 'readwrite', (s) => done(s.collections.put(c)));
  return c;
}
