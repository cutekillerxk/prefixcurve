// Deliberately slow oracle: no trie, ranks, histogram or Fenwick tree.
// Build exact prefix keys and replay one fixed-size cache per replica.
export function replay(rows, blockSize, capacity, route = 'recorded') {
  const caches = new Map(), globalSeen = new Set(), localSeen = new Map();
  const result = { reused: 0, capacityMiss: 0, remote: 0, cold: 0, tail: 0 };
  for (const [index, row] of rows.entries()) {
    const tokens = row.input_ids ?? row.prompt_token_ids;
    const n = row.input_length ?? tokens.length;
    const id = route === 'recorded' ? row.replica ?? 0 : route === 'pooled' ? 0 : index % route;
    if (!caches.has(id)) {
      caches.set(id, new Set());
      localSeen.set(id, new Set());
    }
    const cache = caches.get(id), local = localSeen.get(id);
    let remaining = n, matching = true;
    const keys = [];
    for (let end = blockSize; end <= n; end += blockSize) {
      const prefix = tokens ? tokens.slice(0, end) : row.hash_ids.slice(0, end / blockSize);
      const key = JSON.stringify([row.model, row.namespace, row.cache_salt, row.lora_id, prefix]);
      keys.push(key);
      if (end === n) break;
      matching &&= cache.has(key);
      if (matching) result.reused += blockSize;
      else if (local.has(key)) result.capacityMiss += blockSize;
      else if (globalSeen.has(key)) result.remote += blockSize;
      else result.cold += blockSize;
      remaining -= blockSize;
    }
    result.tail += remaining;
    for (const k of keys.reverse()) {
      local.add(k);
      globalSeen.add(k);
      cache.delete(k);
      cache.add(k);
      if (cache.size > capacity) cache.delete(cache.values().next().value);
    }
  }
  return result;
}
