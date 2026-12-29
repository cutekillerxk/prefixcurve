import { configLimit, fromGiB, kvLayout, parseLayout, presets } from './lib/kv.mjs';
import { measure } from './lib/profile.mjs';
import { fmt, l } from './copy.mjs';
import { readSelected } from './read-file.mjs';

const el = id => document.getElementById(id);
const size = bytes => {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return bytes.toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' ' + units[i];
};

export function memoryTool(getProfile, setCapacity) {
  const dialog = el('memory'), layout = el('layout'), file = el('config'), apply = el('applyBudget');
  let active, candidate, custom, revision = 0;

  function invalid(message) {
    apply.disabled = true;
    candidate = null;
    el('memoryResult').className = 'invalid';
    el('blockResult').textContent = message;
    el('shapeResult').textContent = el('budgetResult').textContent = '';
  }

  function calculate() {
    const p = getProfile();
    if (!p) return;
    el('custom').hidden = layout.value !== 'file';
    const shape = layout.value === 'file' ? custom : kvLayout(presets[layout.value]);
    if (!shape) return invalid(l('Choose a supported text model config.json.', '请选择支持的文本模型 config.json。'));
    let result;
    try {
      result = fromGiB(shape, p.blockSize, el('gib').value);
    } catch {
      return invalid(l('Enter 0–1,000,000 GiB as a decimal number (up to 12 decimal places).',
        '请输入 0 至 1,000,000 GiB，最多保留 12 位小数。'));
    }
    if (result.capacity > 1e9) return invalid(l('Use 1 billion blocks or fewer.', '请将容量减至 10 亿块以内。'));
    candidate = { ...result, profile: p, label: layout.value === 'file' ? 'config.json' : layout.selectedOptions[0].textContent };
    apply.disabled = false;
    el('memoryResult').className = '';
    const reuse = measure(p, result.capacity).reusePercent.toFixed(2) + '%';
    el('blockResult').textContent = fmt(result.capacity) + l(' blocks  ·  ', ' 块  ·  ') + reuse + l(' reuse', ' 复用');
    el('shapeResult').textContent = shape.layers + l(' layers × ', ' 层 × ') + shape.kvHeads +
      l(' KV heads × ', ' 个 KV 头 × ') + shape.headDim + l(' dimensions', ' 维');
    el('budgetResult').textContent = size(result.bytesPerToken) + '/token  ·  ' +
      size(result.bytesPerBlock) + l('/block  ·  ', '/块  ·  ') +
      size(result.unusedBytes) + l(' left', ' 剩余');
  }

  function resetFile() {
    revision++;
    custom = undefined;
    file.value = '';
  }

  el('convert').onclick = () => { calculate(); dialog.showModal(); };
  layout.onchange = () => { resetFile(); calculate(); };
  el('gib').oninput = calculate;
  file.onchange = async () => {
    const ticket = ++revision, selected = file.files[0];
    custom = undefined;
    calculate();
    if (!selected) return;
    if (selected.size > configLimit) return invalid(l('File exceeds 1 MiB.', '文件超过 1 MiB。'));
    try {
      const bytes = await readSelected(selected, () => ticket === revision);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (ticket !== revision) return;
      custom = parseLayout(text);
      calculate();
    } catch {
      if (ticket === revision) invalid(l('Check the JSON and model dimensions. Mixed attention, sliding windows and MLA are unsupported.',
        '请检查 JSON 和模型维度。暂不支持混合注意力、滑动窗口和 MLA。'));
    }
  };
  dialog.onclose = () => {
    candidate = null;
    resetFile();
    if (layout.value === 'file') layout.selectedIndex = 0;
  };
  apply.onclick = () => {
    if (!candidate) return;
    if (getProfile() !== candidate.profile) return calculate();
    active = candidate;
    setCapacity(active.capacity);
    dialog.close();
  };
  return (p, capacity) => {
    el('convert').disabled = !p;
    if (p !== active?.profile) active = undefined;
    el('kvCost').hidden = !active;
    el('kvCost').textContent = active ? active.label + ' · ' +
      size(active.bytesPerBlock * capacity) + l(' KV per replica', ' KV / 副本') : '';
  };
}
