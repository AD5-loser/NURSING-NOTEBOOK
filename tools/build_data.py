#!/usr/bin/env python3
"""Rebuild the `papers` part of data.js from the master CSV.
Usage: python3 tools/build_data.py path/to/Master_Database.csv
Subject names/codes/years in data.js are kept; only paper links are regenerated.
Rows with an empty Drive Link are skipped.
The CSV is validated first; nothing is written if any row is invalid."""
import csv, json, re, sys
from collections import defaultdict
force = '--force' in sys.argv
if force:
    sys.argv.remove('--force')
if len(sys.argv) < 2:
    sys.exit('Usage: python3 tools/build_data.py path/to/Master_Database.csv')
csv_path = sys.argv[1]
src = open('data.js', encoding='utf-8').read()
m = re.search(r'const PROGRAM=(\[.*?\n\]);\n', src, re.S)
program = json.loads(m.group(1))
years = {y.strip() for y in re.search(r'const EXAM_YEARS=\[(.*?)\];', src).group(1).split(',')}
TYPES = {'Written', 'MCQ'}
REQUIRED = ['Subject Code', 'Exam Year', 'Type', 'Set', 'Drive Link']
known = {s['code'] for y in program for s in y['subjects']}

reader = csv.DictReader(open(csv_path, encoding='utf-8-sig'))
missing = [c for c in REQUIRED if c not in (reader.fieldnames or [])]
if missing:
    sys.exit('CSV is missing columns: %s' % missing)

errors, seen = [], set()
papers = defaultdict(lambda: defaultdict(list))
for i, r in enumerate(reader, start=2):  # row 1 is the header
    link = (r['Drive Link'] or '').strip()
    if not link:
        continue
    code, yr, typ, st = (r['Subject Code'] or '').strip(), (r['Exam Year'] or '').strip(), (r['Type'] or '').strip(), (r['Set'] or '').strip()
    if code not in known:
        errors.append('row %d: unknown subject code %r' % (i, code))
    if yr not in years:
        errors.append('row %d: exam year %r is not in EXAM_YEARS %s' % (i, yr, sorted(years)))
    if typ not in TYPES:
        errors.append('row %d: Type %r must be Written or MCQ' % (i, typ))
    if not link.startswith('https://drive.google.com/'):
        errors.append('row %d: Drive Link is not a drive.google.com URL' % i)
    key = (code, yr, typ, st)
    if key in seen:
        errors.append('row %d: duplicate paper %s' % (i, key))
    seen.add(key)
    papers[code][yr].append({'t': typ, 's': st, 'l': link})
if errors:
    sys.exit('CSV not applied, fix these first:\n  ' + '\n  '.join(errors))

old = sum(len(v) for y in program for s in y['subjects'] for v in s['papers'].values())
new = sum(len(v) for s in papers.values() for v in s.values())
if not new or (new < old and not force):
    sys.exit('CSV not applied: it has %d papers, data.js has %d. Use --force if the removal is intended.' % (new, old))
for y in program:
    for s in y['subjects']:
        by = papers.get(s['code'], {})
        s['papers'] = {yr: sorted(by[yr], key=lambda p: (p['t'] != 'Written', p['s']))
                       for yr in sorted(by, reverse=True)}
out = src[:m.start()] + 'const PROGRAM=' + json.dumps(program, indent=1, ensure_ascii=False) + ';\n' + src[m.end():]
open('data.js', 'w', encoding='utf-8').write(out)
print('papers written:', sum(len(v) for s in papers.values() for v in s.values()))
