import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

function run(args, input) {
  return spawnSync(process.execPath, ['cli.mjs', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', input,
  });
}
test('explain and CI gate use first capacity and never emit input IDs', () => {
  const input = '{"hash_ids":["example-private"],"input_length":17,"model":"secret"}\n'.repeat(2);
  const result = run(['-', '--capacity', '0,1', '--min-reuse', '1', '--explain', '--json'], input);
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.points[1].reused, 16);
  assert.equal(report.requestsAtFirstCapacity[1].first.minimumBlocks, 1);
  assert.equal(report.gate.passed, false);
  assert.doesNotMatch(result.stdout, /secret|private/);
  assert.equal(run(['-', '--capacity', '1', '--min-reuse', '47'], input).status, 0);
});

test('CSV includes capacity breakpoints plus selected budgets and no sensitive values', () => {
  const input = '{"hash_ids":["private"],"input_length":17,"namespace":"secret"}\n'.repeat(2);
  const result = run(['-', '--csv', '--capacity', '2,9,9'], input);
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /secret|private/);
  const rows = result.stdout.trim().split(/\r?\n/).slice(1).map(row => row.split(',').map(Number));
  assert.deepEqual(rows.map(r => [r[0], r[4]]), [[0,0], [1,16], [2,16], [9,16]]);
  for (const flag of ['--json', '--explain']) assert.equal(run(['-', '--csv', flag], input).status, 2);
});

test('a raw payload budget runs the same LRU query as its equivalent capacity', () => {
  const input = '{"hash_ids":["alpha"],"input_length":513}\n'.repeat(2);
  const args = ['-', '--block-size', '512', '--json'];
  const kv = ['--kv-layout', 'qwen2.5-7b', '--kv-gib', '8'];
  const result = run([...args, ...kv], input);
  assert.equal(result.status, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.kv.capacity, 292);
  assert.deepEqual(plan.points, JSON.parse(run([...args, '--capacity', '292'], input).stdout).points);
  for (const bad of [kv.slice(0,2), kv.slice(2), [...kv,'--capacity','512'], ['--kv-layout','package.json','--kv-gib','1']]) {
    assert.equal(run([...args, ...bad], input).status, 2);
  }
});

test('human report, help and invalid inputs have distinct outcomes', () => {
  const result = run(['examples/small.jsonl', '--block-size', '4', '--explain', '--capacity', '2,3']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /needs 3 blocks/);
  assert.equal(run(['--help']).status, 0);
  assert.equal(run(['missing-file.jsonl']).status, 2);
  assert.equal(run(['-', '--capacity', '1,'], 'oops').status, 2);
  const bad = run(['-'], 'this-is-sensitive');
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /sensitive/);
});
