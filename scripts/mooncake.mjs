// Download only the published trace data, never user requests.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { profile, minimumFor, measure } from '../lib/profile.mjs';

const revision = '3cca71daccf2a7afb8fe3f0295358f70e3a69fdb';
const hashes = {
  conversation: 'b8cbb061a85206d729d91cdc2981f43c9e0d99209dce588d3af5f7934408b9df',
  toolagent: '48a2db1a13d3bc05e6330140c64f604ba366df20d3c9e128b5c35a01c1fa5f71',
  synthetic: 'bd070915a98fc0ed264d7cfef2ce746002eb3076a695ec31ba2674c0111ec131',
};
const base = `https://raw.githubusercontent.com/kvcache-ai/Mooncake/${revision}/FAST25-release/traces`;
const dir = process.argv[2] ?? '.cache';
await mkdir(dir, { recursive: true });
await mkdir('samples', { recursive: true });
const results = [];
for (const [dataset, digest] of Object.entries(hashes)) {
  const path = join(dir, dataset + '.jsonl');
  let bytes, downloaded;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const response = await fetch(`${base}/${dataset}_trace.jsonl`);
    if (!response.ok) throw new Error(`Trace download failed: ${response.status}`);
    downloaded = true; bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error(`Bad digest: ${dataset}`);
  if (downloaded) await writeFile(path, bytes);
  for (const route of ['pooled', 4]) {
    const p = profile(bytes.toString(), { route, blockSize: 512 });
    const { curve, ...summary } = p;
    const points = [0, 128, 1024, 8192, 32768, 262144].map(n => measure(p, n));
    const at95 = minimumFor(p, .95);
    results.push({ dataset, ...summary, at95, points });
    console.log(dataset, route, p.requests, at95, points.map(x => x.reusePercent.toFixed(2)));

    // Ship only the aggregate curve as run-length encoded consecutive deltas.
    const runs = [];
    let rank = 0, hits = 0;
    for (const [x,y] of curve) {
      const dx = x - rank, dy = (y - hits) / p.blockSize;
      if (runs.at(-3) === dx && runs.at(-2) === dy) runs[runs.length - 1]++;
      else runs.push(dx, dy, 1);
      rank = x;
      hits = y;
    }
    await writeFile(`samples/${dataset}-${p.replicas}.json`, JSON.stringify({ ...summary, runs }) + '\n');
  }
}
await writeFile('samples/benchmarks.json', JSON.stringify({ revision, results }, null, 2) + '\n');
