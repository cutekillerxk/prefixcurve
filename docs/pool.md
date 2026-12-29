# Why two free blocks can yield zero hits

[Step through the example](https://cutekillerxk.github.io/prefixcurve/#pool) · [中文演示](https://cutekillerxk.github.io/prefixcurve/?lang=zh#pool) · [How the capacity curve works](model.md)

The default curve answers how many **distinct full prefixes** survive between requests. `--check-pool` asks a second question at one fixed budget. How many input tokens can the next request reuse when it has to allocate space for its whole prefill in the same pool?

Use the curve to explore many retention budgets. Use the pool check when you know the usable block count, every prompt fits and you want to inspect allocation effects in a serial full-attention workload.

## Try three requests

A and B are two different 16-token blocks. `A+` means A followed by one more token. Begin with two usable slots and process the [three requests](../examples/partial.jsonl) in order.

| Request | Slots after release, oldest first | LRU reuse | Pool reuse |
| --- | --- | ---: | ---: |
| A+ | empty, A | 0 | 0 |
| B+ | empty, B | 0 | 0 |
| A+ | empty, A | 16 | 0 |

B needs both slots while it runs. The last token uses a partial block that displaces A. Releasing B leaves one reusable block and one empty slot. With three slots, both methods reuse 16 of the 51 input tokens.

```sh
node cli.mjs examples/partial.jsonl --capacity 2 --check-pool --explain
node cli.mjs examples/partial.jsonl --capacity 3 --check-pool --explain
```

Two other sequences show why subtracting one from the budget is unreliable.

- [B, A, A, B+](../examples/copies.jsonl) with two slots. The third prompt is exactly one full block. Its final token must be computed again for logits. The resulting second copy of A displaces B. The last request reuses nothing.
- B, A, B+ with two slots. Both full prefixes survive the first two requests. B+ can reuse B before taking another slot. An LRU budget of one would predict zero reuse.

## Reading the output

Give `--check-pool` one positive `--capacity N` in **usable slots per replica**. Exclude the engine's reserved null block. The model starts cold. At most one request is active on a replica. There is no generation, speculation, preemption, offloading, chunking, sliding window, hybrid attention or scheduling delay. The tool measures input reuse only.

```sh
node cli.mjs trace.jsonl --block-size 16 --capacity 2048 --check-pool --json --explain
node cli.mjs examples/partial.jsonl --capacity 2 --check-pool --min-reuse 30
```

- The regular `points`, first-stop reasons and 95% target always describe the [distinct-prefix LRU curve](model.md). The extra `pool` object reports reused tokens, reuse percentage, largest prefill in blocks, number of requests with partial tails, and writes that left another copy resident.
- `pool.differingRequests` counts requests with different reuse totals at this same capacity. `pool.firstDifference` gives the first 1-based request number and both token counts, or `null` if every request agrees. With `--explain`, each request gets an additional `pool` record. No slot contents appear in reports.
- `--min-reuse` measures the **pool** whenever `--check-pool` is present. A 30% gate in the two-slot example exits 1. With three slots it exits 0. Without the flag the gate continues to measure the first LRU capacity.
- A request requiring more than N blocks stops the run with exit 2 and no partial report. Size the usable pool for at least `ceil(max_input_length / block_size)`. The CLI does not combine this mode with CSV, a capacity list or a raw KV GiB conversion.
- Use the same [input, routing and isolation rules](../README.md#use-your-own-data) as the curve. The browser walkthrough uses three built-in patterns. Use the CLI to replay your own trace through a pool.

## Implementation

[pool.mjs](../lib/pool.mjs) receives stable prefix nodes from the trie and maintains an eviction queue of resident full slots on each replica. It first pins the longest eligible prefix. It then reserves enough space for every block of the request, evicting unpinned slots from the front. A partial tail takes space during this step. When the request finishes, its full blocks return to the queue from deepest to shallowest. Empty slots are consumed before full slots the next time.

A separate circular list per prefix tracks copies in write order. A hit selects the first still-resident copy. Updating its recency leaves this order intact. Creating another copy and evicting any copy take constant pointer work. Pool updates take expected linear time in the block visits plus the request count, including evictions amortized against prior writes. Slots are created lazily, so a large budget on a tiny trace does not allocate a corresponding array. The general capacity index still resides in memory.

The [small-pool test](../test/pool.test.mjs) takes the opposite approach for clarity. It explicitly stores empty slots, scans them for matches and sorts copies by creation order. It checks 120 generated traces of 80 requests under three routing modes, comparing all 28,800 request results.

## Compare with a real cache manager

The optional [Python verification](../scripts/verify_vllm.py) uses the [vLLM 0.36.0 CPU release](https://github.com/vllm-project/vllm/releases/tag/v0.36.0). It imports the unmodified [KVCacheManager](https://github.com/vllm-project/vllm/blob/v0.36.0/vllm/v1/core/kv_cache_manager.py), [block pool](https://github.com/vllm-project/vllm/blob/v0.36.0/vllm/v1/core/block_pool.py) and request hashing code. Each manager has one full-attention group, N usable slots and one extra null block. Each iteration calls `get_computed_blocks`, compares the returned token count, calls `allocate_slots` for the remaining input, then calls `free`. No model or KV tensor is loaded.

The verification is version-specific. vLLM is only needed to reproduce this independent comparison. It is never imported by the browser or Node CLI.

### What changed on the three Mooncake traces?

The pool matched the vLLM manager on **118,896 of 118,896 request comparisons**. These are 39,632 trace records replayed at three budgets, with one replica and 512 tokens per block. The distinct-prefix LRU curve differed from the manager on 31 comparisons, each by one block. The differences are small in these aggregates. They can matter when investigating a single miss.

| Trace | Usable slots | Requests | LRU tokens | Pool tokens | vLLM tokens | Requests where LRU differs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| conversation | 512 | 12,031 | 6,232,576 | 6,232,576 | 6,232,576 | 0 |
| conversation | 1,024 | 12,031 | 6,673,408 | 6,673,408 | 6,673,408 | 0 |
| conversation | 8,192 | 12,031 | 27,846,144 | 27,843,072 | 27,843,072 | 6 |
| toolagent | 512 | 23,608 | 70,922,752 | 70,921,728 | 70,921,728 | 2 |
| toolagent | 1,024 | 23,608 | 71,540,224 | 71,540,224 | 71,540,224 | 0 |
| toolagent | 8,192 | 23,608 | 93,978,624 | 93,976,576 | 93,976,576 | 4 |
| synthetic | 512 | 3,993 | 2,963,968 | 2,958,848 | 2,958,848 | 10 |
| synthetic | 1,024 | 3,993 | 5,381,632 | 5,378,048 | 5,378,048 | 7 |
| synthetic | 8,192 | 3,993 | 24,142,336 | 24,141,312 | 24,141,312 | 2 |

At 1,024 slots on the synthetic trace, both percentages round to 8.79%. There are still seven differences. The first is request 1,900, where the curve reports 3,072 tokens and the manager returns 2,560.

The public traces supply lengths and block IDs, without the original token sequences. The verifier expands each full block ID to 512 identical placeholder tokens and adds an uncacheable partial tail if needed. The resulting requests preserve input lengths and full-block prefix equality. The order comes from the file. Timestamps, generated tokens and concurrent lifetimes are ignored. Matching this experiment does not establish production hit rates, latency or throughput.

The short checks add 2,078 comparisons. They cover the two small examples at two sizes (14), both sets of [ticket token IDs](chat.md) (16), and 512 generated requests at four budgets (2,048) with two replicas, cache salts, duplicate blocks and partial tails. Every pool result matched. The LRU curve differed on 94 of these deliberately difficult comparisons.

### Reproduce the comparison

The recorded run used Ubuntu 24.04 x86-64 under WSL2, glibc 2.39, Python 3.12.3, vLLM 0.36.0+cpu, PyTorch 2.14.0+cpu and Node 22.22.1. The manager setup follows [vLLM's prefix caching tests](https://github.com/vllm-project/vllm/blob/v0.36.0/tests/v1/core/test_prefix_caching.py). On a system with vLLM 0.36.0 already configured, run `python scripts/verify_vllm.py` for the short checks.

For the same Linux CPU setup, use a fresh checkout with Node and `uv` (tested with 0.13.5). The [pinned package list](pool-cpu.txt) covers only the imports needed for this experiment. It deliberately omits unrelated model-serving dependencies such as media decoding. You may see an optional `torchcodec` message on stderr. Keep this environment separate from any inference server.

```sh
REF=$(mktemp -d)
uv venv --python 3.12 "$REF/env"
uv pip install --python "$REF/env/bin/python" --only-binary :all: --no-deps -r docs/pool-cpu.txt
(
  export LD_PRELOAD="$REF/env/lib/libiomp5.so"
  export LD_LIBRARY_PATH="$REF/env/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  export OMP_NUM_THREADS=1 PYTHONHASHSEED=0 VLLM_TARGET_DEVICE=cpu VLLM_LOGGING_LEVEL=ERROR
  "$REF/env/bin/python" scripts/verify_vllm.py
)
```

The short run uses only files in the repository and a seeded generator. To add the public datasets, run `npm run benchmark` from the repository root to fetch the [three pinned traces](benchmark.md). Then run the same Python command with `--mooncake .cache` inside the parentheses. This checks the SHA-256 of each trace, starts a fresh manager per scenario and stops at the first inconsistent request. Standard output is JSON Lines. Compare it to the [recorded rows](pool-results.jsonl).

For example, once the traces are cached, this command needs only Node.

```sh
node cli.mjs .cache/synthetic.jsonl --block-size 512 --capacity 1024 --check-pool
```
