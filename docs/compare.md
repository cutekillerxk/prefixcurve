# Compare two tokenized requests

When a replay stops at block 2, a difference anywhere in that block can explain the lost common prefix. Pick two requests to find the exact token position, even inside a partial block or at the final token.

```sh
node cli.mjs examples/small.jsonl --block-size 4 --compare 1,2 --json
node cli.mjs examples/small.jsonl --block-size 4 --capacity 2 --explain
```

The first command compares request 1 (reference) with request 2 (candidate). Both have nine tokens. They share the first eight, so two whole blocks could be reused. Token 9 differs. The trace sent the requests to different replicas, so the second command reports `other_replica_only` at block 1 for request 2.

Use two distinct 1-based request numbers in either order. Blank lines do not count. Comparison requires `input_ids` or `prompt_token_ids`. Block IDs (`hash_ids`) cannot reveal the first differing token. A missing request or an unsupported trace produces an error.

## Read the comparison

| Field | Meaning |
| --- | --- |
| `referenceRequest`, `candidateRequest` | Request numbers in the order supplied to `--compare` |
| `referenceTokens`, `candidateTokens` | Lengths after tokenization |
| `commonTokens` | Number of equal leading tokens, independent of cache settings |
| `firstDifferenceToken` | 1-based position of the first mismatch, including the first position absent from the shorter request. Identical sequences give `null`. |
| `difference` | `token` for unequal token IDs, `reference_end` or `candidate_end` for a strict prefix, `identical` for equal sequences |
| `sharedFullBlocks` | Complete blocks in the common token prefix |
| `changedIsolationFields` | Names of differing fields among `model`, `namespace`, `cache_salt` and `lora_id`. Missing and null are equivalent. Numbers and strings are distinct. |
| `sameRecordedReplica` | Equality of the original replica IDs, even with pooled or round-robin routing. Missing or null means numeric zero. |
| `potentialReuseBlocks` | Candidate blocks reusable from the reference if both share an empty cache with ample space. Any changed isolation field makes this zero. |

The reference stores every full block. The candidate reserves its final token for logits, so its lookup limit is `floor((candidateTokens - 1) / blockSize)`. When the isolation fields match, potential reuse is the smaller of this limit and `sharedFullBlocks`.

Order matters. In the example trace, request 6 is exactly the first four tokens of request 1. At block size 4, `--compare 6,1` can reuse one block. Reversing to `--compare 1,6` gives zero because request 6 must compute its last token. Neither comparison changes the replay order.

The comparison ignores intervening requests, capacity and routing. Other requests can seed a longer match or evict a shared block. Use `--explain` to inspect the [serial replay](model.md) at the first selected capacity. A token position alone cannot identify a changed message field or the cause of a production miss.

The summary omits token IDs, text and identifier values. Request positions, lengths, differing field names and replica equality can still reveal workload patterns. Review them before sharing.
