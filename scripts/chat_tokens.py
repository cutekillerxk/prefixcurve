"""Private offline text-chat reader for the optional --tokenizer CLI mode."""

import json
import os
from pathlib import Path
import sys

# These must be set before importing Transformers. No model hub names or code.
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                  HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")

KEYS = ("model", "namespace", "cache_salt", "lora_id", "replica")
ENVELOPE = {"custom_id", "method", "url", "body", *KEYS}
# Only parameters unrelated to rendering text are ignored. Reject unknown
# extensions rather than silently omitting something that changes the prompt.
FIELDS = {"messages", "custom_id", "max_tokens", "max_completion_tokens", "n",
          "temperature", "top_p", "top_k", "frequency_penalty", "presence_penalty",
          "seed", "stop", "stream", "logprobs", "top_logprobs", "user", "metadata",
          *KEYS}
MAX_LINE = 4 * 1024 * 1024


class Rejected(Exception):
    """The argument is a fixed diagnostic code. Never include input values."""


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Rejected("json")
        result[key] = value
    return result


def bad_number(_):
    raise Rejected("json")


def valid_key(value):
    return value is None or isinstance(value, str) or (
        type(value) is int and abs(value) <= 2**53 - 1
    )


def parse(raw):
    try:
        row = json.loads(raw.decode("utf-8"), object_pairs_hook=unique,
                         parse_constant=bad_number)
    except (ValueError, RecursionError):
        raise Rejected("json") from None
    if not isinstance(row, dict):
        raise Rejected("messages")
    body = row
    if "body" in row:
        body = row["body"]
        if (not isinstance(body, dict) or row.keys() - ENVELOPE
                or row.get("method", "POST") != "POST"
                or row.get("url", "/v1/chat/completions") != "/v1/chat/completions"):
            raise Rejected("batch")
    if body.keys() - FIELDS:
        raise Rejected("extensions")
    messages = body.get("messages")
    if not isinstance(messages, list) or not messages:
        raise Rejected("messages")
    for message in messages:
        if (not isinstance(message, dict) or message.keys() != {"role", "content"}
                or message["role"] not in ("system", "user", "assistant")
                or not isinstance(message["content"], str)):
            raise Rejected("messages")
    if messages[-1]["role"] != "user":
        raise Rejected("last")
    extra = {}
    for key in KEYS:
        if key in body or key in row:
            value = body.get(key, row.get(key))
            if not valid_key(value) or (key in row and (
                    not valid_key(row[key]) or row[key] != value)):
                raise Rejected("keys")
            if value is not None:
                extra[key] = value
    return messages, extra


def read_chat(stream, tokenizer, send):
    line = count = 0
    model = None
    while True:
        raw = stream.readline(MAX_LINE + 1)
        if not raw:
            break
        line += 1
        try:
            if len(raw) > MAX_LINE:
                raise Rejected("size")
            if line == 1:
                raw = raw.removeprefix(b"\xef\xbb\xbf")
            if not raw.strip():
                continue
            messages, extra = parse(raw)
            if count and extra.get("model") != model:
                raise Rejected("models")
            model = extra.get("model")
            try:
                encoded = tokenizer.apply_chat_template(
                    messages, tokenize=True, add_generation_prompt=True,
                    return_dict=True, padding=False, truncation=False)
                ids = list(encoded["input_ids"])
                if not ids or any(type(x) is not int or x < 0 or x >= 2**53 for x in ids):
                    raise ValueError
            except Exception:
                raise Rejected("template") from None
        except Rejected as error:
            send(["error", line, error.args[0]])
            return 2
        send(["row", line, {"input_ids": ids, **extra}])
        count += 1
    send(["done", count])
    return 0


def main():
    if len(sys.argv) != 4 or sys.argv[1] != "--worker":
        print("Use the prefixcurve CLI with --tokenizer DIR.", file=sys.stderr)
        return 2

    def send(packet):
        # The private pipe may carry sensitive tokens. The parent never forwards it.
        print(json.dumps(packet, separators=(",", ":"), ensure_ascii=True), flush=True)

    try:
        from transformers import AutoTokenizer
        import jinja2  # noqa: F401 - required for apply_chat_template
    except Exception:
        send(["error", 0, "deps"])
        return 2
    try:
        path = Path(sys.argv[2]).resolve(strict=True)
        if not path.is_dir():
            raise ValueError
        tokenizer = AutoTokenizer.from_pretrained(
            str(path), local_files_only=True, trust_remote_code=False)
        tokenizer.get_chat_template()
    except Exception:
        send(["error", 0, "load"])
        return 2
    try:
        if sys.argv[3] == "-":
            return read_chat(sys.stdin.buffer, tokenizer, send)
        with open(sys.argv[3], "rb") as stream:
            return read_chat(stream, tokenizer, send)
    except OSError:
        send(["error", 0, "read"])
        return 2


if __name__ == "__main__":
    sys.exit(main())
