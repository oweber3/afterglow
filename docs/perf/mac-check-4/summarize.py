"""Summarize audit data; do not read or emit song metadata or cached lyrics."""
import datetime as dt
import glob
import json
import re
import statistics as stats
from collections import defaultdict
from pathlib import Path

root = Path(__file__).parent
power = []
for block in re.split(r'\*\*\* Sampled system activity \(', (root / 'power-raw.txt').read_text())[1:]:
    stamp = re.match(r'(.+?)\) \(', block)
    cpu = re.search(r'^CPU Power: (\d+) mW', block, re.M)
    gpu = re.search(r'^GPU Power: (\d+) mW', block, re.M)
    if stamp and cpu and gpu:
        try:
            when = dt.datetime.strptime(stamp.group(1), '%a %b %d %H:%M:%S %Y %z')
            power.append((when, int(cpu.group(1)), int(gpu.group(1))))
        except ValueError:
            pass
for filename in sorted(glob.glob(str(root / '*-glow-[12].json'))):
    d = json.loads(Path(filename).read_text())
    values = sorted(d['frames']['times'])
    if not values:
        print(d['name'], 'NO FRAMES')
        continue
    proc = defaultdict(float)
    for s in d['samples']:
        for p in s['processes']:
            proc[p['type']] += p['cpu'] / len(d['samples'])
    m = d.get('metrics')
    busy = 100 * (m['after']['TaskDuration'] - m['before']['TaskDuration']) / (m['after']['Timestamp'] - m['before']['Timestamp']) if m else float('nan')
    start = dt.datetime.fromisoformat(d['t0'].replace('Z', '+00:00'))
    pw = [(c, g) for t, c, g in power if t >= start][:30]
    print(d['name'], 'cpu_main/gpu/render', *(round(proc[k], 1) for k in ('main', 'gpu', 'renderer')),
          'busy%', round(busy, 1), 'power_mW/count', *(round(stats.mean(x[i] for x in pw), 1) if pw else None for i in (0, 1)), len(pw),
          'raf/low/drop%/max/tasks', round(1000/stats.mean(values), 1), round(1000/values[int(.99*(len(values)-1))], 1),
          round(100*sum(t > 25 for t in values)/len(values), 2), round(max(values), 1), len(d['frames']['tasks']))
