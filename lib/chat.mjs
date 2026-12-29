import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const messages = new Map(Object.entries({
  deps: 'Optional chat mode needs Transformers and Jinja2 in the selected Python environment. See docs/chat.md.',
  load: 'Use a trusted local tokenizer directory containing a supported chat template.',
  read: 'Could not read the chat JSONL file.',
  size: 'Chat JSONL rows must fit in 4 MiB, including the line ending.',
  json: 'Expected one UTF-8 JSON object with unique keys per line.',
  messages: 'Expected text messages with role and content only (system, user, assistant).',
  last: 'End each chat with a user message. Assistant prefills are unsupported.',
  batch: 'Expected a chat body or a POST /v1/chat/completions batch envelope.',
  extensions: 'Unsupported chat option. Use text-only requests without tools, media, truncation or template overrides.',
  keys: 'Conflicting or invalid cache isolation or replica fields.',
  models: 'Use one model per tokenizer run. Keep the model field consistent.',
  template: 'The local tokenizer could not render this chat. Check roles and the template.',
}));
const failed = () => new Error('Chat conversion stopped before a complete trace was available. Check Python and the local tokenizer.');

// No public output until both the terminal count and a clean child exit agree.
// A producer that dies after a valid prefix must never pass a CI reuse gate.
export async function consumeChat(lines, status, visit) {
  let seen = 0, done = false, previous = 0;
  for await (const value of lines) {
    if (done) throw failed();
    let item;
    try { item = JSON.parse(value); } catch { throw failed(); }
    if (!Array.isArray(item)) throw failed();
    const [type, n, row] = item;
    if (!Number.isSafeInteger(n) || n < 0) throw failed();
    if (type === 'done' && n === seen) {
      done = true;
    } else if (type === 'error' && messages.has(row)) {
      throw new Error((n ? 'Line ' + n + ': ' : '') + messages.get(row));
    } else if (type === 'row' && n > previous) {
      previous = n;
      visit(row, n, ++seen);
    } else throw failed();
  }
  if (!done || await status !== 0) throw failed();
}

export async function readChat(path, tokenizer, visit) {
  const python = process.env.PREFIXCURVE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const worker = fileURLToPath(new URL('../scripts/chat_tokens.py', import.meta.url));
  const child = spawn(python, ['-E', '-B', worker, '--worker', tokenizer, path], {
    stdio: [path === '-' ? 'inherit' : 'ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  let launchError = false;
  const status = new Promise(resolve => {
    child.once('error', () => { launchError = true; resolve(-1); });
    child.once('close', code => resolve(code));
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    await consumeChat(lines, status, visit);
  } catch (error) {
    if (launchError) throw new Error('Could not start Python for chat mode. Set PREFIXCURVE_PYTHON to its executable.');
    throw error;
  } finally {
    lines.close();
    if (child.exitCode === null && child.pid) child.kill();
    await status;
  }
}
