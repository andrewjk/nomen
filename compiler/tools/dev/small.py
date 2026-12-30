#!/usr/bin/env python3
# small.py <from> <to>: copy the translated compiler without some backends, and without what nothing then uses. It
# checks and builds with far less memory, so a change to the translator can be tried on a busy machine.
# DROP: a pattern for the modules to leave out (the aarch64 and JavaScript backends).
import os, re, shutil, sys
src, to = sys.argv[1], sys.argv[2]
# Kept from those: what every backend resets, sets or asks first.
KEEP = re.compile(r"(reset_|set_|clear_auto_memo|is_(elf|macho)_platform|parse_mem_inner__filter|branch_target_token__map)")
drop = re.compile(os.environ.get("DROP", r"build_(aarch64|js)"))
shutil.rmtree(to, ignore_errors=True); os.makedirs(to)
text = {f[:-3]: open(f"{src}/{f}").read() for f in sorted(os.listdir(src)) if f.endswith(".nm")}

MORE = re.compile(r"(?:\n*\t[^\n]*\n|\n*[}\])][^\n]*\n)*")

def end_of(t, at):
    """Where the declaration that starts at `at` ends: it goes on while lines are indented, or close it."""
    return MORE.match(t, t.index("\n", at) + 1).end()

decls, layout = {}, {}
for m, t in text.items():
    parts, at = [], 0
    while (h := re.compile(r"^(?:pub |mv )*(func|struct|trait|enum|var|const)\b", re.M).search(t, at)):
        e = end_of(t, h.start()); body = t[h.start() : e]; line = body.split("\n")[0]
        k = h[1]
        n = re.match(r"(?:pub |mv )*(?:func|struct|trait|enum) (\w+)", line) if k not in ("var", "const") else re.match(r"(?:pub |mv )*(?:var|const) (?:.*? )??(\w+) =", line)
        name = n[1] if n else None
        if k in ("var", "const"): name = re.findall(r"(\w+)$", line.split(" = ")[0])[0]
        parts.append(t[at : h.start()]); parts.append((k, name, body)); at = e
        decls.setdefault(name, []).append((m, k, body))
    parts.append(t[at:]); layout[m] = parts

names = lambda b: set(re.findall(r"[A-Za-z_]\w*", re.sub(r"^\s*//.*$", "", b, flags=re.M)))
GIVES = {"int": "0", "bool": "false", "string": '""'}
def stub(body, name):
    at = body.index("= (") + 2; i, depth = at, 0
    while True:
        depth += {"(": 1, ")": -1}.get(body[i], 0); i += 1
        if not depth: break
    head = body[:i]
    r = re.search(r"\b(ref )?out ([^,()]+)\)$", head)
    v = None if not r else GIVES.get(r[2]) or (f"{r[2]}()" if re.match(r"(List|Dict|Set)\b", r[2]) else None)
    if r and r[1]: return None
    if r and v is None: return None
    return head + ' {\n\tpanic("left out of this build: ' + name + '")\n' + (f"\treturn {v}\n" if v else "") + "}\n"

used, new, work = set(), {}, ["main"]
work += [n for n, l in decls.items() for m, k, b in l if m == "main"]
while work:
    n = work.pop()
    if n in used or n not in decls: continue
    used.add(n)
    for m, k, body in decls[n]:
        if drop.match(m) and k == "func" and not KEEP.match(n):
            # (Its tables are set up where it is loaded: there is nothing to do for what is left out.)
            s = re.sub(r'\tpanic\(.*\n', '', stub(body, n) or body) if n.startswith("init_") or n == "register_foreign_arg_reads" else stub(body, n)
            body = new[(m, n)] = s or body
        work += names(body)
lines = 0
for m, parts in layout.items():
    out = [p if isinstance(p, str) else new.get((m, p[1]), p[2]) for p in parts if isinstance(p, str) or p[1] in used]
    t = re.sub(r"\n{3,}", "\n\n", "".join(out))
    if not any(not isinstance(p, str) and p[1] in used for p in parts): continue
    open(f"{to}/{m}.nm", "w").write(t); lines += t.count("\n")
print(f"{len(os.listdir(to))} modules, {lines} lines (of {sum(t.count(chr(10)) for t in text.values())}), {len(new)} stubs")
