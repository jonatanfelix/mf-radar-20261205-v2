'use strict';

const fs = require('node:fs');
const path = require('node:path');
const model = JSON.parse(fs.readFileSync(path.join(__dirname, 'model.json'), 'utf8'));
model.curve.values = model.curve.deltas.map(row => {
  let total = 0;
  return row.map(delta => (total += delta) / model.curve.scale);
});

const lg = Math.log1p;
const clip = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => values.length ? sum(values) / values.length : 0;

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function slope(values) {
  const center = (values.length - 1) / 2;
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < values.length; i++) {
    numerator += (i - center) * lg(values[i]);
    denominator += (i - center) ** 2;
  }
  return denominator ? numerator / denominator : 0;
}

function robustLine(y, indices = y.map((_, i) => i)) {
  const slopes = [];
  for (let i = 0; i < indices.length; i++) {
    for (let j = i + 1; j < indices.length; j++) {
      const a = indices[i];
      const b = indices[j];
      slopes.push((y[b] - y[a]) / (b - a));
    }
  }
  const t = median(slopes);
  return [t, median(indices.map(i => y[i] + t * (y.length - 1 - i)))];
}

function dot(weights, x) {
  let value = weights[0];
  for (let i = 0; i < x.length; i++) value += weights[i + 1] * x[i];
  return value;
}

function features(game, drift) {
  const { days_since_release: age, visits, favorites, avg_session_min: sessionMinutes } = game;
  const n = Math.min(14, age);
  const a = game.daily_visits.slice(-n);
  const y = a.map(lg);
  let [t, b] = robustLine(y);
  const residuals = y.map((value, i) => value - b - t * (i - n + 1));
  const residualMedian = median(residuals);
  const mad = median(residuals.map(value => Math.abs(value - residualMedian)));
  const upper = Math.max(lg(2.2), 3.5 * mad);
  const lower = -Math.max(lg(3), 4 * mad);
  const kept = y.map((_, i) => i).filter(i => residuals[i] >= lower && residuals[i] <= upper);
  if (kept.length >= Math.min(4, n)) [t, b] = robustLine(y, kept);
  const [t7, b7] = robustLine(y.slice(-7));
  const level = 0.65 * b + 0.35 * clip(b7, b - 1, b + 1);
  const z = y.map((value, i) => value - b - t * (i - n + 1));
  const error = median(z.map(Math.abs));
  const noise = Math.max(0.12, 1.4826 * error);
  const info = n * (n * n - 1) / 12;
  const priorVariance = (noise / 0.085) ** 2;
  const shrink = info / (info + priorVariance);
  const adjusted = clip(t * shrink + drift * (1 - shrink), -0.15, 0.25);
  const recentN = Math.min(7, n);
  const inf7 = recentN * (recentN * recentN - 1) / 12;
  const recent = clip((t7 * inf7 + drift * priorVariance) / (inf7 + priorVariance), -0.15, 0.25);
  const fitted = 0.75 * adjusted + 0.25 * recent;
  let cum = 0;
  let rate = 0;
  for (let day = 1; day <= 30; day++) {
    cum += fitted * Math.exp(-day / 35);
    rate += Math.exp(level + cum);
  }
  const peak = Math.max(...a);
  const peakPos = n > 1 ? a.indexOf(peak) / (n - 1) : 0;
  const peakFade = lg(peak) - lg(mean(a.slice(-Math.min(3, n))));
  const past = Math.max(0, visits - sum(a));
  const priorRate = lg(past / Math.max(1, age - n));
  const lastRate = lg(median(a.slice(-3)));
  const launch = n <= 4 ? 1 : 0;
  const age7 = n <= 7 ? 1 : 0;
  const fav = lg(100 * favorites / (visits || 1));
  const session = lg(sessionMinutes);
  const half = Math.ceil(n / 2);
  const earlier = lg(mean(a.slice(0, half)));
  const later = lg(mean(a.slice(-half)));
  const rise = mean(y.slice(1).map((value, i) => value > y[i] ? 1 : 0));
  const feature17 = Math.log((rate + 1) / (100001 - visits));
  return [
    level, adjusted, recent, shrink, rise, error, Math.max(...z), z[n - 1],
    peakFade, peakPos, fav, session, lg(age), launch, age7,
    lg(visits), Math.log((100001 - visits) / 100000), feature17,
    lg(n), drift, lastRate - priorRate, later - earlier,
    level * adjusted, fav * adjusted, session * adjusted, priorRate,
    launch * level, launch * fav, launch * session, launch * drift,
    age7 * adjusted, age7 * feature17, (1 - age7) * drift * adjusted,
    drift * fav, drift * session, drift * level, launch * peakPos, adjusted * error,
  ];
}

function curveValues(age, x) {
  const curve = model.curve;
  const row = curve.values[age <= 4 ? 0 : age <= 13 ? 1 : 2];
  const position = clip((x - curve.lo) / curve.step, 0, row.length - 1);
  const i = Math.floor(position);
  const fraction = position - i;
  return row[i] * (1 - fraction) + row[Math.min(i + 1, row.length - 1)] * fraction;
}

