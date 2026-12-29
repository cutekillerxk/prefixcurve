import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { consumeChat } from '../lib/chat.mjs';

function run(args, input = '', extra = {}) {
  return spawnSync(process.execPath, ['cli.mjs', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8',
    env: { ...process.env, ...extra }, input, timeout: 15000,
  });
}
const packet = ['row', 2, { input_ids: [11, 17], cache_salt: 'private-scope' }];
const done = ['done', 1];
const stream = (packets, status = 0) => {
  const seen = [];
  return consumeChat(packets.map(x => JSON.stringify(x)), Promise.resolve(status),
    (...args) => seen.push(args)).then(() => seen);
};

test('chat input requires a complete stream and a clean child exit', async () => {
  assert.deepEqual(await stream([packet, done]), [[packet[2], 2, 1]]);
  for (const [items, code] of [
    [[packet], 0], [[packet, done], 2], [[packet, done], null],
    [[packet, ['done', 3]], 0], [[packet, packet, ['done', 2]], 0],
    [[packet, done, packet], 0], [[packet, ['error', 3, 'private-scope']], 2],
  ]) {
    await assert.rejects(stream(items, code), /Chat conversion stopped/);
  }
  await assert.rejects(stream([packet, ['error', 4, 'template']], 2), /Line 4: The local tokenizer/);
  await assert.rejects(consumeChat(['private-text'], Promise.resolve(0), () => {}),
    e => !/private/.test(e.message));
});

test('missing optional Python fails a gate without producing output', () => {
  const out = run(['-', '--tokenizer', '.', '--min-reuse', '0', '--json'], 'private-text',
    { PREFIXCURVE_PYTHON: 'prefixcurve-missing-test-interpreter-noexecutable' });
  assert.equal(out.status, 2);
  assert.match(out.stderr, /PREFIXCURVE_PYTHON/);
  assert.equal(out.stdout, '');
  assert.doesNotMatch(out.stderr, /private/);
  for (const bad of [['--tokenizer'], ['--tokenizer', 'package.json'], ['--tokenizer', '.', '--tokenizer', '.']]) {
    assert.equal(run(['-', ...bad]).status, 2);
  }
});

test('the optional comparison uses nonblank request numbers and never prints trace values', () => {
  const records = [
    { input_ids: [7010, 7011, 7012, 7013, 7014], replica: 'private-1', cache_salt: 'key-1' },
    { prompt_token_ids: [7010, 7011, 7012, 7013, 9015], replica: 'private-2', cache_salt: 'key-2' },
  ];
  const input = '\n' + records.map(r => JSON.stringify(r)).join('\n\n');
  const args = ['-', '--block-size', '4', '--compare', '2,1', '--route', 'pooled'];
  const out = run([...args, '--json', '--explain'], input);
  assert.equal(out.status, 0);
  assert.deepEqual(JSON.parse(out.stdout).comparison, {
    referenceRequest: 2, candidateRequest: 1, referenceTokens: 5, candidateTokens: 5,
    commonTokens: 4, firstDifferenceToken: 5, difference: 'token', sharedFullBlocks: 1,
    potentialReuseBlocks: 0, changedIsolationFields: ['cache_salt'], sameRecordedReplica: false,
  });
  const human = run(args, input);
  assert.match(human.stdout, /first difference: 5/);
  assert.match(human.stdout, /Changed isolation fields: cache_salt/);
  assert.doesNotMatch(human.stdout + out.stdout, /7010|9015|key-|private/);
  for (const pair of ['1,1', '2', '1,2,3', '1,0', '-2,1', '1,3', '1,2.1']) {
    assert.equal(run(['-', '--compare', pair], input).status, 2);
  }
  for (const flags of [['--csv'], ['--compare', '1,2']]) {
    assert.equal(run([...args, ...flags], input).status, 2);
  }
  const hashes = '{"hash_ids":["private"],"input_length":5}\n'.repeat(2);
  assert.equal(run(args, hashes).status, 2);
  const message = run(['-'], '{"messages":[{"role":"user","content":"private-info"}]}');
  assert.equal(message.status, 2);
  assert.match(message.stderr, /--tokenizer/);
  assert.doesNotMatch(message.stderr, /private/);
});
