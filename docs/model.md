# What PrefixCurve counts

This page describes the default distinct-prefix curve. [Check a fixed prefill pool](pool.md) to also account for temporary tail slots, duplicate writes and the need to fit an entire prompt.

A conventional LRU replay must run again at each budget. PrefixCurve records the exact minimum capacity that would have retained each eligible prefix block in one serial model. The resulting histogram answers every capacity query for the same routing and block size.

## Trace contract

The file is in request order. A timestamp does not reorder it. Each request goes to one replica, finishes, and releases its blocks before the next lookup. Each replica starts empty, has the same number of slots, and uses independent LRU. All complete input blocks enter the cache at the end of the request, deepest first. A prompt larger than the cache is allowed. The budget models retention between requests, so it does not determine whether the prompt fits on a device.

For a prompt of length `n` and block size `B`, store `floor(n/B)` full blocks and probe at most `floor((n-1)/B)`. The last token is reserved to compute logits. This follows the [full-block lookup limit discussed for vLLM](https://github.com/vllm-project/vllm/issues/60044). At B=16, lengths 16, 17, 32, 33 can reuse at most 0, 16, 16, 32 tokens respectively.

Each trie edge holds a block ID or the exact sequence of B token IDs. The complete path from the root defines identity. Matching tokens after a changed prefix cannot rejoin the old branch. A namespace is the tuple of model, caller-supplied namespace, salt and adapter. Missing and null keys share a partition. Integer and string identifiers are distinct.

### Exporting requests

If you already have the exact prompt token IDs sent to your model, serialize those directly. Treat the resulting file as sensitive. A tokenizer-only approximation can be useful for a change to a text chat template. Given your own configured `tokenizer` and an ordered iterable of `conversations`, write a local trace like this.

```py
import json

with open("trace.jsonl", "w", encoding="utf-8") as out:
    for messages in conversations:
        encoded = tokenizer.apply_chat_template(
            messages, tokenize=True, add_generation_prompt=True, return_dict=True
        )
        out.write(json.dumps({"input_ids": list(encoded["input_ids"])}) + "\n")
```

Match serving settings, including the template, tools, special tokens and truncation. For multiple adapters or tenants include the isolation fields described above. For multimodal requests, token IDs alone can conflate inputs. Use a conservative namespace per compatible set or skip these requests. This project does not implement per-block image keys.

## Why one traversal works

Before lookup, imagine every full prefix ever seen by this replica in an unbounded stack. A more recent last request sorts first. For ties the shallower block sorts first, since the update visits deeper blocks first.

1. The top `C` entries equal the resident set of the capacity-`C` LRU. A promotion moves an entry to the front, preserving the order of all other entries. Truncating the stack after each promotion gives precisely LRU eviction.
2. Every time a child is promoted, all ancestors are promoted later in the same update. Ancestors therefore have earlier stack positions at lookup time. All hits in a request form a contiguous prefix.
3. Let `t` be a node's last request on this replica. Its one-based rank is the number of distinct nodes whose last request is newer than `t`, plus its ordinal among nodes still dated `t`. Those tied nodes form a suffix of the earlier request path. If a matching ancestor has been touched since, it is already counted in the newer group.
4. A Fenwick tree stores one count per local request, tracking how many nodes still carry each date. A suffix sum gives the newer group. Last-touch dates along a path are nonincreasing, so consecutive ties need a single query. All lookups finish before the tree changes.

For example, use single-token blocks and requests `[A,B,x]` then `[A,C,y]`. The stack is `A, AC, ACy, AB, ABx`. A third prompt `[A,B,z]` needs one slot to match A and four to match AB. A flat cache keyed only by B would miss the dependence on A.

With `T` input tokens or supplied IDs, `F` full-block visits, `R` requests and `K` distinct nonzero ranks, the index costs expected `O(T + (F+R) log(R+1) + K log K)` time including sorting, assuming ordinary map operations and bounded key sizes. A capacity query is `O(log(K+1))`. Memory scales with distinct prefix keys, the replica memberships of those keys, requests, ranks and the longest line. Token mode retains the block contents as keys. `--explain` additionally holds one summary per request.

## Reading a result

The five buckets partition **all input tokens**, in this priority order.

| Bucket | Test in the serial model |
| --- | --- |
| Lookup tail | Outside the eligible complete prefix, including the reserved last token |
| New prefix | No earlier input stored this exact eligible prefix in the same namespace |
| Other replica only | Globally seen, never stored here |
| Over budget | Seen here with stack rank above the current capacity |
| Reused | Rank fits the local budget |

A block seen here long ago still counts as over budget if another replica also holds it. The CLI first-stop report uses the first failed eligible block, or `lookup_limit` if all eligible blocks hit. An unbounded local cache can only recover the over-budget group. The 95% target is relative to that route’s attainable reuse. Zero repeated blocks gives a target of zero.

## Boundaries

This is a counterfactual for serial, full-attention prompt retention. It ignores in-flight references, generated blocks, batching, offload, hybrid attention, TTL, preemption and physical allocation. Missing history can make a warm prompt appear new. A different live system may reuse more or less. Do not infer the cause of a production miss, dollar savings or latency from these buckets.

For background see [vLLM automatic prefix caching](https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/) and [its block identity design](https://docs.vllm.ai/en/latest/design/prefix_caching/). For independent checks see [benchmark.md](benchmark.md).