function breakoutOdds(logits, max = 18) {
  const dp = Array(max + 1).fill(0);
  dp[0] = 1;
  for (const z of logits) {
    const p = clip(1 / (1 + Math.exp(clip(-z, -700, 700))), 1e-12, 1 - 1e-12);
    const odds = p / (1 - p);
    for (let j = max; j >= 1; j--) dp[j] += odds * dp[j - 1];
  }
  return dp;
}

function normalize(weights) {
  const total = sum([...weights.values()]);
  if (!total) return new Map([[0, 1]]);
  return new Map([...weights].map(([count, weight]) => [count, weight / total]));
}

function posterior(drift, n, countLogits) {
  const supports = {
    none: [0], quiet: [2, 3, 4], normal: [4, 5, 6, 7, 8],
    viral: [11, 12, 13, 14, 15, 16, 17, 18],
  };
  const weights = new Map();
  for (const [kind, support] of Object.entries(supports)) {
    const { mu, sd, weight } = model.stats[kind];
    const p = weight * Math.exp(-0.5 * ((drift - mu) / sd) ** 2) / sd;
    const kept = support.filter(count => count <= n);
    for (const count of kept) weights.set(count, (weights.get(count) || 0) + p / kept.length);
  }
  const q = normalize(weights);
  const counts = breakoutOdds(countLogits);
  for (const [count, weight] of q) q.set(count, weight * counts[count] ** model.power);
  return normalize(q);
}

const discount = Array.from({ length: 10 }, (_, i) => 1 / Math.log2(i + 2));
const ideal = [0];
for (const d of discount) ideal.push(ideal[ideal.length - 1] + d);

function utility(logits, q) {
  const n = logits.length;
  const K = Math.min(10, n);
  const M = Math.max(...q.keys());
  const base = logits[0] || 0;
  const odds = logits.map(z => Math.exp(z - base));
  const suffix = Array.from({ length: n + 1 }, () => Array(M + 1).fill(0));
  suffix[n][0] = 1;
  for (let i = n - 1; i >= 0; i--) {
    suffix[i][0] = 1;
    for (let j = 1; j <= Math.min(M, n - i); j++) {
      suffix[i][j] = suffix[i + 1][j] + odds[i] * suffix[i + 1][j - 1];
    }
  }
  const masses = [...q].filter(([m]) => m > 0).map(([m, p]) => [m, p / suffix[0][m]]);
  let states = [[0, 0, 1]];
  const values = [];
  for (let k = 0; k <= K; k++) {
    let value = k === 0 ? 5 * (q.get(0) || 0) : 0;
    if (k > 0) {
      for (const [hits, gain, weight] of states) {
        if (hits === 0) continue;
        for (const [m, p] of masses) {
          if (m < hits || m - hits > n - k) continue;
          const score = gain / ideal[Math.max(k, Math.min(m, 10))];
          const u = 2 * (score >= 0.2 - 1e-12) + 2 * (score >= 0.4 - 1e-12)
            + 2 * (score >= 0.6 - 1e-12);
          if (u) value += p * u * weight * suffix[k][m - hits];
        }
      }
    }
    values.push(value);
    if (k < K) {
      states = states.flatMap(state => [state,
        [state[0] + 1, state[1] + discount[k], state[2] * odds[k]]]);
    }
  }
  return values;
}

function compareIds(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function predict(snapshot) {
  const eligible = snapshot.games.filter(game => game.visits < 25000);
  if (eligible.length <= 3) {
    return eligible.sort((a, b) => b.visits - a.visits || compareIds(a, b)).map(game => game.id);
  }
  let established = snapshot.games.filter(game => game.visits >= 25000 && game.days_since_release >= 14);
  if (!established.length) established = snapshot.games.filter(game => game.days_since_release >= 14);
  const drift = median(established.map(game => slope(game.daily_visits)));
  const X = eligible.map(game => features(game, drift));
  const countLogits = X.map(x => dot(model.countWeights, x) - Math.log(model.pos));
  const logits = eligible.map((game, i) => curveValues(game.days_since_release,
    lg(100000 - game.visits) - Math.log(30) - X[i][0] - dot(model.outcomeWeights, X[i])));
  const order = eligible.map((_, i) => i).sort((a, b) => logits[b] - logits[a]
    || compareIds(eligible[a], eligible[b]));
  const values = utility(order.map(i => logits[i]), posterior(drift, eligible.length, countLogits));
  let best = 0;
  for (let k = 1; k < values.length; k++) if (values[k] > values[best]) best = k;
  return order.slice(0, best).map(i => eligible[i].id);
}

module.exports = { predict, features };

if (require.main === module) {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  fs.mkdirSync(outputDir, { recursive: true });
  const names = fs.readdirSync(inputDir).filter(name => name.endsWith('.in')).sort();
  for (const name of names) {
    const snapshot = JSON.parse(fs.readFileSync(path.join(inputDir, name), 'utf8'));
    const result = { ranked: predict(snapshot) };
    fs.writeFileSync(path.join(outputDir, name.slice(0, -3) + '.out'), JSON.stringify(result) + '\n');
  }
}
