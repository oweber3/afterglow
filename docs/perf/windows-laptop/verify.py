"""Check the numbers in windows-laptop.md against the raw JSON of the runs.

    py -3.12 docs/perf/windows-laptop/verify.py

The JSON is not in the repo (it is on the laptop, in %TEMP%\\afterglow-perf\\): copy that folder
next to this checkout, or set AFTERGLOW_PERF_JSON to point at it. Every table in the report whose
rows can be matched to a `rows` entry of a JSON file is checked: the ranked table, the per-look
split, the glow comparison, the backend states, the soak slopes, start-up timings and memory, the
app's process table and the Aura paused experiment. Exit code 1 and a list of mismatches otherwise,
so a number typed wrong is caught rather than trusted.

This is a reader for the report, not a measurement tool: it changes nothing and starts nothing.
"""
import json, os, re, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPORT = HERE.parent.parent.parent / 'docs' / 'perf' / 'windows-laptop.md'
D = Path(os.environ.get('AFTERGLOW_PERF_JSON') or (Path(os.environ.get('TEMP', '/tmp')) / 'afterglow-perf'))


def load(name):
    p = D / name
    return json.load(open(p, encoding='utf-8')) if p.exists() else None


def total(row):
    return row['rendererCpuPct'] + row['gpuCpuPct'] + row['browserCpuPct']


text = open(REPORT, encoding='utf-8').read()
errors = []
checks = 0


def expect(label, got, want, tol=0.06):
    global checks
    checks += 1
    if abs(float(got) - float(want)) > tol:
        errors.append('%s: report %s, json %s' % (label, want, got))


def need(name):
    d = load(name)
    if d is None:
        errors.append('missing %s in %s' % (name, D))
    return d


# ---- every look, ranked ----
views = {}
for key, f in (('F1', 'views-full-1.json'), ('F2', 'views-full-2.json'),
               ('B1', 'views-balanced-1.json'), ('B2', 'views-balanced-2.json')):
    d = need(f)
    if not d:
        continue
    for r in d['rows']:
        views.setdefault(r['name'], {})[key] = r

rank = re.search(r'\| Look \| Total CPU %, Full.*?\n\n', text, re.S)
if rank:
    for line in rank.group(0).strip().splitlines():
        if not line.startswith('| ') or line.startswith('| Look') or line.startswith('|---'):
            continue
        cells = [c.strip() for c in line.strip('|').split('|')]
        name = cells[0].replace('minimised', 'minimized')
        row = views.get(name)
        if not row:
            errors.append('ranked row %r has no JSON row' % cells[0])
            continue
        for idx, run in ((1, 'F'), (2, 'B')):
            parts = [float(x) for x in cells[idx].split('/')]
            for j, n in enumerate(('1', '2')):
                if row.get(run + n):
                    expect('%s %s%s total' % (name, run, n), total(row[run + n]), parts[j])
        f, b = row['F1'], row['B1']
        g3 = [float(x) for x in cells[3].split('/')]
        expect('%s gpu3d F' % name, f['gpu3dPct'], g3[0])
        expect('%s gpu3d B' % name, b['gpu3dPct'], g3[1])
        mem = [int(x) for x in cells[4].split('/')]
        expect('%s mem F' % name, round(f['rendererPrivateMB']), mem[0], 0.6)
        expect('%s mem B' % name, round(b['rendererPrivateMB']), mem[1], 0.6)
        busy = [float(x) for x in cells[5].split('/')]
        expect('%s busy F' % name, f['mainBusyPct'], busy[0])
        expect('%s busy B' % name, b['mainBusyPct'], busy[1])
        o20 = [float(x) for x in cells[6].split('/')]
        expect('%s over20 F' % name, f['shareOver20msPct'], o20[0], 0.011)
        expect('%s over20 B' % name, b['shareOver20msPct'], o20[1], 0.011)

