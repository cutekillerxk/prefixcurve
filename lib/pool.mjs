// One serial full-attention prefill at a time. Keys are stable trie nodes from
// the caller. Each slot belongs to the LRU list and to a ring of copies of its
// key. A lookup selects the first inserted copy still resident. Touching that
// slot updates recency but does not change which copy the next lookup selects.
export function createPool(capacity) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Expected a positive pool size');
  const first = new Map();
  const root = {};
  root.next = root.prev = root;
  let size = 0;

  function take(slot) {
    slot.prev.next = slot.next;
    slot.next.prev = slot.prev;
    size--;
  }

  function evict() {
    const slot = root.next;
    take(slot);
    if (slot.older === slot) {
      first.delete(slot.key);
    } else {
      slot.older.newer = slot.newer;
      slot.newer.older = slot.older;
      if (first.get(slot.key) === slot) first.set(slot.key, slot.newer);
    }
  }

  // A final, exactly-aligned block has to be computed even if a copy exists.
  // A fresh slot is retained until it is independently evicted.
  function add(key) {
    const slot = { key };
    const head = first.get(key);
    if (head) {
      slot.older = head.older;
      slot.newer = head;
      head.older.newer = slot;
      head.older = slot;
    } else {
      slot.older = slot.newer = slot;
      first.set(key, slot);
    }
    return slot;
  }

  // Validation (including ceil(length / blockSize) <= capacity) happens
  // before mutating either the profiler or this fixed-size pool.
  function prefill(path, partial) {
    const needed = path.length + Number(partial);
    if (typeof partial !== 'boolean' || !needed || needed > capacity) throw new RangeError('Prefill does not fit');
    const eligible = needed - 1;
    let matched = 0;
    while (matched < eligible && first.has(path[matched])) {
      take(first.get(path[matched++]));
    }
    // Non-cacheable slots go to the front of the free queue. Counting only
    // resident full blocks is enough to model use of a temporary tail slot.
    while (size + needed > capacity) evict();
    let duplicates = 0;
    for (let i = path.length - 1; i >= 0; i--) {
      const key = path[i], previous = first.get(key);
      if (i >= matched && previous) duplicates++;
      const slot = i < matched ? previous : add(key);
      slot.prev = root.prev;
      slot.next = root;
      root.prev.next = slot;
      root.prev = slot;
      size++;
    }
    return { matched, duplicates };
  }

  // The interactive walkthrough supplies synthetic labels and displays them
  // in eviction order. The profiler never serializes cache keys.
  function order() {
    const result = [];
    for (let slot = root.next; slot !== root; slot = slot.next) result.push(slot.key);
    return result;
  }

  return { prefill, order };
}
