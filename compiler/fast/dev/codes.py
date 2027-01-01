#!/usr/bin/env python3
"""codes.py [-v]: does every error and warning here have a code that is known, and is it the one that the current compiler gives?
A code is known if it is in src/error_codes.ts, or in new_codes.txt: those that only this compiler has. Then the wrong programs of
t/capture.jsonl are checked, and where both find something on a line, the codes are compared."""
import collections, json, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/../build")
OLD = set(re.findall(r'^\t([a-z_0-9]+): "', open("../../../src/error_codes.ts").read(), re.M))
NEW = set(l.split()[0] for l in open("../new_codes.txt") if l.strip() and not l.startswith("#"))
text = "".join(open("../src/" + f).read() for f in os.listdir("../src") if f.endswith(".nm"))
CALL = r"\b(?:error_tok|error_node|error_at|error_plain|report|say_wrong|fault_of|warn|say_warning)\("
used = set()
for m in re.finditer(CALL + r"[^\"]{0,120}?((?:\"[a-z0-9_]+\"(?: else -> )?)+)", text):
    used |= set(re.findall(r'"([a-z0-9]+(?:_[a-z0-9]+)+)"', m.group(1)))
used |= set(re.findall(r'-> "([a-z0-9]+(?:_[a-z0-9]+)+)"', text)) & (OLD | NEW)
print("not known:", sorted(c for c in used if c not in OLD | NEW))
print("new, but the current compiler has it:", sorted(NEW & OLD))
print("new, and never used:", sorted(c for c in NEW if f'"{c}"' not in text))

seen, rows = set(), []
for line in open("t/capture.jsonl"):
    r = json.loads(line)
    if r["errors"] and (r["options"] or {}).get("platform") in (None, "macos") and r["source"] not in seen and "#raw" not in r["source"]:
        seen.add(r["source"])
        rows.append(r)


def run(item):
    k, r = item
    os.makedirs(f"t/codes/{k}", exist_ok=True)
    open(f"t/codes/{k}/x.nm", "w").write(r["source"])
    p = subprocess.run(["./nomenf", "check", "--json", "--in", f"t/codes/{k}/x.nm"], capture_output=True, text=True, errors="replace", timeout=30)
    return [d for d in json.loads(p.stdout)["diagnostics"] if d["severity"] == "error"]


with ThreadPoolExecutor(6) as pool:
    got = list(pool.map(run, enumerate(rows)))
same, bare, other = 0, 0, collections.defaultdict(list)
for k, (r, found) in enumerate(zip(rows, got)):
    for d in found:
        bare += not d.get("code")
        want = {e[0] for e in r["errors"] if len(e) > 2 and e[2] == d.get("line")}
        if d.get("code") in want:
            same += 1
        elif want:
            other[d.get("code"), " ".join(sorted(want))].append((k, d["message"]))
print(f"{same} the same, {sum(map(len, other.values()))} another code, {bare} without one")
if "-v" in sys.argv:
    for (a, b), all_ in sorted(other.items(), key=lambda it: -len(it[1])):
        print(f"{len(all_):4} {a}  was {b}  ({all_[0][0]}: {all_[0][1][:90]})")
