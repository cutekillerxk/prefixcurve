import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { expand } from '../lib/samples.mjs';
import { measure, minimumFor } from '../lib/profile.mjs';

function sample(name) {
  return JSON.parse(readFileSync(new URL(`../samples/${name}.json`, import.meta.url)));
}
test('every embedded curve reproduces its reference points and threshold', () => {
  for (const row of sample('benchmarks').results) {
    const p = expand(sample(`${row.dataset}-${row.replicas}`));
    for (const point of row.points) assert.deepEqual(measure(p, point.capacity), point);
    assert.equal(minimumFor(p, .95), row.at95);
  }
});
