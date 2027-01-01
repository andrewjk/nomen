#!/usr/bin/env python3
# linux.py [filter]: the test programs that run, made for Linux and run in the Lima machine `nomen-linux`, which has to be
# running (limactl start nomen-linux --tty=false; stop it after). Results in linux.txt. MODE=--release, PART=0/8: as in suite.py.
# For x64: NOMEN_CC="zig cc -target x86_64-linux-musl -static -s" MODE=--c (the machine has Rosetta, and no x64 C library).
import os, re, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '../build'))
mode = os.environ.get('MODE', '').split()
only = sys.argv[1] if len(sys.argv) > 1 else ''
names = [l.split()[1] for l in open('suite.txt') if l.split()[0] == 'ok' and re.search(only, l)]
if part := os.environ.get('PART'):
    k, of = map(int, part.split('/'))
    names = names[k::of]
machine = ['limactl', 'shell', '--workdir', '/', 'nomen-linux', 'sh', '-c']
shutil.rmtree('lx', ignore_errors=True)
os.makedirs('lx/in')
open('lx/in/one.sh', 'w').write('''cd "$(dirname "$0")"; mkdir -p d/$1; x=$PWD/$1; cd d/$1
{ echo RUN; timeout 20 $x.bin 2> $x.err < /dev/null; echo "exit $?"; } > $x.out
''')
got = {}

def make(n):
    p = subprocess.run(['./nomenf', 'target', f'tests/{n}/src/main.nm', '--linux', *mode, '-o', f'lx/in/{n}.bin', '--names'], capture_output=True, text=True, errors='replace')
    if p.returncode:
        said = [l for l in (p.stdout + p.stderr).split('\n') if l.startswith('Error')]
        got[n] = f'refused {n} {said[0] if said else p.returncode}'

for at in range(0, len(names), 600):
    some = names[at:at + 600]
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(make, some))
    made = [n for n in some if n not in got]
    if not made:
        continue
    there = subprocess.Popen(machine + ['rm -rf ~/lx; mkdir ~/lx; cd ~/lx; tar xf -; ls *.bin | sed "s/.bin$//" | xargs -P 4 -n 1 sh one.sh; tar cf - *.out *.err; cd; rm -rf lx'], stdin=subprocess.PIPE, stdout=open('lx/back.tar', 'wb'))
    subprocess.run(['tar', '--no-xattrs', '--no-mac-metadata', '-C', 'lx/in', '-cf', '-', '.'], stdout=there.stdin)
    there.stdin.close()
    there.wait()
    shutil.rmtree('lx/out', ignore_errors=True)
    os.makedirs('lx/out')
    subprocess.run(['tar', '-C', 'lx/out', '-xf', 'lx/back.tar'])
    for n in made:
        want = open(f'truth/{n}.txt', 'rb').read()
        have = open(f'lx/out/{n}.out', 'rb').read() if os.path.exists(f'lx/out/{n}.out') else b''
        code = have.rstrip().split(b'\n')[-1].decode(errors='replace')
        got[n] = f'ok {n}' if have == want else f'{"crash" if re.search("exit 1[3-4][0-9]", code) else "output"} {n} {code}'
        if have != want:
            os.makedirs('lx/wrong', exist_ok=True)
            for end in ('out', 'err'):
                if os.path.exists(f'lx/out/{n}.{end}'):
                    shutil.copy(f'lx/out/{n}.{end}', 'lx/wrong')
        os.remove(f'lx/in/{n}.bin')
open('linux.txt', 'w').write('\n'.join(got[n] for n in names) + '\n')
counts = {}
for r in got.values():
    counts[r.split()[0]] = counts.get(r.split()[0], 0) + 1
for k in sorted(counts):
    print(f'{counts[k]:5} {k}')
