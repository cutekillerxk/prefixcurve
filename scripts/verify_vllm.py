"""Compare fixed, serial prefill results with the CPU vLLM 0.36.0 cache manager."""
import argparse
import hashlib
import json
import os
import random
import subprocess
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIGESTS = {
    "conversation": "b8cbb061a85206d729d91cdc2981f43c9e0d99209dce588d3af5f7934408b9df",
    "toolagent": "48a2db1a13d3bc05e6330140c64f604ba366df20d3c9e128b5c35a01c1fa5f71",
    "synthetic": "bd070915a98fc0ed264d7cfef2ce746002eb3076a695ec31ba2674c0111ec131",
}


def make_manager(size, usable):
    import torch
    from vllm.v1.core.kv_cache_manager import KVCacheManager
    from vllm.v1.core.single_type_kv_cache_manager import FullAttentionManager
    from vllm.v1.kv_cache_interface import AttentionSpec, KVCacheConfig, KVCacheGroup

    spec = AttentionSpec(block_size=size, num_kv_heads=1, head_size=1, dtype=torch.float32)
    group = KVCacheGroup(kv_cache_specs={"test": spec},
                         manager_config=FullAttentionManager.config(), block_size=size)
    # The manager reserves a null block. No KV tensors or weights are created.
    config = KVCacheConfig(num_blocks=usable + 1, kv_cache_tensors=[], kv_cache_groups=[group])
    manager = KVCacheManager(config, max_model_len=usable * size, scheduler_block_size=size,
                             hash_block_size=size, enable_caching=True)
    if manager.block_pool.get_num_free_blocks() != usable:
        raise RuntimeError("Unexpected initial pool size")
    return manager


def token_ids(row, size):
    if "input_ids" in row:
        return row["input_ids"]
    # The Mooncake trace exposes only block identity. Expand each full ID to
    # an equal-ID block. A partial tail is allocated but never hashed.
    full, remainder = divmod(row["input_length"], size)
    ids = []
    for key in row["hash_ids"][:full]:
        ids.extend([key] * size)
    ids.extend([0] * remainder)
    if len(ids) != row["input_length"]:
        raise ValueError("Incomplete block trace")
    return ids


def check(label, rows, size, usable):
    from vllm.sampling_params import SamplingParams
    from vllm.utils.hashing import sha256
    from vllm.v1.core.kv_cache_utils import get_request_block_hasher
    from vllm.v1.request import Request

    report = json.loads(subprocess.check_output([
        "node", "cli.mjs", "-", "--json", "--explain", "--check-pool",
        "--block-size", str(size), "--capacity", str(usable),
    ], cwd=ROOT, text=True, input="".join(json.dumps(r) + "\n" for r in rows)))
    hasher = get_request_block_hasher(size, sha256)
    managers = {}
    total = 0
    differences = 0
    first = None
    for i, (row, predicted) in enumerate(zip(rows, report["requestsAtFirstCapacity"], strict=True), 1):
        replica = row.get("replica", 0)
        if replica not in managers:
            managers[replica] = make_manager(size, usable)
        manager = managers[replica]
        ids = token_ids(row, size)
        if predicted["request"] != i or predicted["input"] != len(ids):
            raise AssertionError(f"{label} #{i}: input count or order mismatch")
        request = Request(request_id=str(i), prompt_token_ids=ids,
                          sampling_params=SamplingParams(max_tokens=1), pooling_params=None,
                          block_hasher=hasher, cache_salt=row.get("cache_salt"))
        blocks, actual, _ = manager.get_computed_blocks(request)
        allocation = manager.allocate_slots(
            request, num_new_tokens=len(ids) - actual,
            num_new_computed_tokens=actual, new_computed_blocks=blocks,
        )
        if allocation is None:
            raise RuntimeError(f"{label} #{i}: allocation failed at {usable} usable blocks")
        manager.free(request)
        if manager.block_pool.get_num_free_blocks() != usable:
            raise RuntimeError(f"{label} #{i}: request did not release all slots")
        if predicted["pool"]["reused"] != actual:
            raise AssertionError((label, usable, i, predicted["pool"]["reused"], actual))
        total += actual
        if predicted["reused"] != actual:
            differences += 1
            if first is None:
                first = dict(request=i, lru=predicted["reused"], prefill=actual)
    if report["pool"]["reused"] != total or report["pool"]["differingRequests"] != differences:
        raise AssertionError(f"{label}: aggregate mismatch")
    if report["pool"]["firstDifference"] != first:
        raise AssertionError(f"{label}: first difference mismatch")
    print(json.dumps(dict(trace=label, blockSize=size, usable=usable, requests=len(rows),
                          input=report["input"], ideal=report["points"][0]["reused"],
                          pool=report["pool"]["reused"], vllm=total, differentFromIdeal=differences,
                          firstDifference=first, differentFromPool=0)), flush=True)


def generated():
    """A deterministic mix of aligned/short tails, repeated IDs, salts and replicas."""
    rng = random.Random(8225)
    for _ in range(512):
        n = rng.choice([1, 15, 16, 16, 17, 31, 32, 32, 33, 63, 64, 65, 79, 80, 96])
        ids = []
        while len(ids) < n:
            ids.extend([rng.randint(1, 2)] * 16)
        yield {"input_ids": ids[:n], "replica": rng.choice([0, 0, 1]),
               "cache_salt": rng.choice([None, None, "red", "blue"])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mooncake", type=Path, metavar="DIRECTORY",
                        help="also verify the three pinned JSONL files produced by npm run benchmark")
    args = parser.parse_args()
    os.environ.update(VLLM_NO_USAGE_STATS="1", DO_NOT_TRACK="1", HF_HUB_OFFLINE="1")
    try:
        installed = version("vllm").split("+")[0]
    except PackageNotFoundError:
        parser.error("Install vLLM 0.36.0 in a separate environment. See docs/pool.md.")
    if installed != "0.36.0":
        parser.error("This reference uses vLLM 0.36.0 internal APIs.")
    from vllm.utils.hashing import sha256
    from vllm.v1.core.kv_cache_utils import init_none_hash

    init_none_hash(sha256)
    for name in ("partial", "copies"):
        lines = (ROOT / "examples" / f"{name}.jsonl").read_text().splitlines()
        for usable in (2, 3):
            check(name, [json.loads(line) for line in lines], 16, usable)
    chats = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import {chats} from './web/chat-sample.mjs'; console.log(JSON.stringify(chats))",
    ], cwd=ROOT))
    for label, prompts in chats.items():
        check(f"tickets-{label}", [{"input_ids": ids} for ids in prompts], 16, 8)
    for usable in (6, 9, 16, 32):
        check("generated", list(generated()), 16, usable)
    if args.mooncake:
        for label, digest in DIGESTS.items():
            raw = (args.mooncake / (label + ".jsonl")).read_bytes()
            if hashlib.sha256(raw).hexdigest() != digest:
                raise ValueError(f"{label}: unexpected trace digest")
            rows = [json.loads(line) for line in raw.splitlines()]
            for usable in (512, 1024, 8192):
                check(label, rows, 512, usable)


if __name__ == "__main__":
    main()
