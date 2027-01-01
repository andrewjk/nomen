#!/usr/bin/env python3
"""commands.py [-v] [filter]: give the same commands to both command lines, in two copies of the same folder, and
compare how they end and what they say. Times, colours and the order of warnings and errors are left out."""
import os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
NEW = [os.path.join(ROOT, "compiler/fast/build/nomenf")]
OLD = [os.path.join(ROOT, "cli/node_modules/.bin/tsx"), os.path.join(ROOT, "cli/src/index.ts")]
FIX = [os.path.join(ROOT, p) for p in ("cli/test/fixtures", "test/fixtures")]

HI = 'import System\npub func main = () {\n\tConsole.write_line("hi")\n}\n'
ARGS = 'import System\npub func main = (Init init) {\n\tfor a of init.argv {\n\t\tConsole.write_line("[\\{a}]")\n\t}\n}\n'
TEST = 'import System\nimport System::Test\n\npub func test_it = (ref Tester t) {\n\tt.expect(%s, "it holds")\n}\n'
PACK = '{\n\t// A comment\n\t"name": "x",\n\t"entry": "src/main.nm",\n}\n'

GIT = ("(cd %s && export GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z && git init -q -b main . 2>/dev/null; git add -A && "
       "git -c user.name=x -c user.email=x@example.com commit -q -m %s); ")

def fixture(name):
    for folder in FIX:
        if os.path.exists(f"{folder}/{name}"):
            return open(f"{folder}/{name}").read()

# The sources in the tests of the current one.
DOCS = [it for it in re.findall(r"`(/\*\*.*?\n)`", open(f"{ROOT}/test/docs_cli.test.ts").read(), re.S)]

