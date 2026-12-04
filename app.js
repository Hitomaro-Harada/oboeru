import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { createStore } from './store.js';
import { preview, apply, fmtInterval } from './fsrs.js';

const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uuid = () => crypto.randomUUID();
const LEARN_AHEAD = 20 * 60e3;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

if (!SUPABASE_URL || !SUPABASE_KEY) {
  app.innerHTML = '<div class="panel"><h2>設定がまだです</h2><p class="muted">config.js に Supabase の URL とキーを入れてください。</p></div>';
  throw new Error('config missing');
}

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
let syncState = 'ok';
const store = createStore(sb, () => onData(), s => { syncState = s; const d = document.getElementById('dot'); if (d) d.className = 'dot ' + dotClass(); });
const dotClass = () => ({ busy: 'busy', err: 'err', offline: 'err' }[syncState] || '');

// ---------- 設定（端末ごと） ----------
const pref = {
  get(k, d) { try { const v = localStorage.getItem('oboeru.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('oboeru.' + k, JSON.stringify(v)); } catch {} },
};

// ---------- 日付と出題の計算 ----------
const localDay = (t = new Date()) => { const d = new Date(t.getTime() - 4 * 3600e3); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }; // 朝4時で日付が変わる
const endOfDay = () => { const n = new Date(); const e = new Date(n); e.setHours(4, 0, 0, 0); if (e <= n) e.setDate(e.getDate() + 1); return e.getTime(); };
const liveCards = deckId => [...store.cards.values()].filter(c => !c.deleted && (!deckId || c.deck_id === deckId) && store.decks.get(c.deck_id) && !store.decks.get(c.deck_id).deleted);
const newToday = () => pref.get('new.' + localDay(), 0);

function counts(deckId) {
  const now = Date.now(), eod = endOfDay();
  let n = 0, l = 0, r = 0;
  for (const c of liveCards(deckId)) {
    if (c.state === 0) n++;
    else if (c.state === 1 || c.state === 3) { if (new Date(c.due) <= now + LEARN_AHEAD) l++; }
    else if (new Date(c.due) <= eod) r++;
  }
  const left = Math.max(0, pref.get('newPerDay', 20) - newToday());
  return { n: Math.min(n, left), l, r, totalNew: n };
}

function nextCard(deckId, skipId) {
  const now = Date.now(), eod = endOfDay();
  const cs = liveCards(deckId).filter(c => c.id !== skipId);
  const byDue = (a, b) => new Date(a.due) - new Date(b.due);
  const lrn = cs.filter(c => (c.state === 1 || c.state === 3) && new Date(c.due) <= now).sort(byDue);
  if (lrn.length) return lrn[0];
  const rev = cs.filter(c => c.state === 2 && new Date(c.due) <= eod).sort(byDue);
  if (rev.length) return rev[0];
  if (newToday() < pref.get('newPerDay', 20)) {
    const nw = cs.filter(c => c.state === 0).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    if (nw.length) return nw[0];
  }
  const ahead = cs.filter(c => (c.state === 1 || c.state === 3) && new Date(c.due) <= now + LEARN_AHEAD).sort(byDue);
  if (ahead.length) return ahead[0];
  if (skipId) { const s = store.cards.get(skipId); if (s && (s.state === 1 || s.state === 3) && new Date(s.due) <= now + LEARN_AHEAD) return s; }
  return null;
}

// ---------- 画面 ----------
let view = { name: 'loading' };
function go(v) { view = v; render(); window.scrollTo(0, 0); }
function onData() { if (['home', 'deck'].includes(view.name)) render(); }

function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2200);
}

async function render() {
  const v = view;
  if (v.name === 'login') return renderLogin();
  if (v.name === 'home') return renderHome();
  if (v.name === 'deck') return renderDeck(v);
  if (v.name === 'edit') return renderEdit(v);
  if (v.name === 'bulk') return renderBulk(v);
  if (v.name === 'study') return renderStudy(v);
  if (v.name === 'settings') return renderSettings();
}

function renderLogin() {
  app.innerHTML = `
    <div class="top"><h1>おぼえる</h1></div>
    <form id="f" class="panel">
      <label>メールアドレス<input type="email" id="em" autocomplete="username" required></label>
      <label>パスワード<input type="password" id="pw" autocomplete="current-password" required></label>
      <button type="submit">ログイン</button>
      <p class="muted" id="err"></p>
    </form>`;
  app.querySelector('#f').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: app.querySelector('#em').value.trim(), password: app.querySelector('#pw').value });
    btn.disabled = false;
    if (error) app.querySelector('#err').textContent = 'ログインできませんでした：' + error.message;
  };
}

