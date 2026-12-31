#!/usr/bin/env python3
"""guard.py LIST [flags]: run programs under guard malloc, which stops at any use of freed memory.

LIST has test names, or paths of .nm files that are alone in their folder. (Not through /usr/bin/timeout: system
programs drop DYLD_INSERT_LIBRARIES. So this looks for guard malloc's own banner each time.)"""
import os, subprocess, sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

os.chdir(os.path.join(os.path.dirname(os.path.abspath(sys.argv[0])), "../build"))
os.makedirs("gm", exist_ok=True)
GUARD = dict(os.environ, DYLD_INSERT_LIBRARIES="/usr/lib/libgmalloc.dylib")


def run(program, env):
    try:
        r = subprocess.run([program], stdin=subprocess.DEVNULL, capture_output=True, timeout=25, env=env, cwd="gm")
        return r.returncode, r.stdout, b"GuardMalloc[" in r.stderr
    except subprocess.TimeoutExpired:
        return "slow", b"", True


def one(name):
    source = name if name.endswith(".nm") else f"tests/{name}/src/main.nm"
    program = os.path.abspath("gm/" + name.replace("/", "_") + ".bin")
    if subprocess.run(["./nomenf", "target", source, "-o", program] + sys.argv[2:], capture_output=True).returncode:
        return "refused", name
    plain, guarded = run(program, os.environ), run(program, GUARD)
    os.remove(program)
    if not guarded[2]:
        return "NOT ACTIVE", name
    return ("fine" if plain[:2] == guarded[:2] else f"DIFFERS {plain[0]} {guarded[0]}"), name


names = [line.strip() for line in open(sys.argv[1]) if line.strip()]
with ThreadPoolExecutor(5) as pool:
    results = list(pool.map(one, names))
print(dict(Counter(kind for kind, _ in results)))
for kind, name in results:
    if kind not in ("fine", "refused"):
        print(kind, name)
