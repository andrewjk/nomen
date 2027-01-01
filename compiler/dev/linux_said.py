#!/usr/bin/env python3
"""linux_said.py: of what the tests said on Linux (build/linux_tests.txt), what isn't expected (not_on_linux.txt). For linux_tests.sh."""
import fnmatch, os, re, sys

os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/..")
known = [l.strip() for l in open("dev/not_on_linux.txt") if l.strip() and l[0] not in "#="]
text = re.sub(r"\x1b\[[0-9;]*m", "", open("build/linux_tests.txt").read()).split("\n")
used, bad, name = set(), 0, ""
for i, line in enumerate(text):
    if m := re.match(r" ✗ test/(.*)\.test\.nm(.*)", line):
        name = m[1]
        if "failed to build" in line or "exited abnormally" in text[i + 1]:
            bad += 1
            print(*text[i : i + 4], sep="\n")
    elif m := re.match(r"   ✗ (\w+)", line):
        mine = [k for k in known if fnmatch.fnmatch(f"{name}.{m[1]}", k)]
        used |= set(mine)
        if not mine:
            bad += 1
            print(f"{name}: {line.strip()[:400]}")
ran = any(re.match(r"\s*Tests ", l) for l in text)
# (With options only some were run.)
if ran and len(sys.argv) < 2:
    for k in known:
        if k not in used:
            print("no longer fails:", k)
print(*[l for l in text[-6:] if l.strip()], sep="\n")
print("the tests didn't run" if not ran else f"{bad} unexpected" if bad else "nothing unexpected")
sys.exit(bad > 0 or not ran)
