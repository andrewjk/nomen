#!/usr/bin/env python3
# sizes.py: the sizes of allocation that hold the most, from heap.sh.
import os, re
t = open(os.environ["NOMEN_WORK"] + "/heap.txt").read()
line = max(re.findall(r"Sizes: (.*)", t), key=len)
rows = []
for size, kb, n in re.findall(r"([\d.]+)(KB|MB)?\[(\d+)\]", line):
    b = int(float(size) * {"": 1, "KB": 1 << 10, "MB": 1 << 20}[kb])
    rows.append((b * int(n), b, int(n)))
print("%.0f MB" % (sum(r[0] for r in rows) / 1e6))
for total, b, n in sorted(rows, reverse=True)[:24]: print("%8.1f MB  %8d bytes x %9d" % (total / 1e6, b, n))
