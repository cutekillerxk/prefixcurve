// Compare complete sweeps from the same parsed Mooncake rows. The reference
// interns trie nodes once per sweep and uses O(1) array-based LRU promotions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createProfiler, measure } from '../lib/profile.mjs';

const bytes = readFileSync(process.argv[2] ?? '.cache/toolagent.jsonl');
const digest = createHash('sha256').update(bytes).digest('hex');
assert.equal(digest, '48a2db1a13d3bc05e6330140c64f604ba366df20d3c9e128b5c35a01c1fa5f71',
  'Expected the pinned Mooncake FAST25 toolagent_trace.jsonl from npm run benchmark');
const rows = bytes.toString().trim().split('\n').map(JSON.parse);
const blockSize = 512;

function encode() {
  let lastID = 0;
  const root = new Map();
  const trace = rows.map(({ hash_ids, input_length }) => {
    const path = new Int32Array(Math.floor(input_length / blockSize));
    let branch = root;
    for (let i = 0; i < path.length; i++) {
      const label = hash_ids[i];
      if (!branch.has(label)) branch.set(label, { id: ++lastID, next: new Map() });
      const node = branch.get(label);
      path[i] = node.id;
      branch = node.next;
    }
    return { path, eligible: Math.floor((input_length - 1) / blockSize) };
  });
  return { trace, lastID };
}

// ID zero is a list sentinel. next[0] is MRU and prev[0] is LRU.
function replay({ trace, lastID }, capacity) {
  const prev = new Int32Array(lastID + 1);
  const next = new Int32Array(lastID + 1);
  const resident = new Uint8Array(lastID + 1);
  let size = 0, hits = 0;
  function unlink(id) {
    next[prev[id]] = next[id];
    prev[next[id]] = prev[id];
  }
  for (const { path, eligible } of trace) {
    for (let i = 0; i < eligible && resident[path[i]]; i++) hits++;
    for (let i = path.length - 1; i >= 0; i--) {
      const id = path[i];
      if (resident[id]) unlink(id);
      else {
        if (size === capacity) {
          const tail = prev[0];
          resident[tail] = 0;
          unlink(tail);
        } else size++;
        resident[id] = 1;
      }
      prev[id] = 0;
      next[id] = next[0];
      prev[next[0]] = id;
      next[0] = id;
    }
  }
  return hits * blockSize;
}

function explicit(budgets) {
  const prepared = encode();
  return budgets.map(n => replay(prepared, n));
}
function indexed(budgets) {
  const state = createProfiler({ route: 'pooled', blockSize });
  for (const row of rows) state.push(row);
  const profile = state.finish();
  return budgets.map(n => measure(profile, n).reused);
}
function timed(run, budgets) {
  const start = performance.now();
  const hits = run(budgets);
  return { hits, ms: performance.now() - start };
}
const samples = 7;
function summarize(values) {
  values.sort((a,b) => a-b);
  return [values[0], values[(samples-1)/2], values.at(-1)].map(n => +n.toFixed(1));
}
console.log(`Node ${process.version} ${process.platform}/${process.arch}, ${rows.length} requests, ms [min, median, max]`);
for (const n of [1, 8, 32, 128]) {
  const budgets = n === 1 ? [1024] : Array.from({ length: n }, (_,i) =>
    Math.round(128 * 2 ** (i * 10 / (n - 1))));
  assert.equal(new Set(budgets).size, n);
  assert.deepEqual(explicit(budgets), indexed(budgets));
  const base = [], curve = [];
  for (let i = 0; i < samples; i++) {
    const first = timed(i % 2 ? indexed : explicit, budgets);
    const second = timed(i % 2 ? explicit : indexed, budgets);
    assert.deepEqual(first.hits, second.hits);
    base.push(i % 2 ? second.ms : first.ms);
    curve.push(i % 2 ? first.ms : second.ms);
  }
  console.log(JSON.stringify({ budgets: n, explicit: summarize(base), indexed: summarize(curve) }));
}
