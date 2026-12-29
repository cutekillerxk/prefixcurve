import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const read = async file => (await readFile(file, 'utf8')).replace(/\r\n?/g, '\n');
const digest = text => createHash('sha256').update(text).digest('base64');
async function bundle(file, define = {}) {
  const result = await build({
    entryPoints: [file], bundle: true, write: false, platform: 'browser',
    charset: 'utf8', format: 'iife', target: 'es2022', minify: true, define,
  });
  return result.outputFiles[0].text.replace(/\r\n?/g, '\n');
}

const profiles = {};
for (const name of ['conversation', 'synthetic', 'toolagent']) {
  for (const replicas of [1, 4]) {
    const id = name + '-' + replicas;
    profiles[id] = JSON.parse(await read(`dist/samples/${id}.json`));
  }
}
const assets = {
  profiles, example: await read('dist/small.jsonl'), worker: await bundle('dist/worker.mjs'),
};
const app = await bundle('dist/app.mjs', { __PACKED__: JSON.stringify(assets) });
const script = app.replace(/<\/script/gi, '<\\/script');
const css = await read('dist/style.css');
const icon = Buffer.from(await read('dist/mark.svg')).toString('base64');
const license = await read('LICENSE');
const policy = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'",
  "img-src data:", "worker-src blob:", `style-src 'sha256-${digest(css)}'`,
  `script-src 'sha256-${digest(script)}'`,
].join('; ');

const html = (await read('dist/index.html'))
  .replace(/<meta http-equiv="Content-Security-Policy" [^>]+>/, `<meta http-equiv="Content-Security-Policy" content="${policy}">`)
  .replace(/^ +(?:<link rel="canonical"|<meta (?:property="og:|name="twitter:)|<a data-t="offline").*\n/gm, '')
  .replaceAll('./mark.svg', 'data:image/svg+xml;base64,' + icon)
  .replace('class="brand" href="./"', 'class="brand" href="#"')
  .replace('<link rel="stylesheet" href="./style.css">', () => `<style>${css}</style>`)
  .replace('<script type="module" src="./app.mjs"></script>', '')
  .replace('</body>', () => `<!--\n${license}-->\n<script>${script}</script>\n</body>`);

if (!html.includes(policy) || !html.includes(script) || /(?:src|href)="\.\//.test(html)) {
  throw new Error('Offline build has unexpected dependencies. Check web/index.html.');
}
await mkdir('build', { recursive: true });
await writeFile('build/prefixcurve.html', html);
console.log(`build/prefixcurve.html · ${Buffer.byteLength(html)} bytes`);
