import { chromium, firefox, webkit } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const engine = process.env.TEST_BROWSER || 'chrome';
const browser = await ({ chrome: chromium, firefox, webkit })[engine].launch(
  engine === 'chrome' ? { channel: 'chrome' } : {}
);
try {
  const context = await browser.newContext({ locale: 'zh-CN', offline: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const unexpected = [];
  page.on('request', r => { if (/^https?:/.test(r.url())) unexpected.push(r.url()); });
  page.on('pageerror', e => unexpected.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') unexpected.push(msg.text()); });
  const file = pathToFileURL(process.argv[2] || 'build/prefixcurve.html');
  await page.goto(file.href + '?lang=zh');
  assert.equal(await page.textContent('#percent'), '35.25%');
  assert.match(await page.textContent('h1'), /缓存/);
  await page.click('#openChat');
  assert.deepEqual(await page.locator('#chatCases strong').allTextContents(), ['0.00%', '56.57%']);
  await page.selectOption('#chatLimit', '32');
  assert.match(await page.innerText('#chatCases'), /224 \/ 792/);
  assert.match(await page.innerText('#chatConclusion'), /需要 7 个位置/);
  await page.keyboard.press('Escape');
  await page.click('#openPool');
  assert.equal(await page.textContent('#poolLru'), '16 / 51 tokens');
  assert.equal(await page.textContent('#poolReplay'), '0 / 51 tokens');
  await page.selectOption('#poolSlots', '3');
  assert.equal(await page.textContent('#poolReplay'), '16 / 51 tokens');
  await page.selectOption('#poolCase', 'copies');
  assert.deepEqual(await page.locator('#poolSteps tr:nth-child(3) .slot').allTextContents(), ['B', 'A', 'A']);
  await page.selectOption('#poolSlots', '2');
  assert.equal(await page.textContent('#poolReplay'), '0 / 65 tokens');
  await page.selectOption('#poolCase', 'aligned');
  assert.equal(await page.textContent('#poolReplay'), '16 / 49 tokens');
  await page.keyboard.press('Escape');
  await page.click('#convert');
  assert.match(await page.textContent('#blockResult'), /292 块/);
  await page.selectOption('#layout', 'qwen3-8b');
  assert.match(await page.textContent('#blockResult'), /113 块/);
  await page.selectOption('#layout', 'file');
  await page.setInputFiles('#config', 'package.json');
  await page.waitForFunction(() => document.querySelector('#blockResult').textContent.includes('MLA'));
  assert(await page.isDisabled('#applyBudget'));
  await page.setInputFiles('#config', {
    name: 'config.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      model_type:'llama', num_hidden_layers:32, num_attention_heads:32, num_key_value_heads:8, head_dim:128,
    })),
  });
  await page.waitForFunction(() => !document.querySelector('#applyBudget').disabled);
  await page.click('#applyBudget');
  assert.equal(await page.inputValue('#capacity'), '128');
  assert.match(await page.textContent('#kvCost'), /8 GiB/);
  await page.fill('#capacity', '1024');
  for (const id of ['toolagent', 'conversation', 'synthetic']) {
    await page.click(`[data-id="${id}"]`);
    for (const route of ['4', 'pooled']) {
      await page.selectOption('#route', route);
      assert.doesNotMatch(await page.textContent('#routes'), /—/);
      assert.match(await page.textContent('#percent'), /^\d+\.\d\d%$/);
    }
  }
  await page.fill('#capacity', '2');
  await page.click('#open');
  await page.fill('#paste', 'invalid');
  await page.click('#analyze');
  await page.waitForFunction(() => !document.querySelector('#analyze').disabled);
  assert((await page.textContent('#error')).length > 0);
  await page.click('#example');
  await page.click('#analyze');
  await page.waitForSelector('#importer', { state: 'hidden' });
  assert.equal(await page.textContent('#percent'), '17.78%');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  const csv = await readFile(await download.path(), 'utf8');
  const cli = execFileSync(process.execPath, ['cli.mjs', 'examples/small.jsonl',
    '--block-size', '4', '--capacity', '2', '--csv'], { encoding: 'utf8' });
  assert.equal(csv, cli);
  await page.click('#open');
  await page.setInputFiles('#file', 'examples/small.jsonl');
  await page.fill('#size', '4');
  await page.click('#analyze');
  await page.waitForSelector('#importer', { state: 'hidden' });
  await page.fill('#capacity', '3');
  assert.equal(await page.textContent('#percent'), '26.67%');
  assert.deepEqual(unexpected, []);
  console.log(engine + ' passed offline samples, chat experiment, file import, worker retry and CSV parity with no HTTP requests.');
} finally {
  await browser.close();
}
