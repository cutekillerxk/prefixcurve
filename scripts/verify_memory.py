"""Cross-check the public 8 GiB sizing examples against literal per-capacity LRU."""

import json
import subprocess
import sys
from pathlib import Path

from verify import read_trace, replay


def main():
    directory = Path(sys.argv[1] if len(sys.argv) > 1 else ".cache")
    path = directory / "toolagent.jsonl"
    trace = list(read_trace(path))
    # Per-token sizes and hit counts documented in docs/memory.md.
    for name, kib, hits in [("qwen2.5-7b", 56, 70_209_536), ("qwen3-8b", 144, 64_932_352)]:
        blocks, unused = divmod(8 * 1024**3, 512 * kib * 1024)
        expected = replay(trace, blocks, 1)
        report = json.loads(subprocess.check_output([
            "node", "cli.mjs", str(path), "--block-size", "512", "--route", "pooled",
            "--kv-layout", name, "--kv-gib", "8", "--json",
        ]))
        point = report["points"][0]
        if (report["kv"]["capacity"], report["kv"]["unusedBytes"]) != (blocks, unused):
            raise ValueError(f"{name}: memory conversion differs")
        if expected["reused"] != hits or any(point[key] != value for key, value in expected.items()):
            raise ValueError(f"{name}: LRU counts differ")
        print(f"{name}: {blocks} blocks, {unused // 1024**2} MiB left, {hits:,} reused tokens")


if __name__ == "__main__":
    main()
