import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProfiler, measure, minimumFor, profile } from '../lib/profile.mjs';
import { replay } from '../scripts/oracle.mjs';

function analyze(rows, blockSize, options) {
  return profile(rows.map(r => JSON.stringify(r)).join('\r\n'), { blockSize, ...options });
}

test('exact endpoints must save a token for logits, but can seed a longer request', () => {
  for (const n of [1, 15, 16, 17, 31, 32, 33]) {
    const input_ids = Array(n).fill(7);
    const p = analyze([{ input_ids }, { input_ids }, { input_ids: [...input_ids, 7] }], 16);
    assert.equal(p.reusable, (Math.floor((n - 1) / 16) + Math.floor(n / 16)) * 16);
  }
});

test('cold exact block then a local and a foreign reference, same child IDs under new parents', () => {
  const rows = [
    { input_length: 4, hash_ids: [0, 3] },
    { input_length: 5, hash_ids: [0, 3, 7], replica: 1 },
    { input_length: 5, hash_ids: [1, 3] },
    { input_length: 5, hash_ids: [0, 3] },
  ];
  const reports = [];
  const p = analyze(rows, 2, { explainAt: 3, onRow: r => reports.push(r) });
  assert.deepEqual(p.curve, [[3, 2], [4, 4]]);
  assert.deepEqual(measure(p, 3), {
    capacity: 3, reused: 2, cold: 6, remote: 4, tail: 5, capacityMiss: 2, reusePercent: 200 / 19,
  });
  assert.deepEqual(reports.map(r => r.first.reason), [
    'unseen_prefix', 'other_replica_only', 'unseen_prefix', 'capacity',
  ]);
  assert.equal(reports.at(-1).first.minimumBlocks, 4);
  assert.equal(minimumFor(p, .5), 3);
  assert.equal(minimumFor(p, .51), 4);
  assert.equal(minimumFor(p, 0), 0);
});

test('no collision between different salts, models, adapters, scopes or key types', () => {
  const row = { hash_ids: ['1'], input_length: 3 };
  const rows = [row, { ...row, hash_ids: [1] }, ...['cache_salt', 'namespace', 'model', 'lora_id']
    .map(k => ({ ...row, [k]: 'x' }))];
  assert.equal(analyze(rows, 2).reusable, 0);
  assert.equal(analyze([...rows, row], 2).reusable, 2);
});

test('incorrect inputs fail with location, never with trace text', () => {
  const bad = [{}, null, { input_ids: [] }, { input_ids: [-2] }, { prompt_token_ids: [0.5] },
    { input_ids: [0], input_length: 2 }, { input_length: 32, hash_ids: [1] },
    { input_ids: [3], hash_ids: [] }, { hash_ids: [2 ** 53], input_length: 16 },
    { hash_ids: [0, 1], input_length: 16 }, { input_ids: [2], block_size: 9 },
    { input_ids: [2], replica: [] }, { input_ids: [2], model: {} }];
  for (const row of bad) assert.throws(() => analyze([row], 16), /Line 1/);
  assert.throws(() => profile(' \n\n{"private": broken}'), /^Error: Line 3: Invalid JSON$/);
  assert.throws(() => analyze([{ input_ids: [0] }, { input_length: 2, hash_ids: [1] }], 2), /mix/);
  assert.throws(() => profile('  \n'), /No requests/);
  assert.throws(() => createProfiler({ route: 0 }), /replicas/);
  assert.throws(() => createProfiler({ blockSize: 0 }), /Block size/);
  assert.throws(() => analyze([{ input_ids: [1, 2] }], 1, { maxBlocks: 1 }), /limit/);
  assert.throws(() => minimumFor({}, NaN));
  assert.throws(() => measure({}, -1));
});

test('invalid records cannot consume input, request or block budget after recovery', () => {
  const p = createProfiler({ blockSize: 1, maxBlocks: 4, maxRequests: 2 });
  const rows = [{ input_ids: [1, 2] }, { input_ids: [1, 3] }];
  assert.throws(() => p.push({ hash_ids: [1], input_length: 1, replica: {} }));
  p.push(rows[0]);
  for (const k of ['model', 'namespace', 'cache_salt', 'lora_id', 'replica']) {
    assert.throws(() => p.push({ input_ids: [3, 4], [k]: {} }));
  }
  assert.throws(() => p.push({ input_ids: [1, 2, 3] }), /Block limit/);
  p.push(rows[1]);
  assert.throws(() => p.push(rows[1]), /Request limit/);
  assert.deepEqual(p.finish(), analyze(rows, 1));
  assert.equal(measure(p.finish(), 5).reusePercent, 25);
  assert.deepEqual(profile(rows.map(r => JSON.stringify(r)).join('\r'), { blockSize: 1 }), p.finish());
});

test('different orders must be compared at the same capacity', () => {
  const one = { input_ids: [1, 2] }, two = { input_ids: [3, 4] };
  const a = analyze([one, one, two], 1), b = analyze([one, two, one], 1);
  assert.equal(measure(a, 1).reused, 1);
  assert.equal(measure(b, 1).reused, 0);
  assert.equal(measure(b, 3).reused, 1);
});

test('one-pass profiles match explicit LRU for 120 traces × 3 routings × 9 capacities', () => {
  let seed = 893434;
  const rand = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(n * seed / 2 ** 32);
  };
  for (let trial = 0; trial < 120; trial++) {
    const size = 1 + rand(5);
    const rows = Array.from({ length: 15 + rand(35) }, () => {
      const input_length = 1 + rand(47);
      const blocks = Array.from({ length: Math.ceil(input_length / size) }, () => rand(3));
      const fields = { replica: rand(3), cache_salt: rand(5) === 0 ? 'b' : 'a' };
      return trial % 2 ? { input_length, hash_ids: blocks, ...fields }
        : { input_ids: blocks.flatMap(x => Array(size).fill(x)).slice(0, input_length), ...fields };
    });
    for (const route of ['recorded', 'pooled', 2]) {
      let rowTotal = 0;
      const p = analyze(rows, size, { route, explainAt: 9, onRow: r => { rowTotal += r.reused; } });
      assert.equal(rowTotal, measure(p, 9).reused);
      for (const cap of [0, 1, 2, 4, 8, 9, 15, 33, 9999]) {
        const { capacity, reusePercent, ...actual } = measure(p, cap);
        assert.deepEqual(actual, replay(rows, size, cap, route), `trial ${trial}/${route}/${cap}`);
        assert.equal(Object.values(actual).reduce((a, b) => a + b), p.input);
        assert.ok(reusePercent >= 0 && reusePercent <= 100);
      }
    }
  }
});
