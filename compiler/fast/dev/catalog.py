#!/usr/bin/env python3
"""catalog.py [OUT.json]: every error and warning that this compiler can give, as the site's errors page wants them (`CatalogEntry`
in site/scripts/error-catalog.ts): the code, whether it is an error, what it says with "…" for what is filled in, and where. Without
OUT it says which have no text to show. The page is made from this once this is the compiler that ships."""
import glob, json, os, re, sys

os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/..")
LINES = [l.split(None, 1) for l in open("codes.txt").read().split("\n") if l.strip() and l[0] != "#"]
ABOUT = {l[0]: l[1] if len(l) > 1 else None for l in LINES if l[0] != "-"}
GIVES = r"\b(error_tok|error_node|error_at|error_plain|report|say_wrong|fault_of|warn|say_warning|handler_error)\("


def strings(text, at, end):
    """The strings from `at` on, up to `end` or to where the bracket that is open there closes, each with its place."""
    found, depth = [], 1
    while at < end and depth:
        c = text[at]
        if text.startswith("//", at):
            at = text.index("\n", at)
        elif c == '"':
            start, said, at = at, "", at + 1
            while text[at] != '"':
                if text.startswith("\\{", at):
                    said, inside, at = said + "…", 1, at + 2
                    while inside:
                        inside += {"{": 1, "}": -1}.get(text[at], 0)
                        at += 1
                elif text[at] == "\\":
                    said, at = said + {"n": " ", "t": " "}.get(text[at + 1], text[at + 1]), at + 2
                else:
                    said, at = said + text[at], at + 1
            found.append((start, said))
            at += 1
        else:
            depth += {"(": 1, ")": -1}.get(c, 0)
            at += 1
    return found


# The functions that say which code it is, and those with one of their own.
CHOOSES = {}
for path in glob.glob("src/*.nm"):
    for m in re.finditer(r"func (\w+) = \([^\n]*out string\) => switch \{(.*?)\n\}", open(path).read(), re.S):
        codes = [c for c in re.findall(r'"(\w+)"', m.group(2)) if c in ABOUT]
        if codes:
            CHOOSES[m.group(1)] = codes
OWN = {"handler_error": "invalid_event_handler"}

entries = {}
for path in sorted(glob.glob("src/*.nm")):
    text = open(path).read()
    for m in re.finditer(GIVES, text):
        if re.search(r"func $", text[max(0, m.start() - 5) : m.start()]):
            continue
        placed = strings(text, m.end(), len(text))
        all_ = [s for _, s in placed]
        codes = [s for s in all_ if s in ABOUT] + ([OWN[m.group(1)]] if m.group(1) in OWN else [])
        for name in re.findall(r"(\w+)\(", text[m.end() : placed[0][0]] if placed else ""):
            codes += CHOOSES.get(name, [])
        said = [s for s in all_ if s not in ABOUT and " " in s]
        for code in codes:
            e = entries.setdefault(code, {"code": code, "kind": "warning" if "warn" in m.group(1) else "error", "messages": [], "sites": []})
            e["sites"].append(f"compiler/fast/{path}:{text.count(chr(10), 0, m.start()) + 1}")
            e["messages"] += [s for s in said if s not in e["messages"]]
out = [entries[c] for c in sorted(entries)]
old = [{"code": l[1], "kind": "error", "messages": [], "sites": [], "is_old": True} for l in LINES if l[0] == "-"]
if len(sys.argv) > 1:
    json.dump(out + old, open(sys.argv[1], "w"), ensure_ascii=False, indent="\t")
print(f"{len(out)} codes, {sum(len(e['messages']) for e in out)} messages")
print("without a message:", " ".join(e["code"] for e in out if not e["messages"]) or "none")
print("listed, and not found here:", " ".join(sorted(set(ABOUT) - set(entries))) or "none")
