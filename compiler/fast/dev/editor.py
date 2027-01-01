#!/usr/bin/env python3
"""editor.py: ask the language servers of both compilers the same things, as an editor would, and show what differs.
Usage: editor.py [-v] [--each N] [file.nm ...]   (without files: those of the demos, and the cases in lsp/test)
For every Nth name in each file: what it is, where it is declared, where it is used, and what can come after a `.`."""
import json, multiprocessing, os, re, select, subprocess, sys, time, urllib.parse

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
OLD = [f"{ROOT}/cli/node_modules/.bin/tsx", f"{ROOT}/cli/src/index.ts", "lsp"]
NEW = [f"{ROOT}/compiler/fast/build/nomenf", "lsp"]


class Server:
    def __init__(self, command):
        self.it = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.number = 0
        self.kept = b""
        self.notes = []
        self.applied = []
        self.settings = {"diagnostics": "onType"}
        self.spent = 0
        self.ask("initialize", {"processId": None, "rootUri": None, "initializationOptions": {"runCommands": True},
            "capabilities": {"workspace": {"configuration": True}, "textDocument": {"completion": {"completionItem": {"snippetSupport": True}}}}})
        self.tell("initialized", {})

    def send(self, message):
        body = json.dumps({"jsonrpc": "2.0", **message}).encode()
        self.it.stdin.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
        self.it.stdin.flush()

    def tell(self, method, params):
        self.send({"method": method, "params": params})

    def more(self, wait):
        if not select.select([self.it.stdout], [], [], wait)[0]:
            return False
        got = os.read(self.it.stdout.fileno(), 1 << 20)
        if not got:
            raise SystemExit("The server stopped")
        self.kept += got
        return True

    def take(self, wait=60):
        """The next message, or None."""
        while True:
            head = self.kept.find(b"\r\n\r\n")
            if head >= 0:
                size = int(re.search(rb"Content-Length: (\d+)", self.kept[:head])[1])
                if len(self.kept) >= head + 4 + size:
                    message = json.loads(self.kept[head + 4:head + 4 + size])
                    self.kept = self.kept[head + 4 + size:]
                    return message
            if not self.more(wait):
                return None

    def handle(self, message):
        if "method" in message and "id" in message:
            result = None
            if message["method"] == "workspace/configuration":
                result = [self.settings]
            if message["method"] == "workspace/applyEdit":
                self.applied.append(message["params"]["edit"])
                result = {"applied": True}
            self.send({"id": message["id"], "result": result})
        elif "method" in message:
            self.notes.append(message)

    def ask(self, method, params):
        self.number += 1
        began = time.time()
        self.send({"id": self.number, "method": method, "params": params})
        while True:
            message = self.take()
            if message is None:
                raise SystemExit(f"No answer to {method} {params}")
            if message.get("id") == self.number and "method" not in message:
                self.spent += time.time() - began
                return message.get("result", message.get("error"))
            self.handle(message)

    def found(self, uri, version=None, wait=60):
        """What it says is wrong with a file."""
        end = time.time() + wait
        while time.time() < end:
            for note in reversed(self.notes):
                about = note["params"]
                if note["method"].endswith("publishDiagnostics") and about["uri"] == uri and (version is None or about.get("version") == version):
                    return about["diagnostics"]
            message = self.take(max(0, end - time.time()))
            if message:
                self.handle(message)
        return None

    def open(self, path, text, version=1):
        uri = "file://" + urllib.parse.quote(path)
        self.tell("textDocument/didOpen", {"textDocument": {"uri": uri, "languageId": "nomen", "version": version, "text": text}})
        return uri


