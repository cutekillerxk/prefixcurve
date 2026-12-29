# From a KV payload budget to a retention curve

[Open the calculator](https://cutekillerxk.github.io/prefixcurve/#memory) · [中文演示](https://cutekillerxk.github.io/prefixcurve/?lang=zh#memory) · [Serial cache model](model.md)

Use the bytes left for retaining prefix data on **one replica**. Subtract model weights, active requests, workspace, block tables, padding and other overhead first. When the serving engine reports a usable block count, enter it directly. This calculator only converts raw tensor dimensions into a whole-block budget.

## An 8 GiB example

Take the same [Mooncake tool and agent trace](benchmark.md) with 23,608 requests, a single replica and 512-token block IDs. Each row below uses a different example layout for the KV tensors. The trace, ordering and lookup rules are fixed.

| Example layout | Layers | KV heads | Head dimension | KV per token | KV per block | Whole blocks | Left over | Reused input tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Qwen2.5-7B-Instruct](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct/blob/main/config.json) | 28 | 4 | 128 | 56 KiB | 28 MiB | [292](https://cutekillerxk.github.io/prefixcurve/?blocks=292) | 16 MiB | 70,209,536 (34.60%) |
| [Qwen3-8B](https://huggingface.co/Qwen/Qwen3-8B/blob/main/config.json) | 36 | 8 | 128 | 144 KiB | 72 MiB | [113](https://cutekillerxk.github.io/prefixcurve/?blocks=113) | 56 MiB | 64,932,352 (32.00%) |

The original trace supplies block identities. These shapes are hypothetical for that trace. Neither model was served or retokenized. Only retention capacity changes. No latency, throughput or GPU utilization was measured.

## Arithmetic

The [vLLM attention cache specification](https://docs.vllm.ai/en/v0.10.0/api/vllm/v1/kv_cache_interface.html) describes per-layer block data. For the [uniform full-attention case](https://github.com/vllm-project/vllm/blob/main/docs/design/hybrid_kv_cache_manager.md), multiply by the number of layers. Each layer stores keys and values with the same dimensions. A 16-bit element occupies two bytes. Use the number of key/value heads, which can be smaller than the number of query heads.

```text
bytes per token = 2 × layers × KV heads × head dimension × 2 bytes
bytes per block = bytes per token × tokens per block
capacity        = floor(floor(GiB × 2^30) / bytes per block)
```

For Qwen2.5-7B, `2 × 28 × 4 × 128 × 2 = 57,344` bytes per token. A 512-token block uses 29,360,128 bytes. Exactly 0.02734375 GiB fits one such block. The next smaller budget of 0.027343749999 GiB fits zero. [The conversion](../lib/kv.mjs) uses integer division to preserve that distinction.

## Reproduce

Use Node.js 20+ and Python 3.10+. Only the first command downloads public traces, with the revisions and checksums documented in [the benchmark](benchmark.md).

```sh
npm run benchmark
node cli.mjs .cache/toolagent.jsonl --block-size 512 --route pooled --kv-layout qwen2.5-7b --kv-gib 8 --json
node cli.mjs .cache/toolagent.jsonl --block-size 512 --route pooled --kv-layout qwen3-8b --kv-gib 8 --json
python scripts/verify_memory.py
```

The Python check uses `divmod` and a separate OrderedDict replay. It compares whole blocks, unused bytes and all five token buckets for each row. No model weights or serving GPU are needed.

## Your own configuration

Pass `--kv-layout ./config.json --kv-gib 8` instead of `--capacity`. Accepts one decimal budget from 0 to 1,000,000 GiB, up to twelve fractional places. The browser applies the resulting whole-block count to the current curve. Changing block size changes the conversion. The JSON report includes a `kv` object with numeric dimensions, budget bytes, unused bytes and resulting blocks. It does not contain the file path or the full configuration.

Only the direct `llama`, `qwen2` and `qwen3` text layouts are accepted. Supply `num_hidden_layers`, `num_attention_heads`, `num_key_value_heads` and either `head_dim` or a divisible `hidden_size`. An explicit head dimension takes precedence. Both presets use unsharded BF16/FP16 KV. Model weight precision does not determine runtime cache precision.

Known incompatible fields are rejected, but a config file cannot describe every runtime optimization. For sliding windows, mixed attention, MLA, asymmetric key/value sizes, quantized caches, layer sharing, tensor or pipeline parallelism, use a measured block count. The model covers retained input prefixes only.
