#!/usr/bin/env python3
"""leaks.py [name...]: where what a program of audit.txt leaks was allocated, by the calls that led there, most first."""
import collections, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/../build")
names = sys.argv[1:] or [l.split()[1] for l in open("audit.txt") if l.startswith("leak")]
os.makedirs("t/leaks", exist_ok=True)


def one(n):
    made = os.path.abspath(f"t/leaks/{n}")
    subprocess.run(["./nomenf", "target", f"tests/{n}/src/main.nm", "--debug", "-o", made], capture_output=True)
    env = {**os.environ, "MallocStackLogging": "1"}
    try:
        said = subprocess.run(["leaks", "--atExit", "--", made], capture_output=True, text=True, errors="replace", timeout=40, env=env, stdin=subprocess.DEVNULL).stdout
    except subprocess.TimeoutExpired:
        said = ""
    stacks = collections.Counter()
    for m in re.finditer(r"^STACK OF (\d+) INSTANCES? OF .*\n((?:\d+ .*\n)+)", said, re.M):
        frames = [re.sub(r"^\d+\s+\S+\s+0x\w+ (.*?)( \+ \d+)?$", r"\1", l) for l in m.group(2).splitlines()]
        frames = [f for f in frames if not re.search(r"malloc|calloc|realloc|dyld|^start$", f)]
        stacks[" < ".join(frames[::-1][-1:] and (frames if "start" in frames[-1] else frames)[:7])] += int(m.group(1))
    return n, stacks


with ThreadPoolExecutor(4) as pool:
    for n, stacks in pool.map(one, names):
        print(f"== {n}")
        for s, c in stacks.most_common(12):
            print(f"{c:4} {s}")
