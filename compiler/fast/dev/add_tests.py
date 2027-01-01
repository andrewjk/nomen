#!/usr/bin/env python3
"""add_tests.py FILE NAME: programs, divided by lines of '=== name', as tests in test/fast/NAME.test.nm: each has to have the
errors, or print the text, that it has now (so look at what it writes). Those that are there already stay. One whose name
is followed by 'global' has variables of its own, so that it is only compiled."""
import os
import re
import subprocess
import sys

here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
nomen = os.path.join(here, "build/nomenf")
file = os.path.join(here, "test/fast", sys.argv[2] + ".test.nm")
text = open(file).read() if os.path.exists(file) else "import System\nimport System::Test\n"


def literal(source, tabs="\t\t"):
    lines = source.rstrip("\n").replace("\\", "\\\\").replace('"', '\\"').split("\n")
    return "\n".join(f'{tabs}"{line}' for line in lines) + '"'


for part in re.split(r"^=== ", open(sys.argv[1]).read(), flags=re.M)[1:]:
    title, _, source = part.partition("\n")
    words = title.split()
    name = "test_" + re.sub(r"\W+", "_", words[0])
    if f"func {name} " in text:
        continue
    inside = source.strip().replace("pub func main = ", "func run = ")
    source = "import System\n\n" + source.strip() + "\n"
    work = os.path.join(here, "build/t/add", name)
    os.makedirs(work, exist_ok=True)
    open(f"{work}/main.nm", "w").write(source)
    made = subprocess.run([nomen, "target", f"{work}/main.nm", "-o", f"{work}/out"], cwd=os.path.join(here, "build"), capture_output=True, text=True)
    said = re.sub(r"\x1b\[\d+m", "", made.stdout + made.stderr)
    errors = re.findall(r"^Error: [^\n]*\n(?:  [^\n]*\n)* File: ([^\n]*?):(\d+):\d+\n.*?#(\w+)$", said, flags=re.M | re.S)
    # (A line in the library isn't one of the program's.)
    errors = [("0" if at.startswith("target/") else line, code) for at, line, code in errors]
    body = [f"\npub func {name} = (ref Tester t) {{"]
    if made.returncode:
        for line, code in errors[:1]:
            body += ["\tt.expect_error(", literal(source) + ",", f'\t\t"{code}",'] + ([] if line == "0" else [f"\t\t{line},"]) + ["\t)"]
        print(name, "has", errors)
    else:
        ran = subprocess.run([f"{work}/out"], capture_output=True, text=True, timeout=20)
        if "global" in words:
            body += ["\tt.expect_compiles(", literal(source) + ",", "\t)"]
        else:
            output = ran.stdout.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
            body += [inside, "run()", f't.expect_output("{output}")']
        print(name, "compiles, and prints", repr(ran.stdout))
    text += "\n".join(body + ["}"]) + "\n"
open(file, "w").write(text)
subprocess.run([nomen, "format", "--in", file])