# name: files, then the commands
CASES = {
    "run": ({"main.nm": HI}, ["run --in main.nm", "run", "run --in ."]),
    "args": ({"main.nm": ARGS}, ["run --in main.nm -- a 'b c' --in \"it's\"", "run --in=main.nm --"]),
    "exit": ({"main.nm": "import System\npub func main = () {\n\tProcess.exit(3)\n}\n"}, ["run --in main.nm"]),
    "panic": ({"main.nm": 'import System\npub func main = () {\n\tpanic("boom")\n}\n'}, ["run --in main.nm"]),
    "crash": ({"main.nm": "import System\nfunc dive = (int n, out int) {\n\treturn dive(n + 1) + 1\n}\npub func main = () {\n\tConsole.write_line(\"\\{dive(0)}\")\n}\n"}, ["run --in main.nm"]),
    "unknown": ({"main.nm": "pub func main = () {\n\tx = 1\n}\n"}, ["check --in main.nm", "run --in main.nm", "build", "check --json"]),
    "warns": ({"main.nm": "import System\npub func main = () {\n\tconst unused = 1\n\tvar fixed = 2\n\tConsole.write_line(\"\\{fixed}\")\n}\n"}, ["check --in main.nm", "check --json", "run"]),
    "tabs": ({"main.nm": "import System\npub func main = () {\n\tConsole.write_line(\"é🙂\") + nope\n}\n"}, ["check --in main.nm", "check --json"]),
    "missing": ({"main.nm": HI}, ["check --in nope.nm", "test --in nope", "check --in", "check --wat", "nope", ""]),
    "kind": ({"main.txt": HI}, ["check --in main.txt", "check"]),
    "many": ({"a.nm": HI, "b.nm": HI.replace("hi", "ho")}, ["run", "run --in b.nm", "build --in a.nm"]),
    "siblings": ({"main.nm": HI.replace('"hi"', "word()"), "other.nm": 'func word = (out string) => "from the other"\n', "x.test.nm": TEST % "true"}, ["run --in main.nm", "test"]),
    "project": ({"package.jsonc": PACK, "src/main.nm": "import Parts\n" + HI.replace('"hi"', "Word.get()"), "src/Parts/Word.nm": 'pub struct Word {\n\tpub func get = (out string) => "a part"\n}\n', "test/word.test.nm": "import Parts\n" + TEST % 'Word.get() == "a part"'}, ["check", "run", "build", "test", "test --filter word", "test --filter nope"]),
    "broken_main": ({"package.jsonc": PACK, "src/main.nm": "pub func main = () {\n\tnope()\n}\nfunc one = (out int) => 1\n", "test/a.test.nm": TEST % "one() == 1"}, ["test", "check"]),
    "above": ({"lib.nm": "func one = (out int) => 1\n", "in/main.nm": HI.replace('"hi"', '"\\{one()}"')}, ["run --in in/main.nm", "run --in in"]),
    "library": ({"lib.nm": "pub func twice = (int n, out int) => n * 2\n"}, ["check --in lib.nm", "check", "build"]),
    "out": ({"main.nm": HI}, ["build --in main.nm --out made/it", "build --release", "build --no-debug"]),
    "one": ({"one.test.nm": TEST % "true", "two.test.nm": TEST.replace("test_it", "test_two") % "false", "main.nm": HI}, ["test --in one.test.nm", "test", "test --in main.nm"]),
    "broken": ({"one.test.nm": TEST % "nope"}, ["test"]),
    "none": ({"main.nm": HI}, ["test"]),
    "prints": ({"one.test.nm": (TEST % "true").replace("\tt.expect", '\tConsole.write_line("said")\n\tt.expect')}, ["test"]),
    "calc": ({"calc.test.nm": fixture("calc.test.nm")}, ["test"]),
    "crash_test": ({"crash.test.nm": fixture("crash.test.nm")}, ["test"]),
    "equal": ({"equal.test.nm": fixture("equal.test.nm")}, ["test"]),
    "expectations": ({"expectations.test.nm": fixture("expectations.test.nm")}, ["test"]),
    "spawn": ({"spawn.test.nm": fixture("spawn.test.nm")}, ["test"]),
    "fileio": ({"fileio.test.nm": fixture("fileio.test.nm")}, ["test"]),
    "docs": ({"package.jsonc": '{ "name": "Lib", "exports": ["./Lib/*", "./Lib/Text/*"] }', "Lib/Stack.nm": DOCS[0], "Lib/Text/Words.nm": DOCS[1]},
        ["docs --json --in .", "!cat docs/Lib/*.md docs/Lib/Text/*.md docs/api.json"]),
    "docs_app": ({"package.jsonc": PACK, "src/main.nm": HI, "src/side.nm": DOCS[2], ".nomen/packages/x/src/x.nm": HI}, ["docs", "!cat docs/*.md; ls src"]),
    "docs_none": ({"a.txt": ""}, ["docs", "docs --in nope"]),
    # (A command that starts with "!" is only for getting ready.)
    "packages": ({"app/package.jsonc": '{\n\t"name": "app",\n\t"entry": "main.nm",\n\t"dependencies": { "Words": { "url": "HERE/words" } }\n}\n',
        "app/main.nm": "import Words\nimport Words::More\n" + HI.replace('"hi"', '"\\{word()} \\{more()}"'),
        "words/package.jsonc": '{\n\t"name": "words",\n\t"entry": "src/words.nm",\n\t"dependencies": { "Base": { "url": "HERE/base", "branch": "main" } }\n}\n',
        "words/src/words.nm": 'import Base\n\npub func word = (out string) => "word \\{base()}"\n\nfunc main = () {\n\tword()\n}\n',
        "words/src/More/more.nm": 'pub func more = (out string) => "more"\n',
        "base/base.nm": 'pub func base = (out string) => "base"\n'},
        ["!" + GIT % ("base", "one") + GIT % ("words", "one"), "install --in app", "run --in app", "!cat app/package.lock.jsonc; ls app/.nomen/packages",
         "!echo 'pub func base = (out string) => \"newer\"' > base/base.nm; " + GIT % ("base", "two"), "run --in app", "install --in app", "update Nope --in app", "update Base --in app", "run --in app",
         "!rm -rf app/.nomen", "run --in app", "!ls app/.nomen/packages", "!sed -i '' s/words/gone/ app/package.jsonc; rm app/package.lock.jsonc", "install --in app"]),
    "no_package": ({"package.jsonc": '{ "dependencies": { "System": "a/b" } }', "main.nm": HI}, ["install", "run"]),
    "bad_package": ({"package.jsonc": '{ "dependencies": { "X": { "url": "a/b", "tag": "1", "branch": "x" } } }', "main.nm": HI}, ["install"]),
    "cycle": ({"package.jsonc": '{ "dependencies": { "A": { "url": "HERE/a" } } }', "main.nm": HI, "a/package.jsonc": '{ "dependencies": { "B": { "url": "HERE/b" } } }', "b/package.jsonc": '{ "dependencies": { "A": { "url": "HERE/a" } } }'}, ["!" + GIT % ("a", "one") + GIT % ("b", "one"), "install"]),
    "init": ({}, ["init demo", "init demo", "init 9x", "init", "check --in demo", "run --in demo", "test --in demo"]),
    "audit": ({"leaks.nm": 'import System\n\nforeign func malloc = (int size, out uint64)\nforeign func free = (uint64 at)\n\npub func main = () {\n\tconst a = malloc(10)\n\tconst b = malloc(10)\n\tfree(b)\n\tfree(b)\n\tConsole.write_line("\\{a != 0}")\n}\n',
        "one.test.nm": 'import System\nimport System::Test\n\nforeign func calloc = (int count, int size, out uint64)\n\npub func test_good = (ref Tester t) {\n\tt.expect("a\\{1}" == "a1", "text")\n}\n\npub func test_leaks = (ref Tester t) {\n\tt.expect(calloc(1, 8) != 0, "got some")\n}\n'},
        ["run --in leaks.nm --audit", "run --in leaks.nm", "test --audit", "test"]),
    "help": ({}, ["lib-path --help", "install"]),
}

