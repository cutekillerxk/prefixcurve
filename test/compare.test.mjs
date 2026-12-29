import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createComparison } from '../lib/compare.mjs';
import { createProfiler } from '../lib/profile.mjs';
import { replay } from '../scripts/oracle.mjs';

function compare(rows, pair = [1, 2], blockSize = 4) {
  const profiler = createProfiler({ blockSize, route: 'pooled' });
  const comparison = createComparison(pair, blockSize);
  rows.forEach((row, i) => {
    profiler.push(row);
    comparison.observe(i + 1, row);
  });
  return comparison.finish();
}

test('locate differences inside a block and in the unprobed last token', () => {
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (const position of [1, 5, 8, 9]) {
    const changed = ids.slice();
    changed[position - 1] = 0;
    const result = compare([{ input_ids: ids }, { prompt_token_ids: changed }]);
    assert.equal(result.difference, 'token');
    assert.equal(result.firstDifferenceToken, position);
    assert.equal(result.commonTokens, position - 1);
    assert.equal(result.sharedFullBlocks, Math.floor((position - 1) / 4));
    assert.equal(result.potentialReuseBlocks, result.sharedFullBlocks);
  }
});

test('pair direction selects which request needs the final token for logits', () => {
  const rows = [
    { input_ids: [1, 2, 3, 4], replica: 'west' },
    { input_ids: [5] },
    { input_ids: [1, 2, 3, 4, 5], replica: 'east' },
  ];
  assert.deepEqual(compare(rows, [1, 3]), {
    referenceRequest: 1, candidateRequest: 3, referenceTokens: 4, candidateTokens: 5,
    commonTokens: 4, firstDifferenceToken: 5, difference: 'reference_end',
    sharedFullBlocks: 1, potentialReuseBlocks: 1, changedIsolationFields: [],
    sameRecordedReplica: false,
  });
  assert.deepEqual(compare(rows, [3, 1]), {
    referenceRequest: 3, candidateRequest: 1, referenceTokens: 5, candidateTokens: 4,
    commonTokens: 4, firstDifferenceToken: 5, difference: 'candidate_end',
    sharedFullBlocks: 1, potentialReuseBlocks: 0, changedIsolationFields: [],
    sameRecordedReplica: false,
  });
});

test('identical tokens retain the lookup limit and missing fields use profiler defaults', () => {
  for (const [n, potential] of [[1, 0], [16, 0], [17, 1], [32, 1], [33, 2]]) {
    const ids = Array(n).fill(0);
    const result = compare([{ input_ids: ids, replica: 0 }, {
      prompt_token_ids: ids, replica: null, model: null, namespace: null, cache_salt: null, lora_id: null,
    }], [1, 2], 16);
    assert.equal(result.firstDifferenceToken, null);
    assert.equal(result.difference, 'identical');
    assert.equal(result.commonTokens, n);
    assert.equal(result.sharedFullBlocks, Math.floor(n / 16));
    assert.equal(result.potentialReuseBlocks, potential);
    assert.deepEqual(result.changedIsolationFields, []);
    assert.equal(result.sameRecordedReplica, true);
  }
});

test('report only isolation key names and derived values, preserving typed identifiers', () => {
  const a = {
    input_ids: Array(9).fill(999999), model: 'private-model', namespace: 'private-namespace',
    cache_salt: 'private-salt', lora_id: 7, replica: 0, text: 'private-prompt',
  };
  const b = { ...a, model: null, namespace: '', cache_salt: 0, lora_id: '7', replica: '0' };
  assert.deepEqual(compare([a, b]), {
    referenceRequest: 1, candidateRequest: 2, referenceTokens: 9, candidateTokens: 9,
    commonTokens: 9, firstDifferenceToken: null, difference: 'identical',
    sharedFullBlocks: 2, potentialReuseBlocks: 0,
    changedIsolationFields: ['model', 'namespace', 'cache_salt', 'lora_id'],
    sameRecordedReplica: false,
  });
});

test('callers can reuse a row and token buffer while the comparison is pending', () => {
  const pair = createComparison([2, 1], 1);
  const row = { input_ids: [8, 8], cache_salt: 1 };
  pair.observe(1, row);
  row.input_ids[1] = 9;
  row.cache_salt = 2;
  pair.observe(2, row);
  row.input_ids[0] = 1;
  assert.equal(pair.finish().firstDifferenceToken, 2);
  assert.deepEqual(pair.finish().changedIsolationFields, ['cache_salt']);
});

test('reject unavailable pairs, block-only traces and invalid recorded replicas privately', () => {
  const a = { input_ids: [1], model: 'private' };
  for (const pair of [[1, 2], [2, 1], [2, 3]]) {
    assert.throws(() => compare([a], pair), /^Error: --compare requires both selected requests to exist in the trace$/);
  }
  assert.throws(() => compare([{ hash_ids: ['private'], input_length: 4 }], [2, 3]),
    /^Error: --compare requires input_ids or prompt_token_ids\. Token positions are unavailable with hash_ids\.$/);
  assert.throws(() => compare([{ ...a, replica: ['private'] }, a]),
    /^Error: --compare requires a string or safe integer for the recorded replica$/);
});

test('potential reuse matches a direct two-request replay with pooled routing and ample space', () => {
  const rows = Array.from({ length: 17 }, (_, i) => ({
    input_ids: Array.from({ length: i + 1 }, (_, j) => j === 5 ? i % 2 : j),
    replica: i % 3, namespace: i % 5 ? null : 'other',
  }));
  for (const size of [1, 2, 4, 8, 16]) {
    for (const a of rows) for (const b of rows) {
      const result = compare([b, a], [2, 1], size);
      assert.equal(result.potentialReuseBlocks * size, replay([a, b], size, 17, 'pooled').reused);
    }
  }
});
