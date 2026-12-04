// 端末内（IndexedDB）にデータを持ち、裏で Supabase と同期する
const DB_NAME = 'oboeru', DB_VER = 1;
let dbp;
function open() {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('decks', { keyPath: 'id' });
      d.createObjectStore('cards', { keyPath: 'id' });
      d.createObjectStore('images');
      d.createObjectStore('meta');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const idb = {
  all: s => tx(s, 'readonly', st => st.getAll()),
  get: (s, k) => tx(s, 'readonly', st => st.get(k)),
  put: (s, v, k) => tx(s, 'readwrite', st => { k === undefined ? st.put(v) : st.put(v, k); }),
  putMany: (s, vs) => tx(s, 'readwrite', st => { for (const v of vs) st.put(v); }),
  del: (s, k) => tx(s, 'readwrite', st => { st.delete(k); }),
  clear: s => tx(s, 'readwrite', st => { st.clear(); }),
};

const SERVER_FIELDS = {
  decks: ['id', 'user_id', 'name', 'deleted', 'updated_at'],
  cards: ['id', 'user_id', 'deck_id', 'front', 'back', 'note', 'image_path', 'state', 'due', 'stability', 'difficulty', 'reps', 'lapses', 'last_review', 'created_at', 'deleted', 'updated_at'],
};
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k] ?? null]));

export function createStore(sb, onChange, onStatus) {
  const decks = new Map(), cards = new Map();
  const urlCache = new Map();
  let uid = null, pushTimer = null, syncing = null, again = false;

  async function load(userId) {
    uid = userId;
    const owner = await idb.get('meta', 'owner');
    if (owner && owner !== uid) await wipe();
    await idb.put('meta', uid, 'owner');
    for (const d of await idb.all('decks')) decks.set(d.id, d);
    for (const c of await idb.all('cards')) cards.set(c.id, c);
  }
  async function wipe() {
    for (const s of ['decks', 'cards', 'images', 'meta']) await idb.clear(s);
    decks.clear(); cards.clear(); urlCache.clear();
  }

  async function save(kind, rec) {
    const map = kind === 'decks' ? decks : cards;
    const r = { ...rec, user_id: uid, updated_at: new Date().toISOString(), _dirty: 1 };
    map.set(r.id, r);
    await idb.put(kind, r);
    onChange();
    schedulePush();
    return r;
  }

  async function saveImage(path, blob) {
    await idb.put('images', blob, path);
    const pend = (await idb.get('meta', 'pendingImgs')) || [];
    if (!pend.includes(path)) pend.push(path);
    await idb.put('meta', pend, 'pendingImgs');
  }

  async function imageURL(path) {
    if (!path) return '';
    if (urlCache.has(path)) return urlCache.get(path);
    let blob = await idb.get('images', path);
    if (!blob) {
      const { data, error } = await sb.storage.from('photos').download(path);
      if (error || !data) return '';
      blob = data;
      await idb.put('images', blob, path);
    }
    const u = URL.createObjectURL(blob);
    urlCache.set(path, u);
    return u;
  }

  function schedulePush() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => sync(), 800);
  }

  async function pushImages() {
    const pend = (await idb.get('meta', 'pendingImgs')) || [];
    const left = [];
    for (const path of pend) {
      const blob = await idb.get('images', path);
      if (!blob) continue;
      const { error } = await sb.storage.from('photos').upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
      if (error) left.push(path);
    }
    await idb.put('meta', left, 'pendingImgs');
    if (left.length) throw new Error('写真のアップロードに失敗しました');
  }

  async function pushKind(kind) {
    const map = kind === 'decks' ? decks : cards;
    const dirty = [...map.values()].filter(r => r._dirty);
    for (let i = 0; i < dirty.length; i += 500) {
      const chunk = dirty.slice(i, i + 500);
      const { error } = await sb.from(kind).upsert(chunk.map(r => pick(r, SERVER_FIELDS[kind])));
      if (error) throw error;
      const cleaned = [];
      for (const r of chunk) {
        const cur = map.get(r.id);
        if (cur && cur.updated_at === r.updated_at) { const c = { ...cur }; delete c._dirty; map.set(c.id, c); cleaned.push(c); }
      }
      await idb.putMany(kind, cleaned);
    }
  }

  async function pullKind(kind) {
    const map = kind === 'decks' ? decks : cards;
    const key = 'since_' + kind;
    let since = (await idb.get('meta', key)) || '1970-01-01T00:00:00Z';
    let changed = false;
    for (;;) {
      const { data, error } = await sb.from(kind).select('*').gt('server_updated_at', since).order('server_updated_at').limit(1000);
      if (error) throw error;
      const keep = [];
      for (const row of data) {
        const cur = map.get(row.id);
        if (cur && cur._dirty) continue; // 端末側の未送信の変更を優先
        map.set(row.id, row); keep.push(row); changed = true;
      }
      await idb.putMany(kind, keep);
      if (data.length) { since = data[data.length - 1].server_updated_at; await idb.put('meta', since, key); }
      if (data.length < 1000) break;
    }
    return changed;
  }

  async function runSync() {
    onStatus('busy');
    try {
      await pushImages();
      await pushKind('decks');
      await pushKind('cards');
      const a = await pullKind('decks');
      const b = await pullKind('cards');
      await idb.put('meta', new Date().toISOString(), 'lastSync');
      if (a || b) onChange();
      onStatus('ok');
    } catch (e) {
      console.warn(e);
      onStatus(navigator.onLine ? 'err' : 'offline');
    }
  }

  function sync() {
    if (!uid) return Promise.resolve();
    if (syncing) { again = true; return syncing; }
    syncing = runSync().finally(() => {
      syncing = null;
      if (again) { again = false; sync(); }
    });
    return syncing;
  }

  // 次に出す可能性が高い写真を先に取ってくる
  async function prefetchImages(list) {
    for (const c of list) { if (c.image_path) await imageURL(c.image_path); }
  }

  async function removeImage(path) {
    if (!path) return;
    await idb.del('images', path);
    const u = urlCache.get(path); if (u) { URL.revokeObjectURL(u); urlCache.delete(path); }
    sb.storage.from('photos').remove([path]).catch(() => {});
  }

  return { decks, cards, load, wipe, save, saveImage, imageURL, sync, prefetchImages, removeImage, lastSync: () => idb.get('meta', 'lastSync'), uid: () => uid };
}
