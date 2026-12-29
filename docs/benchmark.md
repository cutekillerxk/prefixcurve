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

## Reproduce from the repository root

```sh
npm test
npm run benchmark
python scripts/verify.py
node cli.mjs .cache/toolagent.jsonl --block-size 512 --capacity 256 --route 4
git diff --exit-code -- samples
```

Node 20+ builds the profiles. The benchmark downloads three pinned data files from GitHub into `.cache` and checks their SHA-256 digests. If you download separately, place them in `.cache` as `conversation.jsonl`, `toolagent.jsonl` and `synthetic.jsonl` using the matching `*_trace.jsonl` files. Run the same commands. The Python 3 reference uses only the standard library.

The [reference](../scripts/verify.py) builds complete prefix tuples and maintains explicit OrderedDict caches for each fixed capacity. It shares neither the trie nor the rank index. It checks all five token buckets in [the published results](../samples/benchmarks.json) at 0, 128, 1,024, 8,192, 32,768 and 262,144 blocks on one pooled replica and four round-robin replicas. That is 36 configurations and 180 token totals. The additional [randomized test](../test/profile.test.mjs) covers 120 traces × 3 routing modes × 9 capacities.

The three traces include different request lengths and prefix structures. They do not isolate the causal effect of workload type. A repeated block ID under a different parent is treated as a different prefix, partial blocks are ignored for storage and the last prompt token is always recomputed. File order is preserved. Outputs and arrival gaps play no role.
