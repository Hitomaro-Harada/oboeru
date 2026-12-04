// FSRS（間隔反復）のスケジューラ。FSRS-4.5 の標準パラメータを使う。
// grade: 1=もう一回 2=あやふや 3=覚えた 4=楽勝
// state: 0=新規 1=学習中 2=復習 3=再学習
const W = [0.4072, 1.1829, 3.1262, 15.4722, 7.2102, 0.5316, 1.0651, 0.0234, 1.616, 0.1544, 1.0824, 1.9813, 0.0953, 0.2975, 2.2042, 0.2407, 2.9466];
const DECAY = -0.5, FACTOR = 19 / 81, RETENTION = 0.9;
const MIN = 60e3, DAY = 864e5, MAX_DAYS = 36500;

const clampD = d => Math.min(10, Math.max(1, d));
const initS = g => W[g - 1];
const initD = g => clampD(W[4] - (g - 3) * W[5]);
const nextD = (d, g) => clampD(W[7] * initD(4) + (1 - W[7]) * (d - W[6] * (g - 3)));
const retrievability = (days, s) => Math.pow(1 + FACTOR * days / s, DECAY);
const intervalDays = s => Math.min(MAX_DAYS, Math.max(1, Math.round(s / FACTOR * (Math.pow(RETENTION, 1 / DECAY) - 1))));
const recallS = (d, s, r, g) =>
  s * (Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) * (g === 2 ? W[15] : 1) * (g === 4 ? W[16] : 1) + 1);
const forgetS = (d, s, r) => Math.min(s, W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r)));

// 4つのボタンそれぞれを押したときの結果をまとめて返す
export function preview(card, now = Date.now()) {
  const out = {};
  const st = card.state || 0;
  if (st === 0 || st === 1 || st === 3) {
    const fresh = st === 0;
    for (const g of [1, 2, 3, 4]) {
      const d = fresh ? initD(g) : nextD(card.difficulty, g);
      let s = fresh ? initS(g) : card.stability;
      if (!fresh && g === 1) s = Math.min(s, initS(1));
      let ms, state;
      if (g === 1) { ms = 1 * MIN; state = fresh ? 1 : st; }
      else if (g === 2) { ms = 6 * MIN; state = fresh ? 1 : st; }
      else if (g === 3) {
        if (fresh) { ms = 10 * MIN; state = 1; }
        else { ms = intervalDays(s) * DAY; state = 2; }
      } else {
        if (fresh) s = initS(4);
        ms = Math.max(intervalDays(s), 2) * DAY; state = 2;
      }
      out[g] = { state, difficulty: d, stability: s, ms };
    }
    if (out[4].ms <= out[3].ms) out[4].ms = out[3].ms + DAY;
    return out;
  }
  const days = Math.max(0, (now - new Date(card.last_review).getTime()) / DAY);
  const r = retrievability(days, card.stability);
  for (const g of [1, 2, 3, 4]) {
    const d = nextD(card.difficulty, g);
    if (g === 1) {
      out[g] = { state: 3, difficulty: d, stability: forgetS(card.difficulty, card.stability, r), ms: 10 * MIN, lapse: true };
    } else {
      const s = recallS(card.difficulty, card.stability, r, g);
      out[g] = { state: 2, difficulty: d, stability: s, ms: intervalDays(s) * DAY };
    }
  }
  // あやふや ≦ 覚えた < 楽勝 になるように整える
  if (out[2].ms > out[3].ms) out[2].ms = out[3].ms;
  if (out[4].ms <= out[3].ms) out[4].ms = out[3].ms + DAY;
  return out;
}

export function apply(card, g, now = Date.now()) {
  const p = preview(card, now)[g];
  return {
    ...card,
    state: p.state,
    difficulty: p.difficulty,
    stability: p.stability,
    due: new Date(now + p.ms).toISOString(),
    last_review: new Date(now).toISOString(),
    reps: (card.reps || 0) + 1,
    lapses: (card.lapses || 0) + (p.lapse ? 1 : 0),
  };
}

export function fmtInterval(ms) {
  const m = ms / MIN;
  if (m < 60) return `${Math.max(1, Math.round(m))}分`;
  const h = m / 60;
  if (h < 24) return `${Math.round(h)}時間`;
  const d = ms / DAY;
  if (d < 31) return `${Math.round(d)}日`;
  if (d < 365) return `${Math.round(d / 30)}か月`;
  return `${(d / 365).toFixed(d < 3650 ? 1 : 0)}年`;
}
