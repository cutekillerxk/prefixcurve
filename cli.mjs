#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createProfiler, measure, minimumFor, curveCsv } from './lib/profile.mjs';

const help = `Usage: prefixcurve <trace.jsonl | -> [options]
  --block-size N       Tokens per block (default 16, use 512 for Mooncake FAST'25)
  --capacity A,B,C     Per-replica block counts (default 128,1024,8192)
  --route MODE         recorded, pooled, or a round-robin replica count
  --explain            Per-request first stop at the first requested capacity
  --json               Machine-readable report (omits all trace values and IDs)
  --csv                Every curve breakpoint plus the selected budgets (no --explain)
  --min-reuse PCT      Exit 1 below this % of all input at the first capacity

Example: prefixcurve examples/small.jsonl --block-size 4 --capacity 2,3 --explain
Exit codes: 0 success, 1 budget missed, 2 invalid input. See README for the model.`;

function integer(s, label, min = 0) {
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(+s) || +s < min) throw new Error(`Invalid ${label}`);
  return +s;
}

async function run(args) {
  if (args.includes('--help') || args.includes('-h')) return console.log(help);
  const opts = { route: 'recorded', blockSize: 16 };
  let path, json, csv, min, capacities = [128, 1024, 8192];
  const rows = [];
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--json': json = true; break;
      case '--csv': csv = true; break;
      case '--explain': opts.onRow = row => rows.push(row); break;
      case '--block-size': opts.blockSize = integer(args[++i], 'block size', 1); break;
      case '--capacity':
        capacities = (args[++i] ?? '').split(',').map(s => integer(s, 'capacity'));
        break;
      case '--route': {
        const route = args[++i];
        opts.route = ['recorded', 'pooled'].includes(route) ? route : integer(route, 'route', 1);
        break;
      }
      case '--min-reuse': {
        const s = args[++i];
        if (!/^\d+(\.\d+)?$/.test(s) || +s > 100) throw new Error('Invalid minimum reuse percent');
        min = +s;
        break;
      }
      default:
        if (path || (args[i].startsWith('-') && args[i] !== '-')) throw new Error('Unexpected argument. See --help.');
        path = args[i];
    }
  }
  if (!path) throw new Error('Expected JSONL path or - for stdin. See --help.');
  if (csv && (json || opts.onRow)) throw new Error('Use --csv without --json or --explain.');
  const input = path === '-' ? process.stdin : createReadStream(path);
  const p = createProfiler({ ...opts, explainAt: capacities[0] });
  let line = 0;
  for await (const value of createInterface({ input, crlfDelay: Infinity })) p.pushLine(value, ++line);
  const profile = p.finish();
  const { curve, ...summary } = profile;
  const points = capacities.map(n => measure(profile, n));
  const at95 = minimumFor(profile, .95);
  const failed = min !== undefined && points[0].reusePercent < min;
  if (csv) {
    process.stdout.write(curveCsv(profile, capacities));
  } else if (json) {
    console.log(JSON.stringify({
      ...summary, blocksFor95PctOfReusable: at95, points,
      requestsAtFirstCapacity: opts.onRow ? rows : undefined,
      gate: min === undefined ? undefined : { minimumPercent: min, passed: !failed },
    }, null, 2));
  } else {
    console.log(`${summary.requests} requests · ${summary.input} input tokens · ${summary.replicas} active replica(s) · ${summary.blockSize} tokens/block`);
    console.log(`Never seen: ${summary.cold}   Other replica only: ${summary.remote}   Lookup tail: ${summary.tail}`);
    console.log('Blocks/replica    Reused tokens    Capacity misses     Reuse %');
    for (const x of points) {
      console.log([x.capacity, x.reused, x.capacityMiss, x.reusePercent.toFixed(2) + '%']
        .map((v, i) => String(v).padStart([14, 17, 19, 12][i])).join(''));
    }
    console.log(`95% of locally reusable tokens: ${at95} blocks/replica (LRU model)`);
    for (const r of rows) {
      const f = r.first;
      const detail = f.block == null ? '' : ` at block ${f.block}`;
      const needed = f.minimumBlocks == null ? '' : ` (needs ${f.minimumBlocks} blocks)`;
      console.log(`#${r.request}  ${r.reused}/${r.input}  ${f.reason}${detail}${needed}`);
    }
    if (failed) console.error(`Below the ${min}% reuse budget at ${capacities[0]} blocks/replica.`);
  }
  if (failed) process.exitCode = 1;
}

run(process.argv.slice(2)).catch(error => {
  console.error('prefixcurve:', error.code ? `Could not read input (${error.code})` : error.message);
  process.exitCode = 2;
});
