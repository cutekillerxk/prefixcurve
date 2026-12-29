import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import assert from 'node:assert/strict';

const mime = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.mjs': 'text/javascript', '.json': 'application/json', '.jsonl': 'text/plain' };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const file = pathname === '/prefixcurve/' ? 'index.html' : pathname.slice('/prefixcurve/'.length);
  if (!pathname.startsWith('/prefixcurve/') || !/^(?:lib\/|samples\/)?[\w-]+\.\w+$/.test(file)) {
    return res.writeHead(404).end();
  }
  try {
    const body = await readFile('dist/' + file);
    res.writeHead(200, { 'Content-Type': mime[extname(file)] }).end(body);
  } catch { res.writeHead(404).end(); }
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}/prefixcurve/`;
  const page = await browser.newPage({ locale: 'en-US' });
  const unexpected = [];
  page.on('request', r => {
    if (r.method() !== 'GET' || !r.url().startsWith(url)) unexpected.push(r.method());
  });
  page.on('pageerror', e => unexpected.push(e.message));
  await page.goto(url, { waitUntil: 'networkidle' });
  assert.equal(await page.textContent('#percent'), '35.25%');

  async function use(rows) {
    await page.click('#open');
    await page.fill('#paste', rows.map(input_ids => JSON.stringify({ input_ids })).join('\n'));
    await page.fill('#size', '1');
    await page.click('#analyze');
    await page.waitForSelector('#importer', { state: 'hidden' });
  }
  const x = [1,2], y = [3,4];
  await page.fill('#capacity', '1');
  await use([x,x,y]);
  await page.selectOption('#route', 'pooled');
  assert.equal(await page.textContent('#percent'), '16.67%');
  await use([x,y,x]);
  assert.equal(await page.inputValue('#route'), 'pooled');
  assert.equal(await page.inputValue('#capacity'), '1');
  assert.equal(await page.textContent('#percent'), '0.00%');
  await page.click('[data-value="1024"]');
  await page.locator('#range').press('ArrowLeft');
  const budget = Number(await page.inputValue('#capacity'));
  assert(budget > 990 && budget < 1024);
  await use([x,y]);
  assert(await page.isDisabled('#set95'));
  await page.goto(url + '?trace=conversation&blocks=1024&lang=zh', { waitUntil: 'networkidle' });
  assert.equal(await page.textContent('#percent'), '4.61%');
  assert((await page.textContent('h1')).includes('缓存'));
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 920 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  assert.deepEqual(unexpected, []);
  console.log('Chrome passed sample, import, repeated-budget, slider, language and viewport checks.');
} finally {
  await browser.close();
  server.close();
}
