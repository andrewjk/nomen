#!/usr/bin/env python3
"""warned.py truth|cmp [filter] [-v CODE]: the warnings for every program that both compilers accept.

(After `ulimit -s 65520`.) `truth` asks the port (which gives the current compiler's) and keeps them in build/warn.json; `cmp` compares nomenf's."""
import collections, json, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/../build")
PORT = os.path.abspath("../../build/work/pall/compiler_o2")
ENV = dict(os.environ, NOMEN_SKIP_DEBUG="1")


def programs():
    for line in open("suite.txt"):
        how, name = line.split()[:2]
        if how in ("ok", "output"):
            yield name, f"tests/{name}/src/main.nm"
    k = 0
    seen = set()
    for line in open("t/capture.jsonl"):
        r = json.loads(line)
        if r["source"] in seen or r["errors"] or "func main" not in r["source"] or "#raw" in r["source"]:
            continue
        seen.add(r["source"])
        path = f"t/capw/{k}/x.nm"
        k += 1
        if not os.path.exists(path):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").write(r["source"])
        yield "cap_%d" % (k - 1), path


def parse(text):
    found = re.findall(r"^Warning: (.*)\n File: (.*):(\d+):(\d+)\n(?:.*\n)*? See: \S+#(\w+)", text, re.M)
    return sorted([code, int(line), int(column), message] for message, _, line, column, code in found)


def truth(item):
    r = subprocess.run([PORT, "check", "--arch", "aarch64", "--in", item[1]], capture_output=True, text=True, errors="replace", env=ENV)
    if "Checked in" not in r.stdout:
        return item[0], None
    return item[0], parse(r.stdout)


def ours(item):
    r = subprocess.run(["./nomenf", "target", item[1], "-o", f"t/capw/{item[0]}.out"], capture_output=True, text=True, errors="replace")
    if os.path.exists(f"t/capw/{item[0]}.out"):
        os.remove(f"t/capw/{item[0]}.out")
    return item[0], None if r.returncode else parse(r.stdout)


LOCAL = ("value_never_used", "variable_never_changed", "view_never_repointed")


def is_field(source, line, column):
    """Whether it is a field of a struct: the current compiler takes those of a struct inside a function for variables."""
    at = sum(len(l) + 1 for l in source.split("\n")[: line - 1]) + column - 1
    depth = 0
    for i in range(at - 1, -1, -1):
        if source[i] == "}":
            depth += 1
        elif source[i] == "{":
            if depth == 0:
                head = source[source.rfind("\n", 0, i) + 1 : i]
                return re.match(r"\s*(pub |mv |internal )*(struct|trait|enum|extend|error)\b", head) is not None
            depth -= 1
    return False


only = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("-") else ""
shown = sys.argv[sys.argv.index("-v") + 1] if "-v" in sys.argv else None
items = [i for i in programs() if only in i[0]]
with ThreadPoolExecutor(5) as pool:
    got = dict(pool.map(truth if sys.argv[1] == "truth" else ours, items))
if sys.argv[1] == "truth":
    json.dump(got, open("warn.json", "w"))
    print(len(got), "programs,", sum(1 for v in got.values() if v is None), "not checked")
    print(collections.Counter(w[0] for v in got.values() for w in v or []).most_common())
    sys.exit()
was = json.load(open("warn.json"))
paths = dict(items)
count = collections.defaultdict(collections.Counter)
for name, mine in got.items():
    if mine is None or was.get(name) is None:
        continue
    source = open(paths[name], errors="replace").read()
    was[name] = [w for w in was[name] if not (w[0] in LOCAL and is_field(source, w[1], w[2]))]
    a, b = collections.Counter(map(tuple, was[name])), collections.Counter(map(tuple, mine))
    for w in (a & b).elements():
        count[w[0]]["same"] += 1
    for kind, left in (("missing", a - b), ("extra", b - a)):
        for w in left.elements():
            count[w[0]][kind] += 1
            if shown in (w[0], "all"):
                print(kind, paths[name], f"{w[1]}:{w[2]}", w[3][:110], "|", source.split("\n")[w[1] - 1].strip()[:90])
for code, c in sorted(count.items()):
    print(code, dict(c))
