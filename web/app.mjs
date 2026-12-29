import { measure, minimumFor, curveCsv } from './lib/profile.mjs';
import { expand } from './lib/samples.mjs';
import { categories, fmt, l, translate } from './copy.mjs';
import { draw, extent, fromFraction, readPosition } from './plot.mjs';
import { memoryTool } from './memory.mjs';
import { readSelected } from './read-file.mjs';
import { openDemo } from './chat-demo.mjs';
import { openPool } from './pool-demo.mjs';

const el = id => document.getElementById(id);
const buttons = selector => [...document.querySelectorAll(selector)];
const cache = new Map();
// The single-file build injects samples and a worker so file: URLs need no server.
const packed = typeof __PACKED__ === 'undefined' ? null : __PACKED__;
let scale;
let dataset = 'toolagent', route = 'pooled', capacity = 1024, p, local, generation = 0;
const updateMemory = memoryTool(() => p, setCapacity);
const compact = n => Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n);

function compare() {
  const count = mode => mode === '4' ? 4 : mode === 'pooled' ? 1 : local.recorded.replicas;
  const total = capacity * count(route);
  el('budget-total').textContent = fmt(total) + l(' blocks total', ' 块总预算');
  const items = [...el('route').options].filter(o => !o.hidden).map(o => {
    const mode = o.value, replicas = count(mode);
    const other = dataset === 'local' ? local[mode] : cache.get(dataset + '-' + replicas);
    const size = Math.floor(total / replicas);
    const row = document.createElement('tr');
    if (mode === route) row.className = 'current';
    const label = mode === 'recorded' ? o.textContent + ' (' + replicas + ')' : o.textContent;
    for (const value of [label, fmt(size), fmt(total % replicas),
      other ? measure(other, size).reusePercent.toFixed(2) + '%' : '—']) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  });
  el('routes').replaceChildren(...items);
}

function display() {
  if (!p) return;
  const m = measure(p, capacity), cap = fmt(capacity);
  const count = fmt(p.requests), size = fmt(p.blockSize);
  el('source').textContent = l(`${count} requests  /  ${size} tokens per block`, `${count} 条请求  /  每块 ${size} 个 token`);
  el('percent').textContent = m.reusePercent.toFixed(2) + '%';
  el('ratio').textContent = l(`${compact(m.reused)} of ${compact(p.input)} tokens`, `${compact(m.reused)} / ${compact(p.input)} 个 token`);
  el('ceiling').textContent = l('Ceiling ', '上限 ') + (100 * p.reusable / p.input).toFixed(2) + '%';
  if (el('capacity').value !== String(capacity)) el('capacity').value = capacity;
  el('tokenCost').textContent = compact(capacity * p.blockSize) + ' tokens';
  updateMemory(p, capacity);
  el('range').value = Math.log2(capacity + 1) / scale * 1000;
  el('range').setAttribute('aria-valuetext', l(`${cap} blocks`, `${cap} 块`));
  for (const b of buttons('[data-value]')) b.setAttribute('aria-pressed', Number(b.dataset.value) === capacity);
  el('set95').disabled = !p.reusable;
  el('set95').lastElementChild.hidden = !p.reusable;
  el('threshold').textContent = p.reusable
    ? fmt(minimumFor(p, .95)) + l(' blocks per replica', ' 块 / 副本')
    : l('No eligible repeat on this route', '当前路由没有可复用的历史前缀');
  el('total').textContent = fmt(p.input) + l(' tokens', ' 个 token');
  const bars = [], legend = [];
  for (const [id, label, hint] of categories()) {
    if (m[id] > 0) {
      const bar = document.createElement('div');
      bar.className = id;
      bar.style.flex = m[id] + ' 0 0';
      bars.push(bar);
    }
    const item = document.createElement('div');
    const h = document.createElement('h3'), i = document.createElement('i');
    i.className = id;
    h.append(i, label);
    const n = document.createElement('strong');
    n.textContent = fmt(m[id]);
    const small = document.createElement('small');
    small.textContent = hint;
    item.append(h, n, small);
    legend.push(item);
  }
  el('legend').replaceChildren(...legend);
  el('stack').replaceChildren(...bars);
  draw(p, m, scale);
  compare();
}

