import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSelected } from '../web/read-file.mjs';

function fixture(failures, name = 'NotFoundError', lastModified = 1000) {
  const error = new DOMException('read failed', name);
  const file = {
    calls: 0, lastModified, error,
    async arrayBuffer() {
      if (++this.calls <= failures) throw error;
      return new Uint8Array([7, 41]).buffer;
    },
  };
  return file;
}

test('recover a transient read of an unchanged whole-second extraction', async () => {
  const file = fixture(2);
  assert.deepEqual([...new Uint8Array(await readSelected(file))], [7, 41]);
  assert.equal(file.calls, 3);
});

test('a missing file stops, and an unrelated error or abandoned read is not retried', async () => {
  const missing = fixture(Infinity);
  await assert.rejects(readSelected(missing), error => error === missing.error);
  assert(missing.calls <= 16);
  for (const file of [fixture(1, 'NotReadableError'), fixture(1, 'NotFoundError', 1001)]) {
    await assert.rejects(readSelected(file), error => error === file.error);
    assert.equal(file.calls, 1);
  }
  const cancelled = fixture(1);
  await assert.rejects(readSelected(cancelled, () => false));
  assert.equal(cancelled.calls, 1);
});