def plain(text, folder):
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)
    text = text.replace(os.path.realpath(folder), "@").replace(folder, "@")
    text = re.sub(r"[\d.]+ ?(ms|µs|ns|s)\b", "TIME", text)
    text = re.sub(r"(Processing|Created) .*\n", "", text)
    text = re.sub(r" *See: .*errors#.*\n", "", text)
    text = re.sub(r"\b([0-9a-f]{40}|[0-9a-f]{12})\b", "COMMIT", text)
    text = text.replace("SIGBUS", "SIGSEGV")
    lines = [line.rstrip() for line in text.split("\n")]
    return "\n".join(line for line in lines if line and "~ NOMEN ~" not in line)

def run_case(name):
    files, commands = CASES[name]
    said = {}
    for which, start in (("old", OLD), ("new", NEW)):
        # (The folder above is the program's too.)
        above = tempfile.mkdtemp(prefix=f"cmds-{name}-")
        folder = f"{above}/x"
        os.mkdir(folder)
        for path, text in files.items():
            os.makedirs(os.path.dirname(f"{folder}/{path}") or folder, exist_ok=True)
            open(f"{folder}/{path}", "w").write(text.replace("HERE", folder))
        said[which] = []
        for command in commands:
            line = command[1:] if command.startswith("!") else " ".join(f"'{p}'" for p in start) + " " + command
            try:
                it = subprocess.run(line, shell=True, cwd=folder, capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
                said[which].append((it.returncode, plain(it.stdout, folder), plain(it.stderr, folder)))
            except subprocess.TimeoutExpired:
                said[which].append(("no end", "", ""))
        shutil.rmtree(above)
    return [(f"{name}: {c}", a, b) for c, a, b in zip(commands, said["old"], said["new"])]

verbose = "-v" in sys.argv
words = [a for a in sys.argv[1:] if not a.startswith("-")]
names = [n for n in CASES if not words or any(w in n for w in words)]
same = ends = 0
with ThreadPoolExecutor(4) as pool:
    for rows in pool.map(run_case, names):
        for what, a, b in rows:
            # (Which of the two it is printed on isn't compared.)
            if a[0] == b[0] and sorted((a[1] + "\n" + a[2]).split("\n")) == sorted((b[1] + "\n" + b[2]).split("\n")):
                same += 1
                continue
            if a[0] != b[0]:
                ends += 1
            print(f"{'ENDS ' if a[0] != b[0] else 'says '} {what}  ({a[0]}, {b[0]})")
            if verbose:
                for k, part in ((1, "out"), (2, "err")):
                    if a[k] != b[k]:
                        print("    --- old", part, "\n    " + a[k].replace("\n", "\n    "), "\n    --- new", part, "\n    " + b[k].replace("\n", "\n    "))
total = sum(len(CASES[n][1]) for n in names)
print(f"{total} commands: {same} the same, {ends} end differently, {total - same - ends} say something else")