# ---- where each expensive look spends it ----
split = re.search(r'\| Look \| Renderer CPU %[^\n]*\n(.*?)\n\n', text, re.S)
if split:
    for line in split.group(1).strip().splitlines():
        if not line.startswith('| ') or line.startswith('|---'):
            continue
        cells = [c.strip() for c in line.strip('|').split('|')]
        if cells[0] not in views or 'F1' not in views[cells[0]]:
            continue
        r = views[cells[0]]['F1']
        expect('%s split renderer' % cells[0], r['rendererCpuPct'], cells[1])
        expect('%s split gpu' % cells[0], r['gpuCpuPct'], cells[2])
        expect('%s split browser' % cells[0], r['browserCpuPct'], cells[3])
        expect('%s split script' % cells[0], r['scriptPct'], cells[4])
        expect('%s split painted' % cells[0], r['paintedPerSec'], cells[5], 0.06)
        expect('%s split gpu3d' % cells[0], r['gpu3dPct'], cells[6])

# ---- glow on and off ----
glow = {}
for key, f in (('g1', 'multi-glow-1.json'), ('g2', 'multi-glow-2.json'),
               ('n1', 'multi-noglow-1.json'), ('n2', 'multi-noglow-2.json')):
    d = need(f)
    if d:
        glow[key] = d['total']
if len(glow) == 4:
    for label, k in (('Renderers %', 'rendererCpuPct'), ('GPU process %', 'gpuCpuPct'),
                     ('Browser %', 'browserCpuPct'), ('Renderer private memory MB', 'rendererPrivateMB')):
        m = re.search(r'\| %s \| ([0-9./ ]+) \| ([0-9./ ]+) \|' % re.escape(label), text)
        if not m:
            errors.append('glow row %r not found' % label)
            continue
        on = [float(x) for x in m.group(1).split('/')]
        off = [float(x) for x in m.group(2).split('/')]
        expect('%s glow1' % label, glow['g1'][k], on[0], 0.6)
        expect('%s glow2' % label, glow['g2'][k], on[1], 0.6)
        expect('%s noglow1' % label, glow['n1'][k], off[0], 0.6)
        expect('%s noglow2' % label, glow['n2'][k], off[1], 0.6)

# ---- real app ----
apps = [need('app-1.json'), need('app-2.json')]
if all(apps):
    runs = [a['runs'][0] for a in apps]
    for label, ptype in (('Browser (main)', 'Browser'), ('GPU', 'GPU'),
                         ('Network Service (utility)', 'Utility'),
                         ("Tab (the home window's renderer)", 'Tab')):
        m = re.search(r'\| %s \| ([0-9.]+) \| ([0-9.]+) \| ([0-9]+) / ([0-9]+) \|' % re.escape(label), text)
        if not m:
            errors.append('app row %r not found' % label)
            continue
        p1 = next(p for p in runs[0]['procs'] if p['type'] == ptype)
        p2 = next(p for p in runs[1]['procs'] if p['type'] == ptype)
        expect('app %s cpu r1' % ptype, p1['cpuPct'], m.group(1))
        expect('app %s cpu r2' % ptype, p2['cpuPct'], m.group(2))
        expect('app %s priv r1' % ptype, p1['privateMB'], m.group(3), 0.6)
        expect('app %s priv r2' % ptype, p2['privateMB'], m.group(4), 0.6)

# ---- start-up ----
starts = [need('startup-1.json'), need('startup-2.json')]
if all(starts):
    for line in re.findall(r'\| Session (\d) run (\d)(?: \(cold\))? \| ([0-9]+) \| ([0-9]+) \| ([0-9]+) \| ([0-9]+) \| ([0-9]+) \| ([0-9]+) \| ([0-9]+) \| ([0-9]+) \| ([0-9]+) \|', text):
        sess, run = int(line[0]), int(line[1])
        r = starts[sess - 1]['rows'][run - 1]
        for got, want, label in ((r['feedMs'], line[2], 'feed'), (r['viewNavStartMs'], line[3], 'nav'),
                                 (r['viewPaintMs'], line[4], 'paint'),
                                 (r['settingsPaintMs'], line[5], 'settingsPaint'),
                                 (r['settingsFilledMs'], line[6], 'settingsFilled'),
                                 (r['settingsPreviewMs'], line[7], 'settingsPreview'),
                                 (r['electronMB'], line[8], 'electronMB'),
                                 (r['backendMB'], line[9], 'backendMB'),
                                 (r['electronSettingsMB'], line[10], 'settingsMB')):
            expect('session %d run %d %s' % (sess, run, label), got, want, 0.6)

