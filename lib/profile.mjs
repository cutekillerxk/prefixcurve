// A stack entry is a *full prefix*, not just the tokens in its last block.
// Lookup sees a frozen cache. Only afterwards do we promote the whole prompt,
// deepest block first. This makes every resident set prefix-closed at every size.
import { createPool } from './pool.mjs';

function natural(x, label, min = 0) {
  if (!Number.isSafeInteger(x) || x < min) throw new Error(`${label} must be an integer >= ${min}`);
  return x;
}

function key(x, label) {
  if (typeof x === 'string' || Number.isSafeInteger(x)) return x;
  throw new Error(`${label} must be a string or safe integer`);
}

// Fenwick tree over *requests*, one tree per replica. A cell at time t
// counts blocks whose last touch was request t, regardless of their depth.
class Recency {
  tree = [0];
  size = 0;

  prefix(t) {
    let n = 0;
    for (; t > 0; t -= t & -t) n += this.tree[t];
    return n;
  }

  after(t) {
    return this.size - this.prefix(t);
  }

  move(t, n) {
    this.size -= n;
    for (; t < this.tree.length; t += t & -t) this.tree[t] -= n;
  }

  append(n) {
    const t = this.tree.length;
    if (t >= 2 ** 30) throw new Error('Trace too long for this index');
    this.size += n;
    this.tree.push(this.size - this.prefix(t - (t & -t)));
    return t;
  }
}

function readRequest(row, size) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Expected an object');
  const fields = ['hash_ids', 'input_ids', 'prompt_token_ids'].filter(k => k in row);
  if (fields.length !== 1) {
    const hint = fields.length === 0 && (row.messages || row.body?.messages)
      ? '. For text chats, try the CLI with --tokenizer DIR' : '';
    throw new Error('Use one of hash_ids, input_ids or prompt_token_ids' + hint);
  }
  const ids = row[fields[0]];
  if (!Array.isArray(ids)) throw new Error(`${fields[0]} must be an array`);
  if (row.block_size !== undefined && row.block_size !== size) throw new Error('Inconsistent block_size');
  if (fields[0] === 'hash_ids') {
    const length = natural(row.input_length, 'input_length', 1);
    if (ids.length < Math.floor(length / size) || ids.length > Math.ceil(length / size)) {
      throw new Error('hash_ids count disagrees with input_length and block size');
    }
    for (const v of ids) key(v, 'hash_ids entry');
    return { length, mode: 'blocks', block: i => ids[i] };
  }
  const length = natural(ids.length, 'Token count', 1);
  if ('input_length' in row && row.input_length !== length) throw new Error('Inconsistent input_length');
  for (const v of ids) natural(v, 'Token ID');
  return { length, mode: 'tokens', block: i => ids.slice(i * size, (i + 1) * size).join(',') };
}

