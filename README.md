# PrefixCurve

**How many KV cache blocks would actually help your workload?** Replay token IDs once, explore every LRU capacity and see where a prompt stops matching. Token traces run locally in a browser or Node.js without runtime packages. An optional Python adapter accepts text chats. No model weights or GPU are needed.

[Open the interactive profiler](https://cutekillerxk.github.io/prefixcurve/) · [Offline HTML](https://github.com/cutekillerxk/prefixcurve/releases/latest/download/prefixcurve.html) · [中文](README.zh-CN.md) · [Model and limits](docs/model.md) · [Reproduce the benchmark](docs/benchmark.md)

[Move one ticket ID in eight prompts](https://cutekillerxk.github.io/prefixcurve/#chat). Both runs have 792 input tokens. Putting a different ID before the instructions gives zero reuse at 16 tokens per block. Putting it after them gives 448 reused tokens in an eight-slot pool. Four blocks store the shared prefix, and the largest prefill takes seven slots. Change the budget and block size in the browser to see why.

[![Interactive cache sizing curve, token breakdown and equal-budget routing comparison](docs/profiler.png)](https://cutekillerxk.github.io/prefixcurve/)

## What can a bigger cache fix?

On the [Mooncake FAST’25 tool and agent trace](https://github.com/kvcache-ai/Mooncake/tree/3cca71daccf2a7afb8fe3f0295358f70e3a69fdb/FAST25-release/traces), one 1,024-block cache reuses **35.25%** of input tokens in this serial model. Another **44,201,472 tokens** had a matching prefix earlier on that replica but fell outside the budget. Raising the budget can recover those. It cannot recover the 81,894,400 tokens in new prefixes.

Try [the same budget on conversations](https://cutekillerxk.github.io/prefixcurve/?trace=conversation&blocks=1024). The modeled reuse drops to **4.61%**. Toggle routing and check the equal-budget table before comparing replicas.

**Have GiB instead of block counts?** [Convert a raw KV budget](https://cutekillerxk.github.io/prefixcurve/#memory). At 512 tokens per block, 8 GiB of unsharded 16-bit KV payload fits 292 full blocks with the Qwen2.5-7B layout or 113 with Qwen3-8B. You can also choose a local text `config.json`. [Formula, reproduction and unsupported layouts](docs/memory.md).

The motivation comes from [vLLM’s offline analysis discussion](https://github.com/vllm-project/vllm/issues/47993) and [the difficulty of explaining cache misses](https://github.com/vllm-project/vllm/issues/60044). PrefixCurve answers a narrower question using the history in a trace. Production eviction, scheduler timing, output tokens, latency and throughput require separate measurements.

**When to use the index.** Direct LRU replay was faster for one budget in our [seven-run timing comparison](docs/benchmark.md#when-does-it-pay-to-build-the-index). For 128 budgets on the same workload, median analysis time was 426.4 ms for repeated replay and 67.1 ms for the indexed sweep. Reproduce with `npm run benchmark` and `node scripts/sweep.mjs`.

## Try six requests

With Node.js 20+ and Git installed, run these commands from the checkout. No install step is needed.

```sh
git clone https://github.com/cutekillerxk/prefixcurve.git
cd prefixcurve
node cli.mjs examples/small.jsonl --block-size 4 --capacity 2,3 --explain
```

```text
Blocks/replica    Reused tokens    Capacity misses     Reuse %
             2                8                  4       17.78%
             3               12                  0       26.67%
```

Request 4 can reuse the first block. Its second block needs three slots. Request 2 goes to a different replica and has no local history. Request 6 ends exactly on a block boundary and needs its final token computed.

You can also install the [release tarball](https://github.com/cutekillerxk/prefixcurve/releases/latest) with `npm install -g ./prefixcurve-0.5.0.tgz` and run `prefixcurve --help`. To work offline without Node.js, download `prefixcurve.html`, disconnect and open the file in a browser. Choose **Open local trace → Fill example → Analyze trace** and enter a budget of 2 blocks to reproduce the first row.

## Will the whole prefill fit?

[Follow three 17-token prompts](https://cutekillerxk.github.io/prefixcurve/#pool) through a two-slot pool. A and B each leave one reusable 16-token block. The LRU curve predicts a hit when A returns. In a serial prefill, B's extra token takes the other slot and evicts A. The pool reuses **0 of 51 tokens**. Give it a third slot and it reuses 16.

Can you recover the hit without adding memory? [Keep two slots and shorten B by one token](https://cutekillerxk.github.io/replay-notes/?lang=en#cache/2/16). B no longer needs a partial block. The last request reuses 16 tokens at the original capacity.

```sh
node cli.mjs examples/partial.jsonl --capacity 2 --check-pool --explain
```

Use `--check-pool` with one positive number of usable slots per replica. The report compares both models and locates the first request that differs. In this mode `--min-reuse` gates the pool. An input too large for the pool exits 2. [Assumptions and a CPU comparison with vLLM](docs/pool.md).

On 39,632 Mooncake records replayed at three budgets, the pool matched vLLM 0.36.0's cache manager on **118,896 of 118,896** per-request token counts. The curve differed on 31. The [comparison](docs/pool.md#what-changed-on-the-three-mooncake-traces) uses placeholder tokens preserving full-block identity and runs one prefill at a time.

## Compare two requests

```sh
node cli.mjs examples/small.jsonl --block-size 4 --capacity 2 --compare 1,2 --explain
```

Requests 1 and 2 share eight tokens and first differ at token 9. Two blocks could match, yet the second request goes to another replica. [Pair comparison](docs/compare.md) reports common tokens and changes in cache isolation fields. `--explain` describes the actual replay at your first budget. Neither prints prompt text or ID values.

**Have messages or a chat Batch file?** Use `--tokenizer` with a trusted local tokenizer directory to render and tokenize text-only chat JSONL. This optional mode needs Python, Transformers and Jinja2. The [step-by-step guide](docs/chat.md) includes two pinned tokenizers, example inputs and verification with no model weights.

```sh
node cli.mjs examples/chat-late.jsonl --tokenizer .cache/qwen25 --block-size 16 --capacity 2,8 --compare 1,2 --json
```

## Use your own data

Write one request per line in arrival order. Use **one** representation throughout the trace.

```jsonl
{"input_ids":[101,42,17,9,30],"replica":"east","namespace":"tenant-a"}
{"input_ids":[101,42,17,9,51],"replica":"east","namespace":"tenant-a"}
```

- `input_ids` or `prompt_token_ids` holds nonnegative integer token IDs **after** chat templating. Choose a block size for each run. [Example export from a tokenized workload](docs/model.md#exporting-requests).
- For precomputed blocks, use `{"hash_ids":[7,12,5],"input_length":10}` with `--block-size 4`. Supply one ID per full block, optionally followed by one partial-block ID. Use strings for integers outside JavaScript’s safe range. The published Mooncake traces require **512**.
- Optional `model`, `namespace`, `cache_salt` and `lora_id` partition matching while sharing physical capacity. Encode any remaining isolation rules in `namespace`. `replica` selects a separate cache and defaults to 0.
- `--route recorded` follows the trace, `--route pooled` combines replicas, and `--route 4` assigns requests round-robin. Capacities are **per replica**. The web app also compares equal total budgets.

```sh
node cli.mjs trace.jsonl --block-size 4 --capacity 512,1024,2048 --json
node cli.mjs trace.jsonl --block-size 4 --capacity 1024 --csv > curve.csv
node cli.mjs trace.jsonl --block-size 4 --capacity 1024 --min-reuse 25 --explain
node cli.mjs trace.jsonl --block-size 4 --kv-layout qwen2.5-7b --kv-gib 8 --json
```

`--csv` exports aggregate counts at zero, each point where reuse changes and the requested budgets. It uses the same columns as the browser's CSV button. Use it separately from `--json`, `--compare`, `--check-pool` and `--explain`.

The two five-token records above share four tokens at block size 4, so the gate passes at 40%. At block size 16 neither row has a complete block. Use `-` for stdin. `--explain` and the optional CI gate use the first capacity. The gate checks the unrounded percentage of all input tokens reused. Exit codes are `0` for success, `1` below budget and `2` for invalid input. Compare like-for-like traces before treating a change as a regression.

**Privacy.** Token IDs can expose prompt content. The browser reads the file locally and transfers the bytes to a worker for analysis. Only static assets and demo data are fetched. CLI output omits IDs and raw prompts. Review derived counts and request lengths before sharing. Browser limits are 32 MiB, 250,000 requests, 400,000 full-block visits and 30 seconds. The CLI reads line by line and retains an index in RAM.

## Verify and contribute

After `npm ci --ignore-scripts`, `npm run offline` builds `build/prefixcurve.html`. Run `npm run test:browser` with Chrome installed to test both builds, including a network-disabled import and a byte comparison of the CSV exports. The CLI, calculation tests and static build also run without installing any packages.

```sh
npm test
npm run build
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

[Read the algorithm](docs/model.md) for the rank invariant and caveats. The test suite compares 3,240 randomized configurations with a literal LRU. A [separate Python replay](scripts/verify.py) checks 180 token counts on 39,632 published requests. For a discrepancy, [open an issue](https://github.com/cutekillerxk/prefixcurve/issues/new) with synthetic IDs, the flags and the expected stop point.

MIT. Developed with Codex assistance across implementation, tests, evaluation and documentation. Independent project, unaffiliated with vLLM or Mooncake.