async function loadSample(id) {
  if (cache.has(id)) return;
  if (packed) {
    cache.set(id, expand(packed.profiles[id]));
  } else {
    const response = await fetch(`./samples/${id}.json`);
    if (!response.ok) throw new Error('Sample unavailable');
    cache.set(id, expand(await response.json()));
  }
}

async function select(name, mode) {
  const revision = ++generation;
  try {
    const id = name + '-' + (mode === 'pooled' ? '1' : '4');
    if (name !== 'local' && !cache.has(id)) await loadSample(id);
    if (revision !== generation) return;
    dataset = name;
    route = mode;
    p = name === 'local' ? local[mode] : cache.get(id);
    scale = extent(p, capacity);
    el('notice').textContent = '';
    el('route').value = mode;
    el('route').querySelector('[value=recorded]').hidden = name !== 'local';
    for (const button of buttons('[data-id]')) {
      button.setAttribute('aria-pressed', button.dataset.id === dataset);
      if (button.dataset.id === 'local') button.hidden = !local;
    }
    display();
    if (name !== 'local') {
      const other = name + '-' + (mode === 'pooled' ? '4' : '1');
      if (!cache.has(other)) {
        await loadSample(other);
        if (revision === generation) compare();
      }
    }
  } catch {
    if (revision !== generation) return;
    el('route').value = route;
    el('notice').textContent = l('Could not load the demo. Retry or open a local trace.', '演示加载失败。请重试，或打开本地轨迹。');
  }
}

function setCapacity(value) {
  capacity = value;
  if (p) scale = Math.max(scale, extent(p, capacity));
  display();
}
for (const b of buttons('[data-id]')) b.onclick = () => select(b.dataset.id,
  b.dataset.id === 'local' ? 'recorded' : route === 'recorded' ? 'pooled' : route);
for (const b of buttons('[data-value]')) b.onclick = () => setCapacity(Number(b.dataset.value));
el('route').onchange = () => select(dataset, el('route').value);
el('range').oninput = e => { if (p) setCapacity(fromFraction(e.target.value / 1000, scale)); };
el('capacity').oninput = e => {
  if (e.target.validity.valid) setCapacity(e.target.valueAsNumber);
};
el('capacity').onblur = () => { el('capacity').value = capacity; };
el('set95').onclick = () => { if (p) setCapacity(minimumFor(p, .95)); };
el('plot').onclick = e => { if (p) setCapacity(readPosition(e, scale)); };
el('lang').onclick = () => { translate(true); display(); };
el('how').onclick = () => el('method').showModal();
el('openChat').onclick = openDemo;
el('openPool').onclick = openPool;
el('open').onclick = () => el('importer').showModal();
for (const button of buttons('.close')) button.onclick = () => button.closest('dialog').close();
function changedInput() {
  stop();
  el('error').textContent = '';
}
el('file').onchange = () => {
  changedInput();
  if (el('file').files.length) el('paste').value = '';
};
el('paste').oninput = () => { changedInput(); el('file').value = ''; };
el('size').oninput = changedInput;
el('example').onclick = async () => {
  changedInput();
  const ticket = importTicket;
  try {
    if (packed) {
      el('paste').value = packed.example;
    } else {
      const response = await fetch('./small.jsonl');
      if (!response.ok) throw new Error();
      const data = await response.text();
      if (ticket !== importTicket) return;
      el('paste').value = data;
    }
    el('file').value = '';
    el('size').value = 4;
  } catch {
    if (ticket !== importTicket) return;
    el('error').textContent = l('Could not load example.', '示例加载失败。');
  }
};

