#!/usr/bin/env python3
"""show_differs.py KIND PREFIX [limit]: the programs of build/convert_differs.txt whose names start with PREFIX, in full."""
import json
import os
import sys

build = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../build")
sources = json.load(open(f"{build}/convert_sources.json"))
shown = 0
for line in open(f"{build}/convert_differs.txt"):
    kind, name = (line.split(" ") + [""])[:2]
    if kind == sys.argv[1] and name.startswith(sys.argv[2]) and name in sources:
        print("=====", line.strip()[:260])
        print("\n".join(one for one in sources[name].split("\n") if one.strip() and one.strip() != "import System"))
        shown += 1
        if len(sys.argv) > 3 and shown >= int(sys.argv[3]):
            break
