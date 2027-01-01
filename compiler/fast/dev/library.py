#!/usr/bin/env python3
"""library.py [--list]: go over every function of the library, as if it were a program's own, and compare what can't be
shown with library/unproven.txt. Anything that isn't in that list, or is there and needn't be, is an error.
--list writes the list again (keeping the reasons, which are by file)."""
import os, re, subprocess, sys
os.chdir(os.path.dirname(os.path.abspath(__file__)) + '/../build')
where = '../library/unproven.txt'
lib = os.environ.get('LIB', 'target')
os.makedirs('whole', exist_ok=True)
inside = sorted(d for d in os.listdir(lib + '/System') if os.path.isdir(f'{lib}/System/{d}') and d != 'Controls')
with open('whole/x.nm', 'w') as out:
    out.write('import System\n' + ''.join(f'import System::{d}\n' for d in inside) + '\npub func main = () { Console.write("") }\n')
p = subprocess.run(['./nomenf', lib, 'whole/x.nm', '-o', 'whole/out', '--library'], capture_output=True, text=True, errors='replace')
said = p.stdout + p.stderr
if p.returncode not in (0, 1):
    sys.exit(f'library.py: nomenf stopped ({p.returncode})\n{said[-500:]}')
found, places = {}, {}
text = {}
for m in re.finditer(r'^Error: (.*)\n(?:  .*\n)* File: (\S+?):(\d+):\d+\n(.*)', said, re.M):
    path, line = m[2], int(m[3])
    if path not in text:
        text[path] = open(path).read().split('\n')
    at = line - 1
    while at >= 0 and not re.match(r'\t{0,1}(?:[a-z]+ )*func #?\w+', text[path][at]):
        at -= 1
    name = re.search(r'func (#?\w+)', text[path][at])[1] if at >= 0 else '?'
    key = f'{path.split("/System/")[-1][:-3]}.{name}'
    found[key] = found.get(key, 0) + 1
    places.setdefault(key, []).append(f'{path}:{line}: {m[1]}\n\t{m[4].strip(" |")}')
known, why, file = {}, {}, ''
for l in open(where).read().split('\n') if os.path.exists(where) else []:
    if l.startswith('== '):
        file, _, why[file] = l[3:].partition(': ')
    elif m := re.match(r'(\S+) (\d+)$', l):
        known[f'{file}.{m[1]}'] = int(m[2])
if '--list' in sys.argv:
    with open(where, 'w') as out:
        out.write("# What of the library isn't shown to be right, and why not: how many places, by function. dev/library.py compares\n# this with what it finds, so that nothing gets in unseen.\n")
        file = ''
        for k in sorted(found):
            at, _, name = k.rpartition('.')
            if at != file:
                file = at
                out.write(f'\n== {file}: {why.get(file, "")}'.rstrip(': ') + '\n')
            out.write(f'{name} {found[k]}\n')
    print(sum(found.values()), 'places in', len(found), 'functions')
    sys.exit(0)
bad = 0
for k in sorted(set(found) | set(known)):
    if found.get(k, 0) > known.get(k, 0):
        bad = 1
        print(f'{k}: {found[k]} unproven, {known.get(k, 0)} known')
        print('\n'.join(places[k]))
    elif found.get(k, 0) < known.get(k, 0):
        bad = 1
        print(f'{k}: {known[k]} unproven in the list, but only {found.get(k, 0)} are left')
if not said.strip():
    print('(Nothing was said at all.)')
print('the library is as shown:', sum(found.values()), 'places in', len(found), 'functions are only taken to be right')
sys.exit(bad)
