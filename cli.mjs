#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createProfiler, measure, minimumFor, curveCsv } from './lib/profile.mjs';
import { configLimit, fromGiB, kvLayout, parseLayout, presets } from './lib/kv.mjs';
import { createComparison } from './lib/compare.mjs';
import { readChat } from './lib/chat.mjs';

const help = `Usage: prefixcurve <trace.jsonl | -> [options]
  --block-size N       Tokens per block (default 16, use 512 for Mooncake FAST'25)
  --kv-layout LAYOUT   qwen2.5-7b, qwen3-8b or a local uniform-attention config.json
  --kv-gib GIB         Raw 16-bit KV GiB per replica. Requires --kv-layout, replaces --capacity
  --capacity A,B,C     Per-replica block counts (default 128,1024,8192)
  --check-pool         Replay serial prefill with --capacity N usable slots per replica
  --route MODE         recorded, pooled, or a round-robin replica count
  --explain            Per-request first stop at the first requested capacity
  --compare A,B        Compare two 1-based token requests, reference first (no raw IDs)
  --tokenizer DIR      Text chat or chat Batch JSONL, local tokenizer (optional Python)
  --json               Machine-readable report (omits all trace values and IDs)
  --csv                Every curve breakpoint plus the selected budgets (no --explain)
  --min-reuse PCT      Gate the first LRU budget, or the pool with --check-pool

Example: prefixcurve examples/small.jsonl --block-size 4 --capacity 2,3 --explain
Exit codes: 0 success, 1 budget missed, 2 invalid input. See README for the model.`;

function integer(s, label, min = 0) {
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(+s) || +s < min) throw new Error(`Invalid ${label}`);
  return +s;
}

