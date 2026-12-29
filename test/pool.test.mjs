import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createProfiler, measure } from '../lib/profile.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const run = (args, input) => spawnSync(process.execPath, ['cli.mjs', ...args], { input, cwd, encoding: 'utf8' });
const tokenRows = (...pairs) => pairs.map(([id, n]) => ({ input_ids: Array(n).fill(id) }));
const partial = tokenRows([1,17], [2,17], [1,17]);
const copies = tokenRows([2,16], [1,16], [1,16], [2,17]);

function inspect(rows, capacity, blockSize = 16, route = 'recorded') {
  const reports = [];
  const p = createProfiler({
    blockSize, route, explainAt: capacity, poolCapacity: capacity, onRow: r => reports.push(r),
  });
  rows.forEach((row, i) => p.push(row, i + 1));
  return { profile: p.finish(), reports };
}

test('a partially filled block consumes a slot during prefill, then goes to the front', () => {
  const { profile, reports } = inspect(partial, 2);
  assert.equal(measure(profile, 2).reused, 16);
  assert.deepEqual(profile.pool, {
    usableBlocksPerReplica: 2, reused: 0, reusePercent: 0, maxBlocksNeeded: 2,
    partialRequests: 3, duplicateWrites: 0, differingRequests: 1,
    firstDifference: { request: 3, lru: 16, prefill: 0 },
  });
  assert.deepEqual(reports[2].pool, { reused: 0, blocksNeeded: 2, partial: true, duplicateWrites: 0 });
  assert.equal(inspect(partial, 3).profile.pool.reused, 16);
  assert.equal(inspect(partial, 3).profile.pool.firstDifference, null);
  // Reuse A twice despite an intervening short prefill that never creates a full block.
  assert.equal(inspect(tokenRows([1,17],[1,17],[9,1],[1,17]), 2).profile.pool.reused, 32);
});

test('recomputing a full final block can retain two copies of the same prefix', () => {
  const { profile, reports } = inspect(copies, 2);
  assert.equal(measure(profile, 2).reused, 16);
  assert.equal(profile.pool.reused, 0);
  assert.equal(profile.pool.duplicateWrites, 1);
  assert.equal(reports[2].pool.duplicateWrites, 1);
  assert.equal(inspect(copies, 3).profile.pool.reused, 16);
  assert.equal(inspect(tokenRows([1,16],[1,16]), 1).profile.pool.duplicateWrites, 0);
  // It is also wrong to *always* subtract one from the ideal capacity.
  const result = inspect(tokenRows([1,16],[2,16],[1,17]), 2).profile;
  assert.equal(result.pool.reused, 16);
  assert.equal(measure(result, 1).reused, 0);
});

test('oversized input fails before any mutation and a huge budget stays sparse', () => {
  const p = createProfiler({ poolCapacity: 2 });
  p.push(partial[0]);
  const before = p.finish();
  assert.throws(() => p.push({ input_ids: Array(33).fill(123) }, 99),
    /^Error: Line 99: Prefill needs 3 usable blocks but the pool has 2/);
  assert.deepEqual(p.finish(), before);
  p.push(partial[0]);
  assert.equal(p.finish().pool.reused, 16);
  assert.equal(inspect(copies, Number.MAX_SAFE_INTEGER).profile.pool.reused, 16);
  for (const cap of [0, -1, Infinity, 1.2, '2', null]) {
    assert.throws(() => createProfiler({ poolCapacity: cap }));
  }
  const plain = createProfiler();
  plain.push(partial[0]);
  assert(!('pool' in plain.finish()));
});

