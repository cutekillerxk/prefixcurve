# Three public workloads, one retention model

These are reproducible token counts, with no GPU timing measurements. All workloads use the [Mooncake FAST’25 release](https://github.com/kvcache-ai/Mooncake/tree/3cca71daccf2a7afb8fe3f0295358f70e3a69fdb/FAST25-release/traces) from kvcache-ai. The public traces supply remapped 512-token block IDs. No raw trace files are distributed here. The application embeds only aggregate histograms.

## Single replica

Each percentage divides modeled reused input tokens by all input tokens. The ceiling is the unlimited retention case on the same route. The last column gives the smallest whole-block budget reaching 95% of that ceiling.

| Workload | Requests | 128 blocks | 1,024 | 8,192 | 32,768 | Ceiling | 95% budget |
|---|---:|---:|---:|---:|---:|---:|---:|
| [Conversation](https://cutekillerxk.github.io/prefixcurve/?trace=conversation) | 12,031 | 4.27% | 4.61% | 19.23% | 34.64% | 37.34% | 35,421 |
| [Tool and agent](https://cutekillerxk.github.io/prefixcurve/?trace=toolagent) | 23,608 | 32.55% | 35.25% | 46.31% | 56.67% | 57.03% | 20,988 |
| [Synthetic](https://cutekillerxk.github.io/prefixcurve/?trace=synthetic) | 3,993 | 0.95% | 8.79% | 39.45% | 64.53% | 65.04% | 23,896 |

## A comparison that can mislead

With **1,024 blocks per replica** on the tool workload the four-way round-robin run gets 35.99% vs 35.25% on one replica. But it also has four times the total budget. At **1,024 total blocks**, each of four replicas receives 256. That yields 34.46%, below 35.25%. This example illustrates why the UI displays both comparisons. It is specific to these traces and [assumptions](model.md).

## When does it pay to build the index?

If you only need one capacity, a direct simulation can be cheaper. If you need to compare many budgets on the same trace, the rank index can amortize its initial cost.

On the 23,608-request tool and agent trace, one local Windows x64 run with Node.js 24.16.0 gave these **wall times for the complete sweep**, in milliseconds. Each cell shows median [minimum, maximum] across seven measured runs.

| Budgets | Explicit per-capacity LRU | PrefixCurve including index build |
|---:|---:|---:|
| 1 | 27.3 [15.6, 42.0] | 69.3 [54.4, 87.9] |
| 8 | 57.5 [44.0, 69.4] | 60.9 [53.8, 74.3] |
| 32 | 135.2 [121.5, 182.0] | 61.6 [55.6, 75.6] |
| 128 | 426.4 [416.0, 509.4] | 67.1 [55.5, 72.0] |

The [benchmark script](../scripts/sweep.mjs) reads and parses JSONL once outside the timer. Both implementations start from the same in-memory rows, with 512-token blocks and one replica. The direct implementation assigns integer IDs to prefix nodes once per sweep and uses an array-backed doubly linked list for constant-time promotions. It computes only hit counts. The indexed version validates each row, builds the complete curve and looks up all requested capacities. One budget means 1,024 blocks. Larger sweeps use log-spaced integers from 128 through 131,072.

Each row includes one untimed warm-up per method. Measured pairs alternate order. All token counts must match on each run. The cost of building an index depends on prefix structure, and the crossover depends on hardware, runtime and workload. The single-machine ranges include garbage collection and background noise. These measurements concern the cost of **analyzing the trace**, with no inference engine running.

## Reproduce from the repository root

```sh
npm test
npm run benchmark
python scripts/verify.py
node scripts/sweep.mjs
node cli.mjs .cache/toolagent.jsonl --block-size 512 --capacity 256 --route 4
git diff --exit-code -- samples
```

Node 20+ builds the profiles. The benchmark downloads three pinned data files from GitHub into `.cache` and checks their SHA-256 digests. If you download separately, place them in `.cache` as `conversation.jsonl`, `toolagent.jsonl` and `synthetic.jsonl` using the matching `*_trace.jsonl` files. Run the same commands. The Python 3 reference uses only the standard library.

The [reference](../scripts/verify.py) builds complete prefix tuples and maintains explicit OrderedDict caches for each fixed capacity. It shares neither the trie nor the rank index. It checks all five token buckets in [the published results](../samples/benchmarks.json) at 0, 128, 1,024, 8,192, 32,768 and 262,144 blocks on one pooled replica and four round-robin replicas. That is 36 configurations and 180 token totals. The additional [randomized test](../test/profile.test.mjs) covers 120 traces × 3 routing modes × 9 capacities.

The three traces include different request lengths and prefix structures. They do not isolate the causal effect of workload type. A repeated block ID under a different parent is treated as a different prefix, partial blocks are ignored for storage and the last prompt token is always recomputed. File order is preserved. Outputs and arrival gaps play no role.
