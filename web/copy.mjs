const zh = {
  poolPitch:'一条 17 个 token 的请求可以占用两个位置，结束后却只留下一个完整块。',
  poolPlay:'查看淘汰过程 →', poolTitle:'第一个缓存块去哪了？',
  poolIntro:'A 和 B 是两段不同的前缀，各有 16 个 token。看看单个副本在每条请求结束后还保留了哪些块。',
  poolCase:'请求组合', poolPartial:'尾块未填满', poolCopies:'重复写入', poolAligned:'前两条正好满块',
  poolSlots:'可用位置数', poolRequest:'请求', poolOrder:'释放后', poolHits:'复用数',
  poolKey:'“+1”表示再加一个 token。左侧的位置最先被覆盖。',
  poolIdeal:'LRU 曲线', poolPhysical:'串行预填充', poolRun:'运行命令行并与 vLLM 对照 ↗',
  ticketDemo:'提示词实验', chatTitle:'工单编号该放在哪里？',
  chatIntro:'8 条虚构报销请求共用一段说明。两组实验只改变工单编号的位置。',
  chatBlock:'每块 token 数', chatLimit:'保留预算（token）',
  chatModel:'单副本串行 LRU 模拟。使用 Qwen2.5-7B-Instruct 分词器，未评测回答质量或推理速度。',
  chatRun:'查看两份提示词和复现实验 ↗', chatGuide:'只有聊天消息？可在命令行用本地分词器转换 ↗',
  convert:'从 GiB 换算', memoryTitle:'从 KV 显存换算块数',
  memoryHelp:'请输入单副本可用于保留前缀的 KV 数据预算。先扣除模型权重、活跃请求、内存对齐和其他开销。',
  layout:'示例模型布局或本地 config.json', customLayout:'打开本地 config.json…',
  configLabel:'Llama、Qwen2 或 Qwen3 文本模型配置 · 最大 1 MiB',
  gib:'单副本 KV 数据预算（GiB）', applyBudget:'应用此块数',
  memoryLimits:'假设所有层均为全注意力，K、V 的维度相同，KV 精度为 16 位且未分片。示例布局仅用于换算，不改变轨迹。',
  compare:'固定总预算下的路由对比', mode:'路由', idle:'闲置', each:'每副本块数', rate:'复用率',
  fair:'同一总预算在副本间平均分配，不能整除的块保持闲置。模型只比较提示词复用率。',
  title:'KV 缓存容量估算', subtitle:'在给定的缓存块预算内，能复用多少输入 token？',
  load:'打开本地轨迹', method:'计算方法', toolagent:'工具与智能体', conversation:'对话',
  synthetic:'合成数据', local:'本地轨迹', reuse:'输入 token 复用率', axis:'每副本块数 · 对数轴',
  budget:'缓存预算', routing:'路由方式', single:'单副本', four:'4 副本轮询', recorded:'按原始记录',
  per:'每副本块数', target:'覆盖可复用部分的 95% 需要', breakdown:'输入 token 去向',
  foot:'按顺序模拟 LRU · 只复用完整块 · 不预测延迟',
  offline:'下载离线 HTML ↓',
  privacy:'只在当前页面处理。不会上传或保存数据，关闭页面即可清除。',
  file:'JSONL 文件 · 最大 32 MiB', paste:'也可以粘贴 JSONL', example:'填入示例',
  blockSize:'每块 token 数', analyze:'分析轨迹',
  hint:'每行一条请求。支持 input_ids、prompt_token_ids，或 hash_ids 与 input_length。Mooncake FAST’25 使用 512。',
  read:'查看模型与核验方法 ↗',
};
const en = Object.fromEntries([...document.querySelectorAll('[data-t]')].map(e => [e.dataset.t, e.textContent]));
export let cn = navigator.language.toLowerCase().startsWith('zh');
export const l = (a, b) => cn ? b : a;
export const fmt = n => n.toLocaleString('en-US');
export function translate(toggle = false) {
  if (toggle) cn = !cn;
  document.documentElement.lang = l('en', 'zh-CN');
  const toggleButton = document.getElementById('lang');
  toggleButton.textContent = l('中文', 'English');
  toggleButton.lang = l('zh-CN', 'en');
  for (const el of document.querySelectorAll('[data-t]')) {
    el.textContent = (cn ? zh : en)[el.dataset.t];
  }
  document.getElementById('range').setAttribute('aria-label', l('Blocks per replica', '每副本块数'));
  document.querySelectorAll('.close').forEach(b => b.setAttribute('aria-label', l('Close', '关闭')));
  document.getElementById('datasets').setAttribute('aria-label', l('Dataset', '轨迹选择'));
  document.getElementById('notes').replaceChildren(...[
    l('Each request looks up its longest exact prefix, then promotes every complete block in reverse order. A shared parent stays warmer than its children. Each replica evicts the least recently used blocks first.',
      '按文件顺序，在每次请求开始时匹配最长的完整前缀。请求结束后，从深到浅更新所有完整块，共享父块比子块更晚淘汰。每个副本独立按 LRU 淘汰。'),
    l('The last input token is always recomputed for logits. The tail includes that token and anything else needed to round the lookup down to a full block. Percentages use all input tokens as the denominator.',
      '为计算 logits 始终保留最后一个输入 token。尾部还包括向下取整到完整块时剩下的内容。复用率的分母是所有输入 token。'),
    l('The 95% target uses only tokens that have a matching earlier prefix on the same replica. Changing routing also changes the ceiling. Four replicas at the same setting use four times the total block budget.',
      '95% 目标只考虑当前副本曾见过的可复用部分。改变路由会改变复用上限。每副本块数不变时，四副本合计预算为单副本的四倍。'),
    l('The chart samples a log₂ axis shifted by one to include zero. Each selected value and every CSV breakpoint is exact under this serial model. Timing, generated output, live requests and offloading are outside its scope.',
      '图表使用 log₂(块数 + 1) 采样。所选点和 CSV 中的拐点均为串行模型下的精确值。模型不涉及时间、生成内容、并发请求或卸载。'),
    l('Built-in curves use aggregate results from the Mooncake FAST’25 traces. The 512-token hashes cannot be split into smaller blocks. For other sizes, supply token IDs.',
      '内置曲线来自 Mooncake FAST’25 轨迹的汇总结果。原始块标识对应 512 个 token，无法继续拆分。若要更改块大小，请提供 token ID。'),
  ].map(text => {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
  }));
}
export function categories() {
  return [
    ['reused', l('Reused', '已复用'), l('Fits this budget', '容量内可复用')],
    ['capacityMiss', l('Over budget', '容量不足'), l('Seen here, fell out of LRU', '本副本曾见，已被淘汰')],
    ['remote', l('Other replica', '仅其他副本见过'), l('Never seen on this replica', '未在当前副本出现过')],
    ['cold', l('New prefix', '首次出现'), l('Unseen across all replicas', '所有副本都未见过此前缀')],
    ['tail', l('Lookup tail', '尾部保留'), l('Partial block or final token', '保留末 token 后的剩余部分')],
  ];
}
