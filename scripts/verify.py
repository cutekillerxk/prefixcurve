"""Independent Python cross-check of the bundled Mooncake benchmark points."""
from collections import OrderedDict
from pathlib import Path
import json
import sys

def replay(trace, capacity, replicas):
    caches = [OrderedDict() for _ in range(replicas)]
    ever = [set() for _ in caches]
    seen = set()
    hits = space = cold = remote = tail = total = 0
    for i, (n, keys) in enumerate(trace):
        slot = i % replicas
        cache, here = caches[slot], ever[slot]
        total += n
        left = n
        for key in keys:
            if left <= 512:
                break
            if key in cache:
                hits += 512
            elif key in here:
                space += 512
            elif key in seen:
                remote += 512
            else:
                cold += 512
            left -= 512
        tail += left
        for key in reversed(keys):
            if key in cache:
                cache.move_to_end(key)
            else:
                cache[key] = None
                if len(cache) > capacity:
                    cache.popitem(last=False)
            here.add(key)
            seen.add(key)
    return dict(reused=hits, capacityMiss=space, cold=cold, remote=remote, tail=tail)

def read_trace(path):
    for line in path.open(encoding='utf-8'):
        row = json.loads(line)
        n, ids = row['input_length'], row['hash_ids']
        yield n, [tuple(ids[:depth]) for depth in range(1, n // 512 + 1)]

def main():
    directory = Path(sys.argv[1] if len(sys.argv) > 1 else '.cache')
    report = json.loads(Path('samples/benchmarks.json').read_text())
    count = 0
    for case in report['results']:
        trace = list(read_trace(directory / (case['dataset'] + '.jsonl')))
        for point in case['points']:
            actual = replay(trace, point['capacity'], case['replicas'])
            for field, value in actual.items():
                if value != point[field]:
                    raise ValueError((case['dataset'], case['replicas'], point, actual))
            count += 1
        print(case['dataset'], case['replicas'], 'OK', flush=True)
    print(f'Checked {count} configurations, {count * 5} token counts')

if __name__ == '__main__':
    main()
