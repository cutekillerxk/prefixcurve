// Uniform, unsharded full attention, equal K/V dimensions and two bytes
// per element. This is a payload calculation, not an allocator model.
export const presets = {
  'qwen2.5-7b': { model_type: 'qwen2', num_hidden_layers: 28, num_attention_heads: 28,
    num_key_value_heads: 4, hidden_size: 3584 },
  'qwen3-8b': { model_type: 'qwen3', num_hidden_layers: 36, num_attention_heads: 32,
    num_key_value_heads: 8, hidden_size: 4096, head_dim: 128 },
};
export const configLimit = 1024 * 1024;
const positive = n => Number.isSafeInteger(n) && n > 0;

export function kvLayout(config) {
  if (!['llama', 'qwen2', 'qwen3'].includes(config?.model_type)
    || config.is_encoder_decoder || config.kv_lora_rank != null || config.attention_chunk_size != null
    || config.use_sliding_window || (config.sliding_window != null && config.use_sliding_window !== false)
    || (config.layer_types != null && (!Array.isArray(config.layer_types)
      || config.layer_types.length !== config.num_hidden_layers
      || config.layer_types.some(kind => kind !== 'full_attention')))) {
    throw new Error('Use uniform full-attention llama, qwen2 or qwen3 text configurations only.');
  }
  const { num_hidden_layers: layers, num_key_value_heads: kvHeads, num_attention_heads: heads } = config;
  const headDim = config.head_dim ?? (positive(config.hidden_size) ? config.hidden_size / heads : NaN);
  if (![layers, kvHeads, heads, headDim].every(positive) || heads % kvHeads
    || (config.head_size_v != null && config.head_size_v !== headDim)) {
    throw new Error('Check layer count, KV heads, attention heads and head dimensions.');
  }
  const bytesPerToken = 2 * layers * kvHeads * headDim * 2;
  if (!positive(bytesPerToken)) throw new Error('KV dimensions exceed the supported range.');
  return { layers, kvHeads, headDim, bytesPerElement: 2, bytesPerToken };
}

export function parseLayout(text) {
  let config;
  try { config = JSON.parse(text); }
  catch { throw new Error('Expected a UTF-8 model config.json.'); }
  return kvLayout(config);
}

export function fromGiB(layout, blockSize, gib) {
  const bytesPerBlock = layout.bytesPerToken * blockSize;
  if (!positive(blockSize) || !positive(bytesPerBlock)) throw new Error('Invalid KV block size.');
  // Convert decimal GiB to whole bytes exactly, including values near a block boundary.
  if (!/^\d{1,7}(?:\.\d{1,12})?$/.test(gib) || Number(gib) > 1_000_000) {
    throw new Error('Use 0–1,000,000 GiB with up to 12 decimal places.');
  }
  const [whole, fraction = ''] = String(gib).split('.');
  const bytes = BigInt(whole + fraction) * (1n << 30n) / (10n ** BigInt(fraction.length));
  const capacity = Number(bytes / BigInt(bytesPerBlock));
  return { ...layout, bytesPerBlock, budgetBytes: Number(bytes), capacity,
    unusedBytes: Number(bytes % BigInt(bytesPerBlock)) };
}
