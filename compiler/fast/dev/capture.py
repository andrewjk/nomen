#!/usr/bin/env python3
"""capture.py [name filter]: nomenf's verdict on every program in t/capture.jsonl (what the test files give the current
compiler's checker, with the errors it found). Prints where the two disagree: ACCEPTED here but wrong there, or REFUSED."""
import json, os, subprocess, sys, collections
from concurrent.futures import ThreadPoolExecutor
os.chdir(os.path.dirname(os.path.abspath(__file__)) + '/../build')
only = sys.argv[1] if len(sys.argv) > 1 else ''
seen, rows = set(), []
for line in open('t/capture.jsonl'):
    r = json.loads(line)
    o = r['options'] or {}
    if o.get('arch') not in (None, 'c', 'aarch64') or o.get('platform') not in (None, 'macos') or o.get('allow_user_raw') or r['source'] in seen: continue
    if '#raw' in r['source'] or 'System::Controls' in r['source'] or 'func main' not in r['source']: continue
    seen.add(r['source'])
    r['k'] = len(rows); rows.append(r)
def run(r):
    d = 't/cap/%d' % r['k']; os.makedirs(d, exist_ok=True)
    open(d + '/x.nm', 'w').write(r['source'])
    p = subprocess.run(['./nomenf', 'target', d + '/x.nm', '-o', d + '/o'], capture_output=True, text=True, errors='replace')
    if os.path.exists(d + '/o'): os.remove(d + '/o')
    return p.returncode, (p.stdout + p.stderr).strip()
rows = [r for r in rows if only in (r.get('test') or '') + ' ' + (r.get('name') or '')]
with ThreadPoolExecutor(6) as pool: got = list(pool.map(run, rows))
count = collections.Counter()
for r, (code, text) in zip(rows, got):
    wrong = bool(r['errors'])
    kind = 'CRASH' if code not in (0, 1) or (code == 1 and not text.startswith('Error')) else 'ACCEPTED' if wrong and code == 0 else 'REFUSED' if not wrong and code else ''
    count[kind or 'same'] += 1
    if kind: print(kind, r['k'], os.path.basename(r.get('test') or '').replace('.test.ts', ''), '|', (r.get('name') or '')[:90], '|', (r['errors'][0][1] if kind == 'ACCEPTED' else text.split('\n')[0])[:150])
print(dict(count))
