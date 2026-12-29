"""Retokenize only the bundled synthetic examples, then verify browser and CLI."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from collections import OrderedDict

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                  HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "web" / "chat-sample.mjs"


def tokens_for(tokenizer, path):
    rows = []
    for text in path.read_text(encoding="utf-8").splitlines():
        messages = json.loads(text)["body"]["messages"]
        # Cross-check the adapter's one-step templating with separate render and encode.
        prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        rows.append(list(tokenizer(prompt, add_special_tokens=False)["input_ids"]))
    return rows


def replay(rows, size, capacity):
    kept = OrderedDict()
    hits = 0
    for ids in rows:
        prefixes = [tuple(ids[:end]) for end in range(size, len(ids) + 1, size)]
        for prefix in prefixes:
            if len(prefix) == len(ids) or prefix not in kept:
                break
            hits += size
        for prefix in reversed(prefixes):
            kept.pop(prefix, None)
            kept[prefix] = None
            if len(kept) > capacity:
                kept.popitem(last=False)
    return hits


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("directory", type=Path)
    ap.add_argument("--write-example", action="store_true",
                    help="regenerate the browser IDs from the two fixed examples")
    args = ap.parse_args()
    folder = args.directory.resolve(strict=True)
    if not folder.is_dir():
        ap.error("Expected a local tokenizer directory")
    from transformers import AutoTokenizer
    tokenizer = AutoTokenizer.from_pretrained(
        str(folder), local_files_only=True, trust_remote_code=False)
    fixture = {}
    for mode in ("early", "late"):
        path = ROOT / "examples" / f"chat-{mode}.jsonl"
        rows = tokens_for(tokenizer, path)
        fixture[mode] = rows
        first = next(i for i, (a, b) in enumerate(zip(rows[0], rows[1]), 1) if a != b)
        actual = json.loads(subprocess.check_output(
            ["node", "cli.mjs", str(path), "--tokenizer", str(folder), "--block-size", "16",
             "--capacity", "0,1,2,3,4,8,128", "--compare", "1,2", "--json"],
            cwd=ROOT, env={**os.environ, "PREFIXCURVE_PYTHON": sys.executable}))
        expected = [replay(rows, 16, k) for k in (0, 1, 2, 3, 4, 8, 128)]
        assert actual["input"] == sum(map(len, rows)) == 792
        assert actual["comparison"]["firstDifferenceToken"] == first == (5 if mode == "early" else 79)
        assert [row["reused"] for row in actual["points"]] == expected
        print(f"{mode}: 792 input tokens, first change at {first}, reused {expected}", flush=True)
    text = "// Synthetic expense tickets only. Regenerate with scripts/verify_chat.py.\n"
    text += "export const chats = {\n"
    for mode, rows in fixture.items():
        text += "  " + mode + ": [\n"
        text += "".join("    " + json.dumps(ids, separators=(",", ":")) + ",\n" for ids in rows)
        text += "  ],\n"
    text += "};\n"
    if args.write_example:
        MODULE.write_bytes(text.encode("utf-8"))
    assert text == MODULE.read_text(encoding="utf-8"), "Browser fixture differs from this tokenizer"
    print("Both browser arrays match the independently encoded chat messages exactly.")


if __name__ == "__main__":
    main()
