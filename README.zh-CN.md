# PrefixCurve

**多分配多少 KV 缓存才有用？** 导入分词后的请求，单次扫描就能得到不同 LRU 容量对应的前缀复用率，还能定位某次请求在第几个块停止命中。浏览器和命令行共用计算内核，无需 GPU、模型权重或 API 密钥。

[打开中文版演示](https://cutekillerxk.github.io/prefixcurve/?lang=zh) · [下载离线 HTML](https://github.com/cutekillerxk/prefixcurve/releases/latest/download/prefixcurve.html) · [English](README.md) · [计算模型](docs/model.md) · [复现实验](docs/benchmark.md)

[把工单编号换个位置](https://cutekillerxk.github.io/prefixcurve/?lang=zh#chat)。8 条虚构请求，输入总量同为 792 个 token。每块 16 个 token，单个副本有 8 个可用块时，编号放在说明前只能复用 0 个 token，放在说明后能复用 448 个。需要保留的公共前缀仅有 4 块，最长请求则需要 7 个位置才能完成预填充。

[![交互式容量曲线与相同总预算下的路由比较](docs/profiler-zh.png)](https://cutekillerxk.github.io/prefixcurve/?lang=zh)

## 用一个问题试试

每个缓存块存 512 个 token，单副本容量 1,024 块。按 [Mooncake FAST’25 轨迹](https://github.com/kvcache-ai/Mooncake/tree/3cca71daccf2a7afb8fe3f0295358f70e3a69fdb/FAST25-release/traces) 的文件顺序回放时，工具与智能体请求能复用 35.25% 的输入，[对话请求](https://cutekillerxk.github.io/prefixcurve/?trace=conversation&blocks=1024&lang=zh) 只能复用 4.61%。切换到四副本后，可以在底部按相同总容量比较。

工具与智能体这组还有 44,201,472 个 token 在同一副本出现过，但已被淘汰。增大容量有机会找回它们。首次出现的 81,894,400 个 token 则需要另查前缀结构。侧栏的 95% 只针对有过匹配历史的部分。

**只知道可用显存？** 打开[从 GiB 换算](https://cutekillerxk.github.io/prefixcurve/?lang=zh#memory)。假设 KV 为 16 位、未分片，每块 512 个 token。每副本 8 GiB 纯 KV 数据预算，按 Qwen2.5-7B 的形状可放 292 块，按 Qwen3-8B 可放 113 块。可导入本地文本模型 `config.json`。模型权重、活跃请求、内存对齐等开销需先扣除。[公式、适用范围和复现记录](docs/memory.md)。

选题来自 vLLM 社区的[离线分析需求](https://github.com/vllm-project/vllm/issues/47993)和[未命中归因讨论](https://github.com/vllm-project/vllm/issues/60044)。这里定义的是串行、全块、只考虑输入的 LRU 模型。真实延迟、吞吐、并发占用、生成内容和线上淘汰原因需要另行测量。

## 跑通一个小例子

下载 `prefixcurve.html` 后可以断网双击打开，无需安装任何程序。选“打开本地轨迹 → 填入示例 → 分析轨迹”，把每副本块数从 2 改到 3，观察复用率从 17.78% 变到 26.67%。

准备 Node.js 20+ 和 Git，克隆后即可运行。

```sh
git clone https://github.com/cutekillerxk/prefixcurve.git
cd prefixcurve
node cli.mjs examples/small.jsonl --block-size 4 --capacity 2,3 --explain
```

共 6 次请求、45 个输入 token。每副本 2 块时可复用 8 个，增加到 3 块时可复用 12 个。查看第 4 次请求，会看到第 2 个块需要至少 3 个缓存位。第 2 次请求换了副本，第 6 次请求则因为要重算末尾 token 而达到查找上限。

## 两个位置为什么存不住两个前缀？

[逐步查看三条 17 个 token 的请求](https://cutekillerxk.github.io/prefixcurve/?lang=zh#pool)。按 A、B、A 的顺序输入，每块 16 个 token。只考虑完整前缀的保留时，第三条可复用 16 个 token。实际分配两个可用位置做串行预填充时，B 多出的一个 token 会挤掉 A，最终只复用 0 个。把可用位置增至 3 个，两个结果就一致了。

保持原来的容量还能命中吗？[只留两个位置，把 B 缩短一个 token](https://cutekillerxk.github.io/replay-notes/?lang=zh#cache/2/16)。B 不再需要临时块，第三条请求就能复用 16 个 token。

```sh
node cli.mjs examples/partial.jsonl --capacity 2 --check-pool --explain
```

`--check-pool` 需要用 `--capacity` 指定单个正整数，表示每个副本的可用位置数，已扣除保留空块。它会给出两种计算首次出现差异的请求编号。此时 `--min-reuse` 按预填充结果判断。单条输入放不下会返回 2。该模式不支持 CSV 或 GiB 换算。详见[计算假设与 vLLM 对照实验](docs/pool.md)。

把 Mooncake 的 39,632 条记录按三种容量逐条重放，预填充模拟在 **118,896 次比较**中都与 vLLM 0.36.0 的缓存管理器一致。只按完整前缀保留计算的曲线有 31 次结果不同。公开轨迹只提供块标识，[实验](docs/pool.md#what-changed-on-the-three-mooncake-traces)用占位 token 保留完整块的前缀关系，每次只处理一条请求。

## 定位两条请求从哪里开始不同

```sh
node cli.mjs examples/small.jsonl --block-size 4 --capacity 2 --compare 1,2 --explain
```

第 1、2 条请求的前 8 个 token 一样，第 9 个开始不同。理论上能共享两块，但它们被分给了不同副本。`--compare` 按文件里的非空请求从 1 开始编号，按参照请求、候选请求的顺序给出首个差异位置和变化的隔离字段名。`--explain` 则解释给定容量下的逐请求回放。[字段说明](docs/compare.md)。

**手里只有聊天请求？** 可选的 `--tokenizer` 模式会在本机读取可信的分词器目录，支持纯文本的 `messages` 和批量请求的 `body.messages`。准备 Node 20+、Python 3.10+，在独立 Python 环境中运行下列命令。前两条需联网，分词和分析可断网运行。

```sh
python -m pip install transformers==5.20.2 tokenizers==0.23.3 jinja2==3.1.6
hf download Qwen/Qwen2.5-7B-Instruct config.json tokenizer_config.json tokenizer.json --revision a09a35458c702b33eeacc393d103063234e8bc28 --local-dir .cache/qwen25
node cli.mjs examples/chat-late.jsonl --tokenizer .cache/qwen25 --block-size 16 --capacity 2,8 --compare 1,2 --json
python scripts/verify_chat.py .cache/qwen25
```

只下载配置和分词文件。命令行仅在分词全部成功后才输出结果，不生成中间轨迹文件。请使用与部署一致的分词器和聊天模板。工具、图片、自定义模板参数和截断等场景请提供实际的 token ID。移动指令位置可能影响回答质量，需要另行评测。[输入约束与两份实验](docs/chat.md)。

## 分析自己的数据

按到达顺序每行写一条 JSON。整份文件只用一种表示。

```jsonl
{"input_ids":[101,42,17,9,30],"replica":"east","namespace":"tenant-a"}
{"input_ids":[101,42,17,9,51],"replica":"east","namespace":"tenant-a"}
```

- 输入渲染对话模板后的 `input_ids` 或 `prompt_token_ids`。已有块标识时也可提供 `hash_ids` 和 `input_length`，块大小须与原始轨迹一致。超过安全整数范围的块标识请用字符串。
- `model`、`namespace`、`cache_salt`、`lora_id` 参与匹配隔离。未在这些字段中表示的隔离条件需要自己并入 `namespace`。
- `--route recorded` 按 `replica` 记录路由，省略副本时默认为 0。`--route pooled` 合并缓存，`--route 4` 用四副本轮询。容量参数指每个副本的块数。
- 用 `--kv-layout qwen2.5-7b --kv-gib 8` 替代 `--capacity`。布局也可选 `qwen3-8b` 或本地 `config.json` 路径。限普通全注意力、K/V 等维的 Llama、Qwen2、Qwen3 文本配置。滑动窗口、混合注意力、MLA、量化 KV、跨卡分片请直接使用运行时块数。
- `--json` 输出机器可读报告。`--explain` 和 `--min-reuse 25` 都使用第一个容量。复用率低于 25% 时示例门槛返回退出码 1，输入错误返回 2，正常返回 0。
- `node cli.mjs trace.jsonl --block-size 4 --capacity 1024 --csv > curve.csv` 导出零容量、每个复用率变化点和指定容量的汇总数据。列与网页导出一致。`--csv` 不能和 `--json`、`--compare`、`--check-pool` 或 `--explain` 同时使用。

将上面两行保存为 `trace.jsonl`，执行 `node cli.mjs trace.jsonl --block-size 4 --capacity 512 --min-reuse 25`，共 10 个 token，其中 4 个复用，40% 通过门槛。若每块为 16 个 token，两行都不足整块。

**隐私**　token ID 可以还原原文。网页在本地 Worker 中完成计算，只请求静态文件及内置示例。命令行不回显原始 ID。分享统计结果前请检查请求长度等信息。网页限制为 32 MiB、25 万条请求、40 万次完整块访问、30 秒。更大的文件请改用命令行，索引仍会占用内存。

## 核验

依次运行 `npm ci --ignore-scripts` 和 `npm run offline`，即可生成单文件 `build/prefixcurve.html`。安装了 Chrome 时，`npm run test:browser` 会测试网页版和离线版，并逐字节核对浏览器与命令行导出的 CSV。

**何时值得建索引？** 在 23,608 条工具与智能体请求上，只测 1 档容量时，直接模拟的耗时中位数为 27.3 ms，建索引为 69.3 ms。扫描 128 档时，两者分别为 426.4 ms 和 67.1 ms。每组在 Windows x64、Node 24.16.0 上交替运行 7 次，包含索引构建，不含文件读取与 JSON 解析。该结果衡量轨迹分析耗时。[完整区间和方法](docs/benchmark.md#when-does-it-pay-to-build-the-index)可用 `npm run benchmark`、`node scripts/sweep.mjs` 复现。

`npm test` 在 3,240 组配置下对照直接模拟的 LRU。`npm run benchmark` 下载固定版本的公开数据，随后 `python scripts/verify.py` 用 Python 独立核对 39,632 条请求的 180 个统计值。`npm run build` 生成网页，可用 `python -m http.server 8080 --bind 127.0.0.1 --directory dist` 预览。

采用 MIT 许可。实现、测试、评估与文档均使用了 Codex 辅助。项目与 vLLM 和 Mooncake 官方无隶属关系。