async function run(args) {
  if (args.includes('--help') || args.includes('-h')) return console.log(help);
  const opts = { route: 'recorded', blockSize: 16 };
  let path, json, csv, min, capacities, layout, gib, kv, pair, tokenizer, checkPool;
  const rows = [];
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--json': json = true; break;
      case '--csv': csv = true; break;
      case '--check-pool': checkPool = true; break;
      case '--explain': opts.onRow = row => rows.push(row); break;
      case '--compare': {
        const values = (args[++i] ?? '').split(',').map(s => integer(s, 'request number', 1));
        if (pair || values.length !== 2 || values[0] === values[1]) {
          throw new Error('Use --compare once, with two distinct request numbers');
        }
        pair = values;
        break;
      }
      case '--tokenizer': {
        const dir = args[++i];
        if (tokenizer || !dir || dir.startsWith('-')) throw new Error('Use --tokenizer once with a local directory.');
        tokenizer = dir;
        break;
      }
      case '--block-size': opts.blockSize = integer(args[++i], 'block size', 1); break;
      case '--kv-layout': layout = args[++i] ?? ''; break;
      case '--kv-gib': gib = args[++i] ?? ''; break;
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
  if (checkPool) {
    if (capacities?.length !== 1 || !capacities[0] || csv) {
      throw new Error('Use --check-pool with a single positive --capacity N and without --csv.');
    }
    opts.poolCapacity = capacities[0];
  }
  if (csv && (json || opts.onRow || pair)) throw new Error('Use --csv without --json, --compare or --explain.');
  if (layout !== undefined || gib !== undefined) {
    if (!layout || !gib || capacities) throw new Error('Pair --kv-layout and --kv-gib without --capacity.');
    let shape;
    if (Object.hasOwn(presets, layout)) {
      shape = kvLayout(presets[layout]);
    } else {
      const file = await stat(layout);
      if (!file.isFile() || file.size > configLimit) throw new Error('Expected a local config.json up to 1 MiB.');
      shape = parseLayout(await readFile(layout, 'utf8'));
    }
    kv = fromGiB(shape, opts.blockSize, gib);
    capacities = [kv.capacity];
  }
  capacities ??= [128, 1024, 8192];
  const p = createProfiler({ ...opts, explainAt: capacities[0] });
  const inspector = pair && createComparison(pair, opts.blockSize);
  if (tokenizer) {
    if (!(await stat(tokenizer)).isDirectory()) throw new Error('Expected a local tokenizer directory.');
    await readChat(path, tokenizer, (row, line, request) => {
      p.push(row, line);
      inspector?.observe(request, row);
    });
  } else {
    const input = path === '-' ? process.stdin : createReadStream(path);
    let line = 0, request = 0;
    for await (const value of createInterface({ input, crlfDelay: Infinity })) {
      const row = p.pushLine(value, ++line);
      if (row) inspector?.observe(++request, row);
    }
  }
  const profile = p.finish();
  const comparison = inspector?.finish();
  const { curve, ...summary } = profile;
  const points = capacities.map(n => measure(profile, n));
  const at95 = minimumFor(profile, .95);
  const failed = min !== undefined && (profile.pool ?? points[0]).reusePercent < min;
  if (csv) {
    process.stdout.write(curveCsv(profile, capacities));
  } else if (json) {
    console.log(JSON.stringify({
      ...summary, blocksFor95PctOfReusable: at95, points, kv, comparison,
      inputFormat: tokenizer ? 'local_text_chat' : undefined,
      requestsAtFirstCapacity: opts.onRow ? rows : undefined,
      gate: min === undefined ? undefined : { minimumPercent: min, passed: !failed, ...(checkPool && { metric: 'pool' }) },
    }, null, 2));
  } else {
    if (tokenizer) console.log('Local text chat template · generation prompt enabled · verify against serving tokens');
    if (kv) console.log(`16-bit KV payload per replica · ${kv.bytesPerToken} B/token · ${kv.bytesPerBlock} B/block · ${kv.unusedBytes} B unallocated`);
    console.log(`${summary.requests} requests · ${summary.input} input tokens · ${summary.replicas} active replica(s) · ${summary.blockSize} tokens/block`);
    console.log(`Never seen: ${summary.cold}   Other replica only: ${summary.remote}   Lookup tail: ${summary.tail}`);
    console.log('Blocks/replica    Reused tokens    Capacity misses     Reuse %');
    for (const x of points) {
      console.log([x.capacity, x.reused, x.capacityMiss, x.reusePercent.toFixed(2) + '%']
        .map((v, i) => String(v).padStart([14, 17, 19, 12][i])).join(''));
    }
    console.log(`95% of locally reusable tokens: ${at95} blocks/replica (LRU model)`);
    if (checkPool) {
      const x = profile.pool;
      console.log(`Serial prefill · ${x.usableBlocksPerReplica} usable blocks/replica · ${x.reused} tokens reused (${x.reusePercent.toFixed(2)}%)`);
      const d = x.firstDifference;
      const first = d ? ` · first at #${d.request} (LRU ${d.lru} vs prefill ${d.prefill} tokens)` : '';
      console.log(`Requests that differ from the LRU curve: ${x.differingRequests}${first}`);
      console.log(`Largest prefill: ${x.maxBlocksNeeded} blocks · Partial tails: ${x.partialRequests} · Duplicate block writes: ${x.duplicateWrites}`);
    }
    if (comparison) {
      const c = comparison;
      const diff = c.firstDifferenceToken == null ? 'identical' : `${c.firstDifferenceToken} (${c.difference})`;
      console.log(`#${c.referenceRequest} → #${c.candidateRequest}: ${c.commonTokens} common tokens · first difference: ${diff}`);
      console.log(`Shared full blocks: ${c.sharedFullBlocks} · potential reuse before routing/capacity: ${c.potentialReuseBlocks} blocks`);
      console.log(`Changed isolation fields: ${c.changedIsolationFields.join(', ') || 'none'} · same recorded replica: ${c.sameRecordedReplica}`);
    }
    for (const r of rows) {
      const f = r.first;
      const detail = f.block == null ? '' : ` at block ${f.block}`;
      const needed = f.minimumBlocks == null ? '' : ` (needs ${f.minimumBlocks} blocks)`;
      const pool = r.pool ? `  | pool ${r.pool.reused}/${r.input} · ${r.pool.blocksNeeded} slots` : '';
      console.log(`#${r.request}  ${r.reused}/${r.input}  ${f.reason}${detail}${needed}${pool}`);
    }
    if (failed) console.error(`Below the ${min}% ${checkPool ? 'prefill pool ' : ''}reuse budget at ${capacities[0]} blocks/replica.`);
  }
  if (failed) process.exitCode = 1;
}

run(process.argv.slice(2)).catch(error => {
  console.error('prefixcurve:', error.code ? `Could not read input (${error.code})` : error.message);
  process.exitCode = 2;
});
