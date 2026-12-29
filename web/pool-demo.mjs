import { createPool } from './lib/pool.mjs';
import { createProfiler, measure } from './lib/profile.mjs';
import { l } from './copy.mjs';

const byId = id => document.getElementById(id);
const inputs = {
  partial: ['A+', 'B+', 'A+'],
  copies: ['B', 'A', 'A', 'B+'],
  aligned: ['B', 'A', 'B+'],
};

function why(example, two) {
  if (example === 'aligned') return l(
    'Each of the first two requests uses exactly one slot. The last request can still read B before it allocates the extra token.',
    '前两条请求各占满一个位置。最后一条先命中 B，再为多出的一个 token 分配空间。');
  if (example === 'copies') return two ? l(
    'The third request must recompute its final block for logits. A second copy of A takes the slot that held B. Try three slots.',
    '第三条请求要重算最后一块才能得到 logits。第二份 A 占用了原来存放 B 的位置。试试三个位置。') : l(
    'Two copies of A now fit beside B. The last request can read B before it needs a slot for its extra token.',
    '两份 A 和 B 现在可以同时保留。最后一条请求先读到 B，随后才为多出的 token 分配空间。');
  return two ? l(
    'B needs both slots while it runs. Its extra token displaces A, then leaves an empty slot. Try three slots to keep A.',
    '处理 B 时需要两个位置，多出的一个 token 会挤掉 A，结束后该位置又空了。改成三个位置试试。') : l(
    'The extra token fits in the spare slot. A survives the second request and saves 16 tokens on the third.',
    '多出的一个 token 可以放在空位里。第二条请求结束后仍保留 A，第三条就能复用 16 个 token。');
}

function draw() {
  const capacity = +byId('poolSlots').value;
  const example = byId('poolCase').value;
  const pool = createPool(capacity);
  const profiler = createProfiler({ blockSize: 16 });
  const body = byId('poolSteps');
  body.replaceChildren();
  let total = 0;
  for (const [i, label] of inputs[example].entries()) {
    const key = label[0], partial = label.endsWith('+');
    profiler.push({ input_length: partial ? 17 : 16, hash_ids: [key] });
    const hits = pool.prefill([key], partial).matched * 16;
    total += hits;
    const row = body.insertRow();
    const request = document.createElement('th');
    request.scope = 'row';
    request.textContent = (i + 1) + '. ' + key + (partial ? ' +1' : '');
    row.append(request);
    const cells = row.insertCell();
    const order = pool.order();
    for (let j = order.length - capacity; j < order.length; j++) {
      const chip = document.createElement('span');
      chip.textContent = order[j] ?? l('Free', '空');
      chip.className = 'slot ' + (order[j] ?? 'empty');
      cells.append(chip);
    }
    row.insertCell().textContent = String(hits);
  }
  const profile = profiler.finish();
  const tokens = count => count + ' / ' + profile.input + ' tokens';
  byId('poolLru').textContent = tokens(measure(profile, capacity).reused);
  byId('poolReplay').textContent = tokens(total);
  byId('poolReason').textContent = why(example, capacity === 2);
}

export function openPool() {
  draw();
  byId('pool').showModal();
}
byId('poolCase').onchange = byId('poolSlots').onchange = draw;
