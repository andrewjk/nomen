#!/usr/bin/env python3
"""advice.py: follow what the warnings say in every program, and see that it still compiles and, without its needless copies, prints the same.

It makes each `var` that should be a `const` one, drops the types that say nothing new, and the `ref`s that only read."""
import os, re, subprocess
from concurrent.futures import ThreadPoolExecutor

os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/../build")


def programs():
    for line in open("suite.txt"):
        how, name = line.split()[:2]
        if how in ("ok", "output"):
            yield f"tests/{name}/src/main.nm"
    for k in range(5000):
        if os.path.exists(f"t/capw/{k}/x.nm"):
            yield f"t/capw/{k}/x.nm"


def build(path, out, runs=False):
    r = subprocess.run(["./nomenf", "target", path, "-o", out], capture_output=True, text=True, errors="replace")
    r.said = None
    if runs and not r.returncode:
        try:
            r.said = subprocess.run([out], capture_output=True, timeout=10, stdin=subprocess.DEVNULL).stdout
        except subprocess.TimeoutExpired:
            r.said = "too slow"
    if os.path.exists(out):
        os.remove(out)
    return r


def follow(item):
    k, path = item
    r = build(path, f"t/adv/{k}.out")
    if r.returncode:
        return None
    lines = open(path, errors="replace").read().split("\n")
    edits = []
    for message, line, column, code in re.findall(r"^Warning: (.*)\n File: .*:(\d+):(\d+)\n(?:.*\n)*? See: \S+#(\w+)", r.stdout, re.M):
        edits.append((int(line), int(column), code, message))
    done = 0
    runs = False
    for line, column, code, message in sorted(edits, key=lambda e: (e[2] != "type_annotation_redundant", -e[0], -e[1])):
        text = lines[line - 1]
        head, tail = text[: column - 1], text[column - 1 :]
        if code == "variable_never_changed":
            at = [m.start() for m in re.finditer(r"\bvar\b", text) if m.start() < column]
            if not at:
                continue
            text = text[: at[-1]] + "const" + text[at[-1] + 3 :]
        elif code == "receiver_never_mutated":
            text = head + re.sub(r"^ref self( ?\{\})?", "self", tail)
        elif code == "receiver_needs_empty_field_set":
            text = head + re.sub(r"^ref self", "ref self {}", tail)
        elif code == "type_annotation_redundant":
            text = head + tail[len(re.search(r"— '(.*)' is already", message)[1]) :].lstrip()
        elif code == "needless_copy":
            # (Before its `.`; a name for an item has to be a `ref`.)
            text = head[:-1] + tail[len("copy()") :]
            if "borrow it" in message:
                text = re.sub(r"\b(const|var)\b", "ref", text, count=1)
            runs = True
        else:
            continue
        lines[line - 1] = text
        done += 1
    if not done:
        return None
    os.makedirs(f"t/adv/{k}", exist_ok=True)
    new = f"t/adv/{k}/x.nm"
    open(new, "w").write("\n".join(lines))
    r = build(new, f"t/adv/{k}.out", runs)
    if r.returncode:
        return path, done, new, re.findall(r"^Error: (.*)\n(?:  .*\n)* File: \S*?(:\d+:\d+)", r.stdout + r.stderr, re.M)[:1] or [(r.stdout + r.stderr)[-200:]]
    if runs and build(path, f"t/adv/{k}.out", True).said != r.said:
        return path, done, new, ["prints something else"]
    os.remove(new)
    return path, done, None, None


os.makedirs("t/adv", exist_ok=True)
with ThreadPoolExecutor(5) as pool:
    got = [g for g in pool.map(follow, enumerate(programs())) if g]
bad = [g for g in got if g[2]]
print(len(got), "programs,", sum(g[1] for g in got), "changes;", len(bad), "no longer compile")
for path, _, new, why in bad[:60]:
    print(path, new, why)