let worker, workerUrl, timer, importTicket = 0;
function stop() {
  importTicket++;
  clearTimeout(timer);
  worker?.terminate();
  if (workerUrl) URL.revokeObjectURL(workerUrl);
  worker = workerUrl = undefined;
  el('analyze').disabled = false;
}
el('importer').onclose = () => {
  stop();
  el('file').value = el('paste').value = el('error').textContent = '';
};
el('analyze').onclick = async () => {
  const file = el('file').files[0], text = el('paste').value;
  const blockSize = el('size').valueAsNumber;
  const error = message => { stop(); el('error').textContent = message; };
  if (!file && !text.trim()) return error(l('Choose a file or paste a trace.', '请选择文件或粘贴轨迹。'));
  if ((file?.size ?? new Blob([text]).size) > 32 * 1024 * 1024) return error(l('Over 32 MiB. Use the CLI.', '超过 32 MiB，请使用 CLI。'));
  if (!el('size').validity.valid) return error(l('Use 1–1,000,000 tokens per block.', '块大小须在 1 至 1,000,000 之间。'));
  const profiles = {}, ticket = ++importTicket;
  const current = () => ticket === importTicket && el('importer').open;
  el('analyze').disabled = true;
  el('error').textContent = l('Analyzing locally…', '正在本地分析…');
  timer = setTimeout(() => error(l('Over 30 s. Use the CLI.', '超过 30 秒，请使用 CLI。')), 30000);
  // Read in the selecting document before starting a Worker. Concurrent
  // blob-worker startup can delay a local file operation in Windows WebKit.
  let bytes;
  if (file) {
    try { bytes = await readSelected(file, current); }
    catch {
      if (current()) error(l('Could not read this file. Try opening it again.', '无法读取文件，请重新选择。'));
      return;
    }
    if (!current()) return;
  }
  const failed = () => {
    if (current()) error(l('Worker failed. Try a smaller trace or the CLI.', '处理失败，请缩小轨迹或使用 CLI。'));
  };
  try {
    if (packed) {
      workerUrl = URL.createObjectURL(new Blob([packed.worker], { type: 'text/javascript' }));
      worker = new Worker(workerUrl);
    } else {
      worker = new Worker('./worker.mjs', { type: 'module' });
    }
  } catch { return failed(); }
  worker.onerror = failed;
  worker.onmessage = ({ data }) => {
    if (!current()) return;
    if (data.error) return error(data.error);
    if (data.done) {
      local = profiles;
      el('importer').close();
      select('local', dataset === 'local' ? route : 'recorded');
    } else profiles[data.route] = data.result;
  };
  if (bytes) worker.postMessage({ bytes, blockSize }, [bytes]);
  else worker.postMessage({ text, blockSize });
};

el('save').onclick = () => {
  if (!p) return;
  const url = URL.createObjectURL(new Blob([curveCsv(p, [capacity])], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.download = `prefixcurve-${dataset}-${route}.csv`;
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
new ResizeObserver(() => { if (p) draw(p, measure(p, capacity), scale); }).observe(el('chart'));
translate();
const params = new URLSearchParams(location.search);
if (['toolagent','conversation','synthetic'].includes(params.get('trace'))) dataset = params.get('trace');
if (params.get('replicas') === '4') route = '4';
if (/^\d{1,9}$/.test(params.get('blocks'))) capacity = Number(params.get('blocks'));
if (params.has('lang') && (params.get('lang') === 'zh') !== document.documentElement.lang.startsWith('zh')) translate(true);
select(dataset, route).then(() => {
  if (location.hash === '#memory' && p && !document.querySelector('dialog[open]')) el('convert').click();
  if (location.hash === '#chat' && !document.querySelector('dialog[open]')) openDemo();
  if (location.hash === '#pool' && !document.querySelector('dialog[open]')) openPool();
});