function cntHTML(c) {
  return `<span class="c-new">${c.n}</span><span class="c-lrn">${c.l}</span><span class="c-rev">${c.r}</span>`;
}

function renderHome() {
  const all = counts();
  const ds = [...store.decks.values()].filter(d => !d.deleted).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  const total = all.n + all.l + all.r;
  app.innerHTML = `
    <div class="top"><h1>おぼえる</h1><span id="dot" class="dot ${dotClass()}" title="同期の状態"></span><button class="link" id="set">設定</button></div>
    <div class="panel hero">
      <div class="nums">
        <div><b class="c-new">${all.n}</b><span>新しい</span></div>
        <div><b class="c-lrn">${all.l}</b><span>学習中</span></div>
        <div><b class="c-rev">${all.r}</b><span>復習</span></div>
      </div>
      <button id="all" ${total ? '' : 'disabled'}>${total ? 'ぜんぶ復習する' : '今日の分は終わりました'}</button>
    </div>
    <div class="top"><h2>デッキ</h2><button class="ghost" id="nd">＋ デッキ</button></div>
    <div class="list">${ds.map(d => {
      const c = counts(d.id); const n = liveCards(d.id).length;
      return `<div class="row" tabindex="0" data-d="${esc(d.id)}"><div class="t"><b>${esc(d.name)}</b><span>${n}枚</span></div><div class="cnt">${cntHTML(c)}</div></div>`;
    }).join('') || '<p class="muted center">まだデッキがありません。「＋ デッキ」から作りましょう。</p>'}</div>`;
  app.querySelector('#set').onclick = () => go({ name: 'settings' });
  app.querySelector('#all').onclick = () => go({ name: 'study', deckId: null });
  app.querySelector('#nd').onclick = async () => {
    const name = prompt('デッキの名前（例：会社の人、キャラクター）');
    if (!name || !name.trim()) return;
    const d = await store.save('decks', { id: uuid(), name: name.trim(), deleted: false });
    go({ name: 'deck', deckId: d.id });
  };
  app.querySelectorAll('[data-d]').forEach(el => {
    const open = () => go({ name: 'deck', deckId: el.dataset.d });
    el.onclick = open; el.onkeydown = e => { if (e.key === 'Enter') open(); };
  });
}

function dueLabel(c) {
  if (c.state === 0) return '新しい';
  const ms = new Date(c.due) - Date.now();
  return ms <= 0 ? '今日' : fmtInterval(ms) + '後';
}

