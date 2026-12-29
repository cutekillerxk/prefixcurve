import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromGiB, kvLayout, parseLayout, presets } from '../lib/kv.mjs';

const qwen2 = kvLayout(presets['qwen2.5-7b']);
const qwen3 = kvLayout(presets['qwen3-8b']);

test('8 GiB payload under two published GQA shapes uses KV heads, not query heads', () => {
  assert.equal(qwen2.bytesPerToken, 56 * 1024);
  assert.equal(qwen3.bytesPerToken, 144 * 1024);
  for (const [layout, blocks, left] of [[qwen2, 292, 16], [qwen3, 113, 56]]) {
    const plan = fromGiB(layout, 512, '8');
    assert.equal(plan.capacity, blocks);
    assert.equal(plan.unusedBytes, left * 1024**2);
    assert.equal(plan.capacity * plan.bytesPerBlock + plan.unusedBytes, 8 * 1024**3);
  }
});

test('whole blocks only, including either side of an exact decimal boundary', () => {
  // 512 × 56 KiB = 28 MiB = 0.02734375 GiB.
  for (const [value, expected] of [['0', 0], ['0.027343749999', 0], ['0.02734375', 1], ['0.027343750001', 1]]) {
    assert.equal(fromGiB(qwen2, 512, value).capacity, expected);
  }
  for (const bad of ['-1', '1e3', 'nan', '', 'Infinity', '1000001', '1.1234567890123']) {
    assert.throws(() => fromGiB(qwen2, 16, bad));
  }
});

test('supports explicit dimensions and disabled windows while declining incompatible or incomplete configs', () => {
  const config = { ...presets['qwen2.5-7b'], sliding_window: 131072, use_sliding_window: false };
  assert.deepEqual(parseLayout(JSON.stringify(config)), qwen2);
  const padded = { ...config, head_dim: 96, layer_types: Array(28).fill('full_attention') };
  assert.equal(kvLayout(padded).bytesPerToken, 2 * 28 * 4 * 96 * 2);
  for (const diff of [
    { model_type: 'unknown' }, { head_dim: -1 }, { num_key_value_heads: 0 },
    { num_key_value_heads: 3 }, { num_attention_heads: 27 }, { num_hidden_layers: 2**53 },
    { hidden_size: 1 }, { use_sliding_window: true }, { layer_types: ['linear_attention'] },
    { kv_lora_rank: 128 }, { is_encoder_decoder: true }, { head_size_v: 256 },
  ]) assert.throws(() => kvLayout({ ...config, ...diff }));
  assert.throws(() => parseLayout('{"private_source":broken}'), /^Error: Expected a UTF-8 model config\.json\.$/);
});
