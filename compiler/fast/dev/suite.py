#!/usr/bin/env python3
# suite.py [filter]: the test programs with nomenf, against truth/. Results in suite.txt: ok, output, crash, refused (it should run), accepted (it shouldn't)
# J=6 is how many at once; MODE=--release how to compile. MODE=--c compiles through C, into c.txt, and MODE=--js to JavaScript, into js.txt. PART=0/8 is only every eighth program, from the first. MODE=--audit also finds the programs that leak, or free twice: in audit.txt
import os, re, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '../build'))
here = os.getcwd()
mode = os.environ.get('MODE', '').split()
audits = '--audit' in mode
through_c = '--c' in mode
as_js = '--js' in mode
made = 'mjs' if as_js else 'bin'
folder = 'sx-audit' if audits else 'sx-c' if through_c else 'sx-js' if as_js else 'sx'
os.makedirs(folder, exist_ok=True)

def run(command, limit, **more):
    try:
        return subprocess.run(command, timeout=limit, **more).returncode
    except subprocess.TimeoutExpired:
        return 124

def one(path):
    n = path.split('/')[-3]
    truth = f'truth/{n}.txt'
    if not os.path.exists(truth) or os.path.getsize(truth) == 0:
        return None
    want = open(truth, 'rb').read()
    x = f'{here}/{folder}/{n}'
    for end in (made, 'out', 'err', 'log'):
        if os.path.exists(f'{x}.{end}'):
            os.remove(f'{x}.{end}')
    with open(x + '.log', 'wb') as log:
        c = run(['./nomenf', 'target', f'tests/{n}/src/main.nm', *mode, '-o', f'{x}.{made}', '--names'], 20, stdout=log, stderr=log)
    if os.path.exists(x + '.bin.c'):
        os.remove(x + '.bin.c')
    if want.split(b'\n')[0] == b'ERRORS':
        if os.path.exists(f'{x}.{made}'):
            os.remove(f'{x}.{made}')
        if c == 0:
            rules = sorted(set(re.findall(r'#[a-z_0-9]*$', want.decode('utf8', 'replace'), re.M)))[:3]
            return f'accepted {n} {" ".join(rules)}'
        return f'rejected {n}' if c == 1 else f'compiler-crash {n}'
    if c == 1:
        said = [l for l in open(x + '.log', errors='replace') if l.startswith('Error')]
        if not said:
            return f'compiler-crash {n} {c}'
        return f'refused {n} {said[0].strip() if said else ""}'
    if c != 0:
        return f'compiler-crash {n} {c}'
    os.makedirs(x + '.d', exist_ok=True)
    with open(x + '.out', 'wb') as out, open(x + '.err', 'wb') as err:
        out.write(b'RUN\n')
        out.flush()
        c = run(['node', x + '.mjs'] if as_js else [x + '.bin'], 10, cwd=x + '.d', stdin=subprocess.DEVNULL, stdout=out, stderr=err)
        out.seek(0, 2)
        c = 128 - c if c < 0 else c
        out.write(f'exit {c}\n'.encode())
    shutil.rmtree(x + '.d', ignore_errors=True)
    os.remove(f'{x}.{made}')
    got = open(x + '.out', 'rb').read()
    if audits and (wrong := re.findall(rb'^(?:LEAK|AUDIT-STALE-FREE): (-?\d+)', got, re.M)):
        kind = 'leak' if b'LEAK:' in got else 'stale'
        return f'{kind} {n} {b" ".join(wrong).decode()}'
    if got == want:
        return f'ok {n}'
    return f'crash {n} exit {c}' if 130 <= c < 140 else f'output {n} exit {c}'

only = sys.argv[1] if len(sys.argv) > 1 else ''
paths = [l.strip() for l in open('tests/run.txt') if re.search(only, l)]
if part := os.environ.get('PART'):
    k, of = map(int, part.split('/'))
    paths = paths[k::of]
with ThreadPoolExecutor(int(os.environ.get('J', 6))) as pool:
    got = [r for r in pool.map(one, paths) if r]
open('audit.txt' if audits else 'c.txt' if through_c else 'js.txt' if as_js else 'suite.txt', 'w').write('\n'.join(got) + '\n')
counts = {}
for r in got:
    counts[r.split()[0]] = counts.get(r.split()[0], 0) + 1
for k in sorted(counts):
    print(f'{counts[k]:5} {k}')
