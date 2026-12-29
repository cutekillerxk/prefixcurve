import { createProfiler, measure } from './lib/profile.mjs';
import { createComparison } from './lib/compare.mjs';
import { fmt, l } from './copy.mjs';
import { chats } from './chat-sample.mjs';

const byId = id => document.getElementById(id);
const part = (tag, text, css) => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (css) node.className = css;
  return node;
};

function draw() {
  const blockSize = +byId('chatBlock').value;
  const budget = +byId('chatLimit').value;
  const capacity = Math.floor(budget / blockSize);
  const boxes = [];
  let longest = 0, largestPrefill = 0;
  for (const key of ['early', 'late']) {
    const profiler = createProfiler({ blockSize }), pair = createComparison([1, 2], blockSize);
    for (const [i, ids] of chats[key].entries()) {
      const row = { input_ids: ids };
      largestPrefill = Math.max(largestPrefill, Math.ceil(ids.length / blockSize));
      profiler.push(row);
      pair.observe(i + 1, row);
    }
    const profile = profiler.finish();
    const metric = measure(profile, capacity), comparison = pair.finish();
    longest = Math.max(longest, comparison.commonTokens);
    const card = part('section', '', 'case');
    const header = part('div', '', 'case-label');
    header.append(
      part('h3', key === 'early' ? l('ID first', '编号在前') : l('Instructions first', '说明在前')),
      part('strong', metric.reusePercent.toFixed(2) + '%'),
    );
    const order = part('div', '', 'prompt-order');
    const id = part('span', l('Case A … H', '工单 A … H'), 'variable');
    const common = part('span', l('Shared instructions', '固定说明'), 'stable');
    order.append(...(key === 'early' ? [id, common] : [common, id]));
    const d = comparison.firstDifferenceToken, c = comparison.commonTokens;
    const other = part('p', l('Requests 1 and 2 differ at token ' + d + ' (' + c + ' in common).',
      '请求 1、2 共有 ' + c + ' 个前缀 token，第 ' + d + ' 个开始不同。'));
    const stat = part('div', '', 'case-result');
    const bar = part('div', '', 'case-bar');
    const amount = part('div', '');
    amount.style.width = metric.reusePercent + '%';
    bar.append(amount);
    stat.append(bar, part('span', fmt(metric.reused) + ' / ' + fmt(profile.input) + l(' tokens reused', ' 个 token 复用')));
    card.append(header, order, other, stat);
    boxes.push(card);
  }
  byId('chatCases').replaceChildren(...boxes);
  const explanation = l(
    'Only full prefix blocks count. A different ID breaks the match for everything after it.',
    '只有完整前缀块可以复用。工单编号一旦不同，后面相同的说明也无法再命中。');
  byId('chatConclusion').textContent = !capacity
    ? l('No whole blocks fit. Increase the budget or reduce the block size.',
      '当前预算放不下一个完整块。请增加预算或减小块长。')
    : blockSize > longest
      ? l('Even the longer common prefix has only ' + longest + ' tokens. Try a smaller block.',
        '较长的公共前缀也只有 ' + longest + ' 个 token。试试减小块长。')
      : l('Whole blocks retained: ', '可保留的整块数为 ') + capacity + l('. ', '。') + explanation;
  if (capacity < largestPrefill) {
    byId('chatConclusion').textContent += l(
      ' The longest prefill needs ' + largestPrefill + ' slots. This smaller budget models retention between requests only.',
      '最长请求预填充需要 ' + largestPrefill + ' 个位置。此处较小的预算只模拟请求之间保留的完整块。');
  }
}

export function openDemo() {
  draw();
  byId('chat').showModal();
}
byId('chatBlock').onchange = byId('chatLimit').onchange = draw;
