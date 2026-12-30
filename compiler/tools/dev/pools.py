#!/usr/bin/env python3
# pools.py [log]: what each pool held at a few of the collections that NOMEN_POOLS=1 reported.
import os, re, sys
runs = []
for l in open(sys.argv[1] if len(sys.argv) > 1 else os.environ["NOMEN_WORK"] + "/watch.log", errors="replace"):
    if l.startswith("=="): runs.append((l.strip()[3:], {}))
    m = re.match(r"(\w+): (\d+) of (\d+), holding (\d+)", l)
    if m and runs: runs[-1][1][m[1]] = tuple(int(x) / 1e6 for x in m.groups()[1:])
named = [i for i, r in enumerate(runs) if not r[0].startswith("collected")]
show = sorted({*named, *(i for i in (1, len(runs) // 2, len(runs) - 1) if i < len(runs))})
print(len(runs), "reports:", ", ".join(f"{i} {runs[i][0]}" for i in show))
for k in sorted({k for r in runs for k in r[1]}, key=lambda k: -max(r[1].get(k, (0, 0, 0))[1] for r in runs)):
    print(k.ljust(22), " | ".join("%5.2f of %5.2f" % runs[i][1].get(k, (0, 0, 0))[:2] for i in show))