def names_in(text):
    """Each name outside strings and comments: its line, its column and itself."""
    plain = re.sub(r'//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'', lambda m: re.sub(r"[^\n]", " ", m[0]), text, flags=re.S)
    for row, line in enumerate(plain.split("\n")):
        for m in re.finditer(r"#?[A-Za-z_]\w*", line):
            yield row, m.start() + (m[0][0] == "#"), m[0]


def short(place):
    if not place:
        return None
    path = urllib.parse.unquote(place["uri"])
    path = re.sub(r".*/(core|target)/System/", "System/", path)
    line = None if path.startswith("System/") else place["range"]["start"]["line"]
    return (path.split("/")[-1], line, place["range"]["start"]["character"] if line is not None else None)


def main():
    shows = "-v" in sys.argv
    args = [a for a in sys.argv[1:] if a != "-v"]
    each = 1
    if "--each" in args:
        at = args.index("--each")
        each = int(args[at + 1])
        del args[at:at + 2]
    files = [os.path.abspath(a) for a in args] or [
        os.path.join(at, name) for folder in ("demos", "bench") for at, _, names in os.walk(f"{ROOT}/{folder}") for name in sorted(names)
        if name.endswith(".nm") and "Controls" not in open(os.path.join(at, name)).read() and "/build" not in at]
    # (Four pairs of servers at once, each with its share of the text.)
    shares = [[] for _ in range(min(4, len(files)))]
    for path in sorted(files, key=os.path.getsize, reverse=True):
        min(shares, key=lambda it: sum(map(os.path.getsize, it))).append(path)
    with multiprocessing.Pool(len(shares)) as pool:
        parts = pool.starmap(compare, [(share, each, shows) for share in shares])
    counts = {}
    for part, _ in parts:
        for what, numbers in part.items():
            counts[what] = [a + b for a, b in zip(counts.get(what, [0, 0, 0]), numbers)]
    for what, (same, other, more) in counts.items():
        print(f"{what}: {same} the same, {other} different, {more} that only the fast one knows")
    spent = [sum(part[1][i] for part in parts) for i in (0, 1)]
    print(f"questions took {spent[0]:.1f} s and {spent[1]:.1f} s")


def compare(files, each, shows):
    """Asks both about each of these files. Gives the counts, and the seconds that each took."""
    old, new = Server(OLD), Server(NEW)
    counts = {}
    for path in files:
        text = open(path).read()
        uris = [s.open(path, text) for s in (old, new)]
        said = [s.found(uris[0]) for s in (old, new)]
        # (The two say what is wrong in other words.)
        rows = [sorted((d["range"]["start"]["line"], d["severity"]) for d in it or []) for it in said]
        counts.setdefault("found", [0, 0, 0])[0 if rows[0] == rows[1] else 1] += 1
        if rows[0] != rows[1]:
            print(f"{os.path.relpath(path, ROOT)}: found {rows[0]} | {rows[1]}")
            for d in (said[0] or []) + (said[1] or []):
                print("     ", d["range"]["start"]["line"] + 1, d["message"])
        for i, (row, column, name) in enumerate(names_in(text)):
            if i % each:
                continue
            at = {"textDocument": {"uri": uris[0]}, "position": {"line": row, "character": column}}
            for what in ("hover", "definition", "references"):
                params = {**at, "context": {"includeDeclaration": False}} if what == "references" else at
                if what == "references" and i % (each * 7):
                    continue
                answers = [s.ask(f"textDocument/{what}", params) for s in (old, new)]
                if what == "hover":
                    # (The current one shows `pub` on members, which all have it, and not a type's `mv`.)
                    answers = [a and re.sub(r"_parameter of .*\n|^(```nomen\n)(pub |mv )*", r"\1", a["contents"]["value"]).strip() for a in answers]
                if what == "definition":
                    answers = [short(a) for a in answers]
                if what == "references":
                    answers = [sorted({short(a) for a in it or [] if not short(a)[0].startswith("System/")}, key=str) for it in answers]
                count = counts.setdefault(what, [0, 0, 0])
                # (The current one doesn't know some names.)
                which = 0 if answers[0] == answers[1] else 2 if not answers[0] else 1
                count[which] += 1
                if which == 1 or which == 2 and shows:
                    print(f"{os.path.relpath(path, ROOT)}:{row + 1}:{column + 1} {name} {what}\n    old {answers[0]!r}\n    new {answers[1]!r}")
        for s in (old, new):
            s.tell("textDocument/didClose", {"textDocument": {"uri": uris[0]}})
            s.notes.clear()
    for s in (old, new):
        s.ask("shutdown", None)
        s.tell("exit", None)
        s.it.wait(10)
    sys.stdout.flush()
    return counts, (old.spent, new.spent)


if __name__ == "__main__":
    main()
