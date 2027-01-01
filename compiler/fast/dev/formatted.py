#!/usr/bin/env python3
"""formatted.py [-v]: lay out the repository's .nm files, as they are and with their space changed, and the sources in the
formatter's tests, with both formatters, and compare."""
import os, random, re, shutil, subprocess, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
W = os.path.join(ROOT, "compiler/fast/build/formatted")
shutil.rmtree(W, ignore_errors=True)
for d in ("in", "old", "new"):
    os.makedirs(f"{W}/{d}")
random.seed(1)

def mangled(source):
    """Other space: no indents, lines joined after a comma, and space taken out or put in beside symbols."""
    out = []
    for line in source.split("\n"):
        bare = line.strip()
        if '"' in bare or "'" in bare or "//" in bare or "*" in bare:
            out.append(" " * random.randrange(5) + bare)
            continue
        for mark in ("=", "+", ",", "(", ")", "{", "}", "->", "&&", "!", ":"):
            if random.random() < 0.15:
                bare = bare.replace(f" {mark} ", mark) if random.random() < 0.5 else bare.replace(mark, f" {mark} ") if len(mark) == 1 and mark in ",(){}" else bare
        if out and out[-1].endswith(",") and random.random() < 0.5:
            out[-1] += " " + bare
        else:
            out.append(bare)
    return "\n".join(out)

n = 0
def put(name, source):
    global n
    n += 1
    open(f"{W}/in/{name}", "w").write(source)

files = subprocess.run(["git", "ls-files", "*.nm"], cwd=ROOT, capture_output=True, text=True).stdout.split()
for path in files:
    source = open(f"{ROOT}/{path}").read()
    flat = path.replace("/", "-")[:-3]
    put(f"{flat}.nm", source)
    put(f"{flat}-mangled.nm", mangled(source))
tests = open(f"{ROOT}/test/format.test.ts").read()
for i, it in enumerate(re.findall(r"`((?:[^`\\]|\\.)*)`", tests)):
    put(f"test-{i}.nm", it.replace("\\`", "`").replace("\\\\", "\\").replace("\\${", "${"))
subprocess.run([f"{ROOT}/cli/node_modules/.bin/tsx", f"{ROOT}/compiler/fast/dev/formatted.ts", f"{W}/in", f"{W}/old"], check=True)
shutil.copytree(f"{W}/in", f"{W}/new", dirs_exist_ok=True)
said = subprocess.run([f"{ROOT}/compiler/fast/build/nomenf", "format", "--in", "new"], cwd=W, capture_output=True, text=True)
print(said.stdout[-200:].strip().split("\n")[-1], said.stderr[:300])
skipped = set(re.findall(r"^Skipped new/(.*?\.nm):", said.stdout, re.M))
same = both = 0
for name in sorted(os.listdir(f"{W}/in")):
    a, b = open(f"{W}/old/{name}").read(), open(f"{W}/new/{name}").read()
    if a.startswith("SKIPPED\n") and name in skipped:
        both += 1
    elif name not in skipped and a == b:
        same += 1
    else:
        why = "only the current one skips it" if a.startswith("SKIPPED\n") else "only the new one skips it" if name in skipped else "differs"
        print(f"{name}: {why}")
        if "-v" in sys.argv and why == "differs":
            print("".join(subprocess.run(["diff", f"{W}/old/{name}", f"{W}/new/{name}"], capture_output=True, text=True).stdout.splitlines(True)[:8]))
print(f"{n} sources: {same} the same, {both} skipped by both, {n - same - both} not")