async function renderDeck(v) {
  const d = store.decks.get(v.deckId);
  if (!d || d.deleted) return go({ name: 'home' });
  const q = (v.q || '').toLowerCase();
  const list = liveCards(d.id).filter(c => !q || (c.front + ' ' + c.back + ' ' + c.note).toLowerCase().includes(q)).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const c = counts(d.id); const tot = c.n + c.l + c.r;
  app.innerHTML = `
    <div class="top"><button class="link" id="back">‹ 戻る</button><h2>${esc(d.name)}</h2><button class="link" id="ren">名前</button></div>
    <button id="st" ${tot ? '' : 'disabled'}>${tot ? `このデッキを復習（${tot}枚）` : '今日の分は終わりました'}</button>
    <div class="btns"><button class="ghost" id="add">＋ カード</button><button class="ghost" id="bulk">まとめて追加</button></div>
    <input type="search" id="q" placeholder="カードを検索" value="${esc(v.q || '')}">
    <div class="list" id="list">${list.slice(0, 300).map(c => `
      <div class="row" tabindex="0" data-c="${esc(c.id)}">${c.image_path ? `<img data-img="${esc(c.image_path)}" alt="">` : ''}<div class="t"><b>${esc(c.front || '（写真）')}</b><span>${esc(c.back)}</span></div><span class="muted">${esc(dueLabel(c))}</span></div>`).join('') || '<p class="muted center">カードがありません</p>'}
      ${list.length > 300 ? `<p class="muted center">ほか ${list.length - 300} 枚（検索で絞り込めます）</p>` : ''}</div>
    <button class="danger" id="del">このデッキを削除</button>`;
  app.querySelector('#back').onclick = () => go({ name: 'home' });
  app.querySelector('#st').onclick = () => go({ name: 'study', deckId: d.id });
  app.querySelector('#add').onclick = () => go({ name: 'edit', deckId: d.id });
  app.querySelector('#bulk').onclick = () => go({ name: 'bulk', deckId: d.id });
  app.querySelector('#ren').onclick = async () => {
    const name = prompt('デッキの名前', d.name);
    if (name && name.trim()) await store.save('decks', { ...d, name: name.trim() });
  };
  app.querySelector('#del').onclick = async () => {
    if (!confirm(`「${d.name}」とカード${liveCards(d.id).length}枚を削除します。元に戻せません。よろしいですか？`)) return;
    for (const c of liveCards(d.id)) { await store.save('cards', { ...c, deleted: true }); store.removeImage(c.image_path); }
    await store.save('decks', { ...d, deleted: true });
    go({ name: 'home' });
  };
  const qi = app.querySelector('#q');
  qi.oninput = () => { view.q = qi.value; clearTimeout(qi._t); qi._t = setTimeout(() => { renderDeck(view).then(() => { const n = app.querySelector('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 200); };
  app.querySelectorAll('[data-c]').forEach(el => {
    const open = () => go({ name: 'edit', deckId: d.id, cardId: el.dataset.c });
    el.onclick = open; el.onkeydown = e => { if (e.key === 'Enter') open(); };
  });
  for (const img of app.querySelectorAll('img[data-img]')) store.imageURL(img.dataset.img).then(u => { if (u) img.src = u; });
}

// 写真を小さくして JPEG にする
function shrink(file, max = 640) {
  return new Promise(res => {
    if (!file) return res(null);
    const im = new Image();
    im.onload = () => {
      const s = Math.min(1, max / Math.max(im.width, im.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(im.width * s); cv.height = Math.round(im.height * s);
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(im.src);
      cv.toBlob(b => res(b), 'image/jpeg', 0.82);
    };
    im.onerror = () => { URL.revokeObjectURL(im.src); res(null); };
    im.src = URL.createObjectURL(file);
  });
}

async function attachImage(cardId, blob) {
  const path = `${store.uid()}/${cardId}-${Date.now()}.jpg`;
  await store.saveImage(path, blob);
  return path;
}

async function renderEdit(v) {
  const c = v.cardId ? store.cards.get(v.cardId) : null;
  const ds = [...store.decks.values()].filter(d => !d.deleted);
  let newBlob = null, removeImg = false;
  app.innerHTML = `
    <div class="top"><button class="link" id="back">‹ 戻る</button><h2>${c ? 'カードを編集' : '新しいカード'}</h2></div>
    <form id="f">
      <label>問題<textarea id="fr" placeholder="例：日本一高い山といえば？（写真だけなら空でもOK）">${esc(c?.front)}</textarea></label>
      <div class="photo"><img id="pv" alt="" hidden><label class="ghost" style="flex:1">写真<input type="file" id="fi" accept="image/*"></label><button type="button" class="link" id="rm" hidden>写真を外す</button></div>
      <label>答え<textarea id="bk" required>${esc(c?.back)}</textarea></label>
      <label>メモ（任意）<input type="text" id="nt" value="${esc(c?.note)}" placeholder="覚えるヒントなど"></label>
      <label>デッキ<select id="dk">${ds.map(d => `<option value="${esc(d.id)}" ${d.id === (c?.deck_id || v.deckId) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
      <div class="btns"><button type="submit">保存</button>${c ? '' : '<button type="button" class="ghost" id="more">保存して次へ</button>'}</div>
      ${c ? `<p class="muted">復習 ${c.reps}回・忘れた回数 ${c.lapses}回・次は ${esc(dueLabel(c))}</p><div class="btns"><button type="button" class="ghost" id="reset">学習をやり直す</button><button type="button" class="danger" id="del">削除</button></div>` : ''}
    </form>`;
  const pv = app.querySelector('#pv'), rm = app.querySelector('#rm');
  if (c?.image_path) store.imageURL(c.image_path).then(u => { if (u) { pv.src = u; pv.hidden = false; rm.hidden = false; } });
  app.querySelector('#fi').onchange = async e => {
    newBlob = await shrink(e.target.files[0]);
    if (newBlob) { pv.src = URL.createObjectURL(newBlob); pv.hidden = false; rm.hidden = false; removeImg = false; }
    else toast('この写真は読み込めませんでした');
  };
  rm.onclick = () => { newBlob = null; removeImg = true; pv.hidden = true; rm.hidden = true; app.querySelector('#fi').value = ''; };
  const back = () => go(v.from === 'study' ? { name: 'study', deckId: v.studyDeck } : { name: 'deck', deckId: app.querySelector('#dk')?.value || v.deckId });
  app.querySelector('#back').onclick = back;
  const doSave = async () => {
    const front = app.querySelector('#fr').value.trim(), backTxt = app.querySelector('#bk').value.trim();
    if (!backTxt) { toast('答えを入れてください'); return false; }
    if (!front && !newBlob && !(c?.image_path && !removeImg)) { toast('問題か写真のどちらかを入れてください'); return false; }
    const id = c?.id || uuid();
    let image_path = c?.image_path || null;
    if (newBlob) { if (image_path) store.removeImage(image_path); image_path = await attachImage(id, newBlob); }
    else if (removeImg && image_path) { store.removeImage(image_path); image_path = null; }
    const base = c || { id, state: 0, due: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, last_review: null, created_at: new Date().toISOString(), deleted: false };
    await store.save('cards', { ...base, front, back: backTxt, note: app.querySelector('#nt').value.trim(), deck_id: app.querySelector('#dk').value, image_path });
    return true;
  };
  app.querySelector('#f').onsubmit = async e => { e.preventDefault(); if (await doSave()) back(); };
  const more = app.querySelector('#more');
  if (more) more.onclick = async () => { if (await doSave()) { toast('保存しました'); go({ name: 'edit', deckId: app.querySelector('#dk').value }); } };
  if (c) {
    app.querySelector('#del').onclick = async () => {
      if (!confirm('このカードを削除します。元に戻せません。よろしいですか？')) return;
      await store.save('cards', { ...c, deleted: true }); store.removeImage(c.image_path); back();
    };
    app.querySelector('#reset').onclick = async () => {
      if (!confirm('このカードを「新しい」に戻します。よろしいですか？')) return;
      await store.save('cards', { ...c, state: 0, due: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, last_review: null }); back();
    };
  }
}

function renderBulk(v) {
  const d = store.decks.get(v.deckId);
  app.innerHTML = `
    <div class="top"><button class="link" id="back">‹ 戻る</button><h2>まとめて追加</h2></div>
    <div class="panel"><form id="tf">
      <label>文字のカード：1行に1枚。「問題」と「答え」を <kbd>Tab</kbd> か <kbd>|</kbd> で区切ります
        <textarea class="big" id="tx" placeholder="日本一高い山といえば？ | 富士山&#10;光合成でできる気体といえば？ | 酸素"></textarea></label>
      <button type="submit">文字のカードを追加</button>
    </form></div>
    <div class="panel"><form id="pf">
      <label>写真のカード：写真をまとめて選ぶと、ファイル名が答えになります（例：佐藤美咲.jpg → 佐藤美咲）
        <input type="file" id="ps" accept="image/*" multiple></label>
      <label>問題の文（共通）<input type="text" id="pq" value="この人は？"></label>
      <button type="submit">写真のカードを追加</button>
      <p class="muted" id="pst"></p>
    </form></div>`;
  app.querySelector('#back').onclick = () => go({ name: 'deck', deckId: d.id });
  const blank = () => ({ state: 0, due: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, last_review: null, deleted: false, note: '', image_path: null, deck_id: d.id });
  app.querySelector('#tf').onsubmit = async e => {
    e.preventDefault();
    const lines = app.querySelector('#tx').value.split('\n').map(l => l.trim()).filter(Boolean);
    let n = 0, bad = 0;
    for (const [i, l] of lines.entries()) {
      const parts = l.split(/\t|\s*[|｜]\s*/);
      if (parts.length < 2 || !parts[0] || !parts[1]) { bad++; continue; }
      await store.save('cards', { ...blank(), id: uuid(), front: parts[0], back: parts[1], note: parts.slice(2).join(' '), created_at: new Date(Date.now() + i).toISOString() });
      n++;
    }
    toast(`${n}枚追加しました${bad ? `（区切りのない ${bad} 行は飛ばしました）` : ''}`);
    if (n) go({ name: 'deck', deckId: d.id });
  };
  app.querySelector('#pf').onsubmit = async e => {
    e.preventDefault();
    const files = [...app.querySelector('#ps').files];
    if (!files.length) return toast('写真を選んでください');
    const st = app.querySelector('#pst'); let n = 0;
    for (const [i, f] of files.entries()) {
      st.textContent = `${i + 1} / ${files.length} 枚目を処理中…`;
      const blob = await shrink(f); if (!blob) continue;
      const id = uuid();
      const image_path = await attachImage(id, blob);
      await store.save('cards', { ...blank(), id, front: app.querySelector('#pq').value.trim(), back: f.name.replace(/\.[^.]+$/, ''), image_path, created_at: new Date(Date.now() + i).toISOString() });
      n++;
    }
    toast(`${n}枚追加しました`);
    go({ name: 'deck', deckId: d.id });
  };
}

async function renderStudy(v) {
  const card = nextCard(v.deckId, v.lastId);
  const c = counts(v.deckId);
  const head = `<div class="top"><button class="link" id="back">✕ 終わる</button><div class="cnt nums" style="gap:12px;font-weight:700">${cntHTML(c)}</div></div>`;
  if (!card) {
    app.innerHTML = `${head}<div class="done"><b>おつかれさま！</b><span class="muted">今日の分はここまでです。明日また出てきます。</span><button id="home">ホームへ</button></div>`;
    app.querySelector('#back').onclick = app.querySelector('#home').onclick = () => go({ name: 'home' });
    store.sync();
    return;
  }
  const pv = preview(card);
  app.innerHTML = `${head}
    <div class="study">
      <div class="card" id="card" role="button" tabindex="0">
        ${card.image_path ? '<div class="ph" id="ph"></div>' : ''}
        <div class="q">${esc(card.front || 'これは？')}</div>
        <div id="ans" hidden><div class="a">${esc(card.back)}</div>${card.note ? `<div class="note">${esc(card.note)}</div>` : ''}</div>
        <div class="hint" id="hint">タップして答えを見る</div>
      </div>
      <div class="grades off" id="gr">
        ${[['もう一回', 1], ['あやふや', 2], ['覚えた', 3], ['楽勝', 4]].map(([t, g]) => `<button class="g${g}" data-g="${g}">${t}<small>${fmtInterval(pv[g].ms)}</small></button>`).join('')}
      </div>
      <div class="btns"><button class="link" id="ed">このカードを編集</button></div>
    </div>`;
  if (card.image_path) store.imageURL(card.image_path).then(u => {
    const ph = app.querySelector('#ph'); if (!ph || !u) return;
    const img = new Image(); img.src = u; img.alt = ''; ph.replaceWith(img);
  });
  let shown = false;
  const reveal = () => { if (shown) return; shown = true; app.querySelector('#ans').hidden = false; app.querySelector('#hint').hidden = true; app.querySelector('#gr').classList.remove('off'); };
  const grade = async g => {
    if (!shown) return;
    const updated = apply(card, g);
    if (card.state === 0) pref.set('new.' + localDay(), newToday() + 1);
    await store.save('cards', updated);
    view = { name: 'study', deckId: v.deckId, lastId: card.id };
    renderStudy(view);
  };
  app.querySelector('#card').onclick = reveal;
  app.querySelector('#gr').onclick = e => { const b = e.target.closest('button'); if (b) grade(+b.dataset.g); };
  app.querySelector('#back').onclick = () => go({ name: 'home' });
  app.querySelector('#ed').onclick = () => go({ name: 'edit', deckId: card.deck_id, cardId: card.id, from: 'study', studyDeck: v.deckId });
  keyHandler = e => {
    if (e.target.closest('input,textarea,select')) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); shown ? grade(3) : reveal(); }
    else if ('1234'.includes(e.key) && e.key.length === 1) grade(+e.key);
  };
  // 次に出そうなカードの写真を先読み
  const upcoming = liveCards(v.deckId).filter(x => x.image_path && x.id !== card.id && (x.state === 0 || new Date(x.due) <= endOfDay())).slice(0, 5);
  store.prefetchImages(upcoming);
}
let keyHandler = null;
document.addEventListener('keydown', e => { if (view.name === 'study' && keyHandler) keyHandler(e); });

async function renderSettings() {
  const { data } = await sb.auth.getUser();
  const last = await store.lastSync();
  app.innerHTML = `
    <div class="top"><button class="link" id="back">‹ 戻る</button><h2>設定</h2></div>
    <div class="panel"><form id="f">
      <label>1日に増やす新しいカードの数<input type="number" id="np" min="0" max="500" value="${esc(pref.get('newPerDay', 20))}"></label>
      <button type="submit">保存</button>
    </form></div>
    <div class="panel"><p class="muted">ログイン中：${esc(data?.user?.email || '')}<br>最後の同期：${last ? esc(new Date(last).toLocaleString('ja-JP')) : 'まだ'}</p>
      <div class="btns"><button class="ghost" id="sy">今すぐ同期</button><button class="danger" id="out">ログアウト</button></div></div>
    <p class="muted">PC では <kbd>Space</kbd> で答えを表示、<kbd>1</kbd>〜<kbd>4</kbd> で評価できます。</p>`;
  app.querySelector('#back').onclick = () => go({ name: 'home' });
  app.querySelector('#f').onsubmit = e => { e.preventDefault(); pref.set('newPerDay', Math.max(0, Math.min(500, +app.querySelector('#np').value || 0))); toast('保存しました'); };
  app.querySelector('#sy').onclick = async () => { await store.sync(); toast(syncState === 'ok' ? '同期しました' : '同期できませんでした'); renderSettings(); };
  app.querySelector('#out').onclick = async () => {
    if (!confirm('ログアウトすると、この端末のデータは消えます（サーバーには残ります）。よろしいですか？')) return;
    await store.sync(); await sb.auth.signOut(); await store.wipe(); go({ name: 'login' });
  };
}

// ---------- 起動 ----------
let started = false;
async function start(session) {
  if (!session) { started = false; return go({ name: 'login' }); }
  if (started) return;
  started = true;
  await store.load(session.user.id);
  go({ name: 'home' });
  store.sync();
}
sb.auth.onAuthStateChange((_ev, session) => { setTimeout(() => start(session), 0); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { store.sync(); if (view.name === 'home') render(); } });
window.addEventListener('online', () => store.sync());
setInterval(() => { if (document.visibilityState === 'visible') store.sync(); }, 60e3);
