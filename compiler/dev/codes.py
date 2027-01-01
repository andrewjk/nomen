#!/usr/bin/env python3
"""codes.py: does every error and warning have a code that is in codes.txt, and is every code there used?"""
import os, re

os.chdir(os.path.dirname(os.path.abspath(__file__)) + "/../build")
KNOWN = set(l.split()[0] for l in open("../codes.txt") if l.strip() and l[0] not in "#-")
OLD = set(l.split()[1] for l in open("../codes.txt") if l[0] == "-")
text = "".join(open("../src/" + f).read() for f in os.listdir("../src") if f.endswith(".nm"))
CALL = r"\b(?:error_tok|error_node|error_at|error_plain|report|say_wrong|fault_of|warn|say_warning)\("
used = set()
for m in re.finditer(CALL + r"[^\"]{0,120}?((?:\"[a-z0-9_]+\"(?: else -> )?)+)", text):
    used |= set(re.findall(r'"([a-z0-9]+(?:_[a-z0-9]+)+)"', m.group(1)))
used |= set(re.findall(r'-> "([a-z0-9]+(?:_[a-z0-9]+)+)"', text)) & (OLD | KNOWN)
print("not known:", sorted(c for c in used if c not in KNOWN))
print("both given and not given any more:", sorted(KNOWN & OLD))
print("never used:", sorted(c for c in KNOWN if f'"{c}"' not in text))
