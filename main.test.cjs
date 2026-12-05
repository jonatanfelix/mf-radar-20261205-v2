const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const source = path.join(__dirname, 'main.ts');

test('small snapshots filter eligibility and sort by visits then id', () => {
  const { predict } = require(source);
  assert.equal(typeof predict, 'function', 'the predictor must be exported');
  const games = [{ id: 'z', visits: 24999 }, { id: 'excluded', visits: 25000 },
    { id: 'b', visits: 20 }, { id: 'a', visits: 20 }];
  assert.deepEqual(predict({ games }), ['z', 'a', 'b']);
  assert.deepEqual(games.map(game => game.id), ['z', 'excluded', 'b', 'a']);
  assert.deepEqual(predict({ games: [] }), []);
});

test('entry point writes newline-terminated JSON for each input and ignores other files', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-spec-'));
  try {
    const input = path.join(temporary, 'input');
    const output = path.join(temporary, 'output');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'b.in'), JSON.stringify({ games: [{ id: 'b', visits: 4 }] }));
    fs.writeFileSync(path.join(input, 'a.in'), JSON.stringify({ games: [] }));
    fs.writeFileSync(path.join(input, 'ignore.txt'), 'invalid JSON');
    const run = spawnSync(process.execPath, [source], { encoding: 'utf8',
      env: { ...process.env, MAKEFUN_INPUT_DIR: input, MAKEFUN_OUTPUT_DIR: output } });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(fs.existsSync(output), 'entry point must create its output directory');
    assert.deepEqual(fs.readdirSync(output), ['a.out', 'b.out']);
    assert.equal(fs.readFileSync(path.join(output, 'a.out'), 'utf8'), '{"ranked":[]}\n');
    assert.equal(fs.readFileSync(path.join(output, 'b.out'), 'utf8'), '{"ranked":["b"]}\n');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('features handle a single zero-visit day without nonfinite values', () => {
  assert.ok(fs.existsSync(source), 'main.ts must implement the specified model');
  const { features } = require(source);
  const x = features({ days_since_release: 1, daily_visits: [0], visits: 0,
    favorites: 0, avg_session_min: 0 }, 0);
  assert.equal(x.length, 38);
  assert.ok(x.every(Number.isFinite));
  assert.equal(x[0], 0);
  assert.equal(x[1], 0);
  assert.equal(x[3], 0);
  assert.equal(x[4], 0);
  assert.equal(x[13], 1);
  assert.equal(x[14], 1);
  assert.equal(x[18], Math.log1p(1));
  assert.ok(Math.abs(x[17] - Math.log(31 / 100001)) < 1e-12);
});

test('features recover a noiseless exponential trend and use only the last fourteen days', () => {
  assert.ok(fs.existsSync(source), 'main.ts must implement the specified model');
  const { features } = require(source);
  const game = { days_since_release: 20, daily_visits: Array.from({ length: 20 },
    (_, i) => Math.expm1(2 + 0.05 * i)), visits: 2000, favorites: 20, avg_session_min: 8 };
  const x = features(game, 0.02);
  const info = 14 * (14 * 14 - 1) / 12;
  const shrink = info / (info + (0.12 / 0.085) ** 2);
  assert.equal(x.length, 38);
  assert.ok(Math.abs(x[0] - 2.95) < 1e-12);
  assert.ok(Math.abs(x[1] - (0.05 * shrink + 0.02 * (1 - shrink))) < 1e-12);
  assert.equal(x[4], 1);
  assert.equal(x[9], 1);
  assert.equal(x[13], 0);
  assert.equal(x[14], 0);
  assert.equal(x[18], Math.log1p(14));
});
