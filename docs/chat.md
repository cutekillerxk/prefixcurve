# Analyze chat JSONL without loading model weights

[Try the prompt experiment](https://cutekillerxk.github.io/prefixcurve/#chat) · [中文演示](https://cutekillerxk.github.io/prefixcurve/?lang=zh#chat) · [Pair comparison](compare.md) · [Replay assumptions](model.md)

A ticket number near the top of every system message can prevent the rest of the instructions from ever matching. The [first file](../examples/chat-early.jsonl) puts a different case ID before the instructions. The [second file](../examples/chat-late.jsonl) puts it after them. Both contain the same eight synthetic expense requests, in the same order.

## The effect of one moving field

A single replica starts empty, retains eight 16-token blocks and processes the eight requests in order. Both variants have 792 input tokens. The first request always starts cold.

| Case ID | First difference between requests 1 and 2 | Common tokens | Shared full blocks | Reused tokens across all 8 |
|---|---:|---:|---:|---:|
| Before the instructions | 5 | 4 | 0 | 0 / 792 (0%) |
| After the instructions | 79 | 78 | 4 | 448 / 792 (56.57%) |

In the second run, the next seven requests can each reuse four complete blocks. That gives `7 × 4 × 16 = 448`. With room for only two blocks the same input reuses 224 tokens. With a block size of 128 there are no complete shared blocks.

The browser ships only pretokenized synthetic examples for this experiment. Both tokenizers below produced identical ID arrays for these prompts. Other text or models may differ. Reordering instructions can change model behavior. Keep trusted instructions separate from user input and evaluate answer quality independently. These numbers measure simulated input reuse.

Four retained blocks capture all four shared blocks, but the longest prompt needs seven usable slots during prefill at this block size. [Replay the full allocation](pool.md) with `--capacity 8 --check-pool`. A smaller retention budget alone cannot determine whether the prompt fits.

[![Ticket ID first versus instructions first, with a 128-token budget and 16-token blocks](chat.png)](https://cutekillerxk.github.io/prefixcurve/#chat)

## Run the two files

Already have token IDs? Run the regular [Node CLI](../README.md#use-your-own-data) directly. Text-chat mode is optional. Use Node 20+, a Python 3.10+ environment and a trusted local tokenizer with its chat template. These are the versions tested with Python 3.10 and 3.12.

```sh
python -m pip install transformers==5.20.2 tokenizers==0.23.3 jinja2==3.1.6
hf download Qwen/Qwen2.5-7B-Instruct config.json tokenizer_config.json tokenizer.json --revision a09a35458c702b33eeacc393d103063234e8bc28 --local-dir .cache/qwen25
```

The [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/guides/cli) downloads three public tokenizer and configuration files. Skip that command if the files already exist. No weights, inference server or API keys are needed. Once the environment and directory are ready, the analysis works disconnected.

```sh
node cli.mjs examples/chat-early.jsonl --tokenizer .cache/qwen25 --block-size 16 --capacity 2,8 --compare 1,2 --explain
node cli.mjs examples/chat-late.jsonl --tokenizer .cache/qwen25 --block-size 16 --capacity 2,8 --compare 1,2 --json
python scripts/verify_chat.py .cache/qwen25
```

The CLI starts `python` on Windows and `python3` on macOS and Linux. Set `PREFIXCURVE_PYTHON` to the full path of the Python executable in your environment if it differs. Arguments are passed directly to the interpreter. The `--tokenizer` option accepts a local folder, not a remote model ID.

From a checkout, [verify_chat.py](../scripts/verify_chat.py) independently renders each template to text, tokenizes without adding special tokens again, compares all IDs with the browser fixture and checks seven CLI capacities against an OrderedDict replay. Run the same check for the second pinned tokenizer with the following commands.

```sh
hf download Qwen/Qwen3-8B config.json tokenizer_config.json tokenizer.json --revision b968826d9c46dd6066d109eabc6255188de91218 --local-dir .cache/qwen3
python scripts/verify_chat.py .cache/qwen3
```

| Tokenizer files | SHA-256 of `tokenizer.json` |
|---|---|
| [Qwen2.5-7B-Instruct](https://huggingface.co/Qwen/Qwen2.5-7B-Instruct/tree/a09a35458c702b33eeacc393d103063234e8bc28) | `c0382117ea329cdf097041132f6d735924b697924d6f6fc3945713e96ce87539` |
| [Qwen3-8B](https://huggingface.co/Qwen/Qwen3-8B/tree/b968826d9c46dd6066d109eabc6255188de91218) | `aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4` |

## Use your own chat data

Each nonblank UTF-8 JSONL line can be a plain chat-completions request or a batch entry with a `body`. Use a single tokenizer and a single model value throughout. The following two records can be analyzed together.

```jsonl
{"model":"sample","messages":[{"role":"user","content":"Check a travel receipt"}],"replica":0}
{"custom_id":"row-2","method":"POST","url":"/v1/chat/completions","body":{"model":"sample","messages":[{"role":"user","content":"Check a travel invoice"}]},"replica":1}
```

- Use text-only `messages`. Each element has exactly `role` and a string `content`. Roles are `system`, `user` and `assistant`. The final message must be a user turn. The template must support that sequence.
- Rows can include `model`, `namespace`, `cache_salt`, `lora_id` and `replica` on the request or envelope. Conflicting inner and outer values stop the run. Only strings, safe integers or null are accepted. `custom_id` is ignored. It is never inserted into the prompt.
- Each line, including its line ending, is limited to 4 MiB. A malformed row, duplicate key, mixed model label or unsupported option ends the run with code 2. The [reader](../scripts/chat_tokens.py) lists the accepted sampling and metadata fields.
- Tools, images, role names beyond the three above, typed content arrays, template overrides, response schemas, explicit truncation and assistant continuation are outside this adapter. Export actual `input_ids` after all such processing when available.
- PrefixCurve uses the local [chat template](https://huggingface.co/docs/transformers/chat_templating) with `add_generation_prompt=True`, no padding and no truncation. Match the tokenizer, template, deployment settings and request order to your serving system. A model label alone cannot verify that match. Treat estimates for a different or proprietary tokenizer as hypothetical.

## Privacy and failures

The adapter requests [offline loading](https://huggingface.co/docs/transformers/installation#offline-mode) with `local_files_only=True` and `trust_remote_code=False`. Use trusted tokenizer assets. Chats, isolation values and reversible token IDs pass through local process memory. No intermediate trace is written. Reports omit these values, but lengths, positions, shared counts and the names of changed isolation fields can still be sensitive.

The parent only emits a report after it receives a final row count and a successful Python exit. Even a final malformed row prevents a passing `--min-reuse` result. When piping your own upstream program into `-`, check its exit status separately. End-of-file alone cannot tell the CLI whether that external producer succeeded.

The [CI example](../scripts/check_chat.py) creates a tiny tokenizer in a temporary directory. It checks disk input, standard input, isolation, output redaction and a final invalid row without downloading any tokenizer or model.
