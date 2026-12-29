"""Exercise Node + the optional Python adapter with a tiny local tokenizer."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
from tokenizers import Tokenizer, models, pre_tokenizers
from transformers import PreTrainedTokenizerFast

ROOT = Path(__file__).resolve().parents[1]


def fixture(path):
    words = ["[UNK]", "user", "assistant", "system", "甲", "乙", "red", "blue", "green"]
    tok = Tokenizer(models.WordLevel({w: i for i, w in enumerate(words)}, unk_token="[UNK]"))
    tok.pre_tokenizer = pre_tokenizers.WhitespaceSplit()
    fast = PreTrainedTokenizerFast(tokenizer_object=tok, unk_token="[UNK]")
    fast.chat_template = (
        "{% for m in messages %}{{ m['role'] + ' ' + m['content'] + ' ' }}{% endfor %}"
        "{% if add_generation_prompt %}assistant{% endif %}"
    )
    fast.save_pretrained(path)


def run(folder, records, *, stdin=False):
    raw = b"\n".join(json.dumps(x, ensure_ascii=False).encode() for x in records)
    path = folder / "example inputs.jsonl"
    if not stdin:
        path.write_bytes(raw)
    result = subprocess.run([
        "node", str(ROOT / "cli.mjs"), "-" if stdin else str(path),
        "--tokenizer", str(folder), "--capacity", "1,4", "--block-size", "2",
        "--compare", "1,2", "--explain", "--min-reuse", "0", "--json",
    ], input=raw if stdin else None, capture_output=True, timeout=120,
        env={**os.environ, "PREFIXCURVE_PYTHON": sys.executable}, cwd=ROOT)
    for secret in ("private", "red blue", "甲", "乙"):
        assert secret.encode() not in result.stdout + result.stderr
    return result


def main():
    with tempfile.TemporaryDirectory(prefix="prefixcurve chat ") as folder:
        folder = Path(folder)
        fixture(folder)
        a = {"messages": [{"role": "user", "content": "red blue green 甲"}], "namespace": "private"}
        b = {"custom_id": "private-id", "method": "POST", "url": "/v1/chat/completions",
             "namespace": "private", "body": {"messages": [{"role": "user", "content": "red blue green 乙"}]}}
        result = run(folder, [a, b])
        assert result.returncode == 0, result.stderr
        report = json.loads(result.stdout)
        assert [p["reused"] for p in report["points"]] == [2, 4]
        assert report["comparison"]["firstDifferenceToken"] == 5
        assert report["input"] == 12
        result = run(folder, [a, {**b, "cache_salt": "private-B"}], stdin=True)
        assert result.returncode == 0, result.stderr
        report = json.loads(result.stdout)
        assert report["points"][1]["reused"] == 0
        assert report["comparison"]["changedIsolationFields"] == ["cache_salt"]
        result = run(folder, [a, b, {**a, "tools": []}])
        assert result.returncode == 2 and not result.stdout
        assert b"Line 3" in result.stderr
    print("Chat CLI passed disk, stdin, batch, isolation, redaction and late-error checks.")


if __name__ == "__main__":
    main()