// Direct reference, only for tiny pools. Represent *every* physical slot in
// one array, including empties. Find the oldest-written live copy by scanning
// the queue, allocate slots from the head, and explicitly release each slot.
function slow(rows, capacity, size, route) {
  const replicas = new Map();
  let written = 0;
  return rows.map((row, index) => {
    const r = route === 'recorded' ? row.replica : route === 'pooled' ? 0 : index % route;
    if (!replicas.has(r)) replicas.set(r, Array(capacity).fill(null));
    const slots = replicas.get(r);
    const n = row.input_length;
    const keys = [];
    for (let end = size; end <= n; end += size) {
      keys.push(JSON.stringify([row.cache_salt, row.hash_ids.slice(0, end / size)]));
    }
    const held = [];
    for (const key of keys) {
      if ((held.length + 1) * size >= n) break;
      const chosen = slots.filter(s => s?.key === key).sort((a,b) => a.written - b.written)[0];
      if (!chosen) break;
      held.push(...slots.splice(slots.indexOf(chosen), 1));
    }
    const reused = held.length * size;
    const blocksNeeded = Math.ceil(n / size), partial = n % size !== 0;
    slots.splice(0, blocksNeeded - held.length);
    let duplicateWrites = 0;
    for (const key of keys.slice(held.length)) {
      if (slots.some(s => s?.key === key)) duplicateWrites++;
      held.push({ key, written: ++written });
    }
    if (partial) slots.unshift(null);
    slots.push(...held.reverse());
    assert.equal(slots.length, capacity);
    return { reused, blocksNeeded, partial, duplicateWrites };
  });
}

test('randomized physical slots, duplicate order, salts and independent replicas', () => {
  let state = 793;
  const next = max => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 8) % max;
  for (let trial = 0; trial < 120; trial++) {
    const size = [1,2,4,16][trial % 4];
    const capacity = 1 + next(9);
    const rows = Array.from({length: 80}, () => {
      const depth = 1 + next(capacity);
      const n = depth * size - (next(2) ? 0 : next(size));
      return {
        input_length: n, hash_ids: Array.from({length: Math.floor(n/size)}, () => next(2)),
        replica: next(3), cache_salt: next(4) ? null : 'a',
      };
    });
    for (const route of ['pooled', 'recorded', 2]) {
      const expected = slow(rows, capacity, size, route);
      const { reports, profile } = inspect(rows, capacity, size, route);
      assert.deepEqual(reports.map(x => x.pool), expected);
      assert.equal(profile.pool.reused, expected.reduce((s,x) => s + x.reused, 0));
      assert.equal(profile.pool.duplicateWrites, expected.reduce((s,x) => s + x.duplicateWrites, 0));
      assert.equal(profile.pool.differingRequests, reports.filter(x => x.pool.reused !== x.reused).length);
      const first = reports.find(x => x.pool.reused !== x.reused);
      assert.deepEqual(profile.pool.firstDifference,
        first ? { request: first.request, lru: first.reused, prefill: first.pool.reused } : null);
    }
  }
});

test('the opt-in CLI gate measures the pool and rejects infeasible or ambiguous inputs', () => {
  const args = ['examples/partial.jsonl', '--check-pool', '--min-reuse', '30', '--capacity'];
  const result = run([...args, '2', '--explain', '--json']);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.pool.reused, 0);
  assert.equal(report.points[0].reused, 16);
  assert.equal(report.requestsAtFirstCapacity[2].pool.reused, 0);
  assert.deepEqual(report.gate, { minimumPercent: 30, passed: false, metric: 'pool' });
  assert.equal(run([...args, '3']).status, 0);
  assert.match(run([...args, '2']).stdout, /first at #3 \(LRU 16 vs prefill 0 tokens\)/);
  const secret = '{"hash_ids":["private","hidden"],"input_length":17}\n';
  const good = run(['-', '--check-pool', '--capacity', '2', '--explain'], secret);
  assert.equal(good.status, 0);
  assert.doesNotMatch(good.stdout + good.stderr, /private|hidden/);
  for (const flags of [[], ['--capacity','0'], ['--capacity','1'], ['--capacity','2,3'],
    ['--kv-layout','qwen3-8b','--kv-gib','8'], ['--capacity','2','--csv']]) {
    const bad = run(['-', '--check-pool', ...flags], secret);
    assert.equal(bad.status, 2);
    assert.equal(bad.stdout, '');
    assert.doesNotMatch(bad.stderr, /private|hidden/);
  }
});