# ---- backend ----
back = [need('backend-1.json'), need('backend-2.json')]
if all(back):
    rows = re.findall(r'\| (mock feed \(reference, no client\)|real backend, no client|real backend, one client[^|]*) \| ([0-9.]+) / ([0-9.]+) \| ([0-9.]+) / ([0-9.]+) \| ([0-9.]+) / ([0-9.]+) \| ([0-9.]+) / ([0-9.]+) \|', text)
    for name, c1, c2, x1, x2, p1, p2, w1, w2 in rows:
        key = name.split(' (')[0]
        b1 = next(r for r in back[0]['rows'] if r['name'].startswith(key))
        b2 = next(r for r in back[1]['rows'] if r['name'].startswith(key))
        expect('%s cpu r1' % key, b1['cpuMeanPct'], c1, 0.011)
        expect('%s cpu r2' % key, b2['cpuMeanPct'], c2, 0.011)
        expect('%s max r1' % key, b1['cpuMaxPct'], x1)
        expect('%s max r2' % key, b2['cpuMaxPct'], x2)
        expect('%s priv r1' % key, b1['privateMeanMB'], p1)
        expect('%s priv r2' % key, b2['privateMeanMB'], p2)
        expect('%s ws r1' % key, b1['workingSetMeanMB'], w1)
        expect('%s ws r2' % key, b2['workingSetMeanMB'], w2)

# ---- soak ----
soaks = [need('soak-1.json'), need('soak-2.json')]
if all(soaks):
    for line in re.findall(r'\| (map|notifications|bubbles|cascade|ribbon) \| ([0-9. ]+→[0-9. ]+) \(\+[0-9.]+\) / ([0-9. ]+→[0-9. ]+) \(\+[0-9.]+\) \| ([0-9]+ → [0-9]+) \([-+0-9.]+\) / ([0-9]+ → [0-9]+) \([-+0-9.]+\) \| ([0-9. ]+→[0-9. ]+) \([-+][0-9.]+\) / ([0-9. ]+→[0-9. ]+) \([-+][0-9.]+\) \|', text):
        name = line[0]
        r1 = next(r for r in soaks[0]['rows'] if r['name'] == name)
        r2 = next(r for r in soaks[1]['rows'] if r['name'] == name)
        for got, want, label in (
                (r1['heapStart'], line[1].split('→')[0], 'heapStart'),
                (r1['heapEnd'], line[1].split('→')[1], 'heapEnd'),
                (r2['heapStart'], line[2].split('→')[0], 'heapStart2'),
                (r2['heapEnd'], line[2].split('→')[1], 'heapEnd2'),
                (r1['nodesStart'], line[3].split(' → ')[0], 'nodesStart'),
                (r1['nodesEnd'], line[3].split(' → ')[1], 'nodesEnd'),
                (r2['nodesStart'], line[4].split(' → ')[0], 'nodesStart2'),
                (r2['nodesEnd'], line[4].split(' → ')[1], 'nodesEnd2'),
                (r1['memStart'], line[5].split('→')[0], 'memStart'),
                (r1['memEnd'], line[5].split('→')[1], 'memEnd'),
                (r2['memStart'], line[6].split('→')[0], 'memStart2'),
                (r2['memEnd'], line[6].split('→')[1], 'memEnd2')):
            expect('%s soak %s' % (name, label), got, want)

# ---- Aura, paused, at each level ----
for level, f in (('Full', 'aura-paused-full.json'), ('Balanced', 'aura-paused-balanced.json')):
    d = need(f)
    if not d:
        continue
    r = d['rows'][0]
    m = re.search(r'\| %s \| ([0-9.]+) \| ([0-9.]+) \| ([0-9.]+) \| ([0-9.]+) \| ([0-9.]+) \|' % level, text)
    if not m:
        errors.append('aura paused row %s not found' % level)
        continue
    expect('aura paused %s total' % level, total(r), m.group(1))
    expect('aura paused %s gpu' % level, r['gpuCpuPct'], m.group(2))
    expect('aura paused %s renderer' % level, r['rendererCpuPct'], m.group(3))
    expect('aura paused %s busy' % level, r['mainBusyPct'], m.group(4))
    expect('aura paused %s gpu3d' % level, r['gpu3dPct'], m.group(5))

print('%d numbers checked against %s, %d mismatches' % (checks, D, len(errors)))
for e in errors:
    print('  MISMATCH', e)
sys.exit(1 if errors else 0)