export function createProfiler({
  blockSize = 16, route = 'recorded', explainAt = 0, onRow, maxBlocks = Infinity,
  maxRequests = Infinity, poolCapacity,
} = {}) {
  natural(blockSize, 'Block size', 1);
  if (!['recorded', 'pooled'].includes(route)) natural(route, 'Round-robin replicas', 1);
  natural(explainAt, 'Capacity');
  if (poolCapacity !== undefined) natural(poolCapacity, 'Usable pool capacity', 1);
  const pools = poolCapacity && new Map();
  let poolReused = 0, differingRequests = 0, duplicateWrites = 0, maxBlocksNeeded = 0, partialRequests = 0;
  let firstDifference = null;
  const replicas = new Map(), trie = new Map(), ranks = new Map();
  let requests = 0, input = 0, tail = 0, cold = 0, remote = 0, touched = 0, mode;

  function add(row) {
    if (requests >= maxRequests) throw new Error('Request limit exceeded. Use a shorter trace or the CLI.');
    const request = readRequest(row, blockSize);
    if (mode && request.mode !== mode) throw new Error('Cannot mix token IDs and block IDs');
    const full = Math.floor(request.length / blockSize);
    const eligible = Math.floor((request.length - 1) / blockSize);
    const needed = eligible + 1;
    if (pools && needed > poolCapacity) {
      throw new Error(`Prefill needs ${needed} usable blocks but the pool has ${poolCapacity}.`);
    }
    if (touched + full > maxBlocks) throw new Error('Block limit exceeded. Use a shorter trace or the CLI.');
    const nextInput = natural(input + request.length, 'Total input tokens');
    const scope = JSON.stringify(['model', 'namespace', 'cache_salt', 'lora_id']
      .map(k => row[k] == null ? null : key(row[k], k)));
    const replica = route === 'pooled' ? 0 : route === 'recorded'
      ? key(row.replica ?? 0, 'replica') : requests % route;
    // Commit only after the complete row passes validation. Library consumers
    // may catch a validation error, skip the row and continue the same stream.
    mode = request.mode;
    touched += full;
    input = nextInput;
    tail += request.length - eligible * blockSize;
    if (!replicas.has(replica)) replicas.set(replica, new Recency());
    const history = replicas.get(replica);
    if (!trie.has(scope)) trie.set(scope, new Map());
    let children = trie.get(scope);
    const path = [];
    // Ancestors have been used at least as recently as their descendants.
    // Consecutive blocks last touched together share one Fenwick query.
    const runs = [];
    let run;
    let reused = 0, first, idealAtPool = 0;
    for (let index = 0; index < full; index++) {
      const id = request.block(index);
      if (!children.has(id)) children.set(id, { last: new Map(), children: new Map() });
      const node = children.get(id);
      path.push(node);
      children = node.children;
      const t = node.last.get(replica);
      if (t !== undefined) {
        if (run?.time !== t) {
          run = { time: t, newer: history.after(t), count: 0 };
          runs.push(run);
        }
        run.count++;
      }
      if (index >= eligible) continue;
      let reason, rank;
      if (t === undefined) {
        if (node.last.size) {
          remote += blockSize;
          reason = 'other_replica_only';
        } else {
          cold += blockSize;
          reason = 'unseen_prefix';
        }
      } else {
        rank = run.newer + run.count;
        ranks.set(rank, (ranks.get(rank) ?? 0) + 1);
        if (pools && rank <= poolCapacity) idealAtPool += blockSize;
        if (rank <= explainAt) reused += blockSize;
        else reason = 'capacity';
      }
      if (onRow && !first && reason) {
        first = { reason, block: index + 1, minimumBlocks: rank ?? null };
      }
    }
    for (const { time, count } of runs) history.move(time, count);
    const now = history.append(full);
    for (const node of path) node.last.set(replica, now);
    let pool;
    if (pools) {
      if (!pools.has(replica)) pools.set(replica, createPool(poolCapacity));
      const partial = needed > full;
      const { matched, duplicates } = pools.get(replica).prefill(path, partial);
      const hits = matched * blockSize;
      poolReused += hits;
      maxBlocksNeeded = Math.max(maxBlocksNeeded, needed);
      if (partial) partialRequests++;
      if (hits !== idealAtPool) {
        differingRequests++;
        firstDifference ??= { request: requests + 1, lru: idealAtPool, prefill: hits };
      }
      duplicateWrites += duplicates;
      if (onRow) pool = { reused: hits, blocksNeeded: needed, partial, duplicateWrites: duplicates };
    }
    requests++;
    onRow?.({
      request: requests, input: request.length, reused,
      ...(pool && { pool }),
      first: first ?? { reason: 'lookup_limit', block: null, minimumBlocks: null },
    });
  }

  function push(row, line = requests + 1) {
    try { add(row); } catch (error) {
      throw new Error(`Line ${line}: ${error.message}`);
    }
  }

  function pushLine(text, line = requests + 1) {
    if (!text.trim()) return;
    let row;
    try { row = JSON.parse(text); } catch { throw new Error(`Line ${line}: Invalid JSON`); }
    push(row, line);
    return row;
  }

  function finish() {
    if (!requests) throw new Error('No requests in trace');
    let reusable = 0;
    const curve = [...ranks.keys()].sort((a, b) => a - b)
      .map(capacity => [capacity, reusable += ranks.get(capacity) * blockSize]);
    return {
      schema: 1, route, blockSize, mode, requests, replicas: replicas.size,
      input, tail, cold, remote, reusable, curve,
      ...(pools && { pool: {
        usableBlocksPerReplica: poolCapacity, reused: poolReused, reusePercent: 100 * poolReused / input,
        maxBlocksNeeded, partialRequests, duplicateWrites, differingRequests,
        firstDifference: firstDifference && { ...firstDifference },
      } }),
    };
  }
  return { push, pushLine, finish };
}

export function profile(text, options) {
  const p = createProfiler(options);
  let line = 0;
  for (const match of text.matchAll(/[^\r\n]+|\r\n?|\n/g)) {
    if (match[0][0] === '\r' || match[0][0] === '\n') line++;
    else p.pushLine(match[0], line + 1);
  }
  return p.finish();
}

// Token counts are additive: input = reused + capacityMiss + remote + cold + tail.
export function measure(p, capacity) {
  natural(capacity, 'Capacity');
  let lo = 0, hi = p.curve.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (p.curve[mid][0] <= capacity) lo = mid + 1;
    else hi = mid;
  }
  const reused = p.curve[lo - 1]?.[1] ?? 0;
  return {
    capacity, reused, capacityMiss: p.reusable - reused, remote: p.remote,
    cold: p.cold, tail: p.tail, reusePercent: 100 * reused / p.input,
  };
}

export function minimumFor(p, fraction) {
  if (!(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1)) {
    throw new Error('Fraction must be between zero and one');
  }
  if (fraction === 0 || p.reusable === 0) return 0;
  return p.curve.find(([, n]) => n / p.reusable >= fraction)[0];
}

/** Only numeric, aggregate fields. Include explicit budgets even on a plateau. */
export function curveCsv(p, budgets = []) {
  const rows = ['blocks_per_replica,active_replicas,tokens_per_block,input,reused,capacity_miss,other_replica_only,new_prefix,tail,reuse_percent'];
  const points = new Set([0, ...budgets, ...p.curve.map(([n]) => n)]);
  for (const n of [...points].sort((a,b) => a-b)) {
    const m = measure(p, n);
    rows.push([n,p.replicas,p.blockSize,p.input,m.reused,m.capacityMiss,p.remote,p.cold,p.tail,m.reusePercent].join(','));
  }
  return rows.join('\r\n') + '\r\n';
}
