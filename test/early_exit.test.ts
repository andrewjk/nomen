import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import { compile_module } from "./spec/_helpers.ts";

const batch = output_batch("early_exit");

// Early-exit narrowing: `const v = x ?? return` / `const v = r !! return`
// (plus `break` / `continue`) bind the value or leave the scope.

describe("early-exit coalesce", () => {
	batch.test(
		"exits in assignments, arguments and operands hoist",
		`
error E {
    case bad
}

func parse = (int id, out int ! E) {
    if id == 1 {
        return 10
    }
    return .bad
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func name = (int id, out string?) {
    if id == 1 {
        return "ann".copy()
    }
    return null
}

mv struct Cfg {
    mv string label
}

func cfg = (int id, out Cfg?) {
    if id == 1 {
        return Cfg("c".copy())
    }
    return null
}

func take = (int x, out int) {
    return x + 1
}

func show = (string s, out string) {
    return "[" + s + "]"
}

func assign = (int id, out string) {
    var x = 0
    x = find(id) ?? return "-"
    var s = "none".copy()
    s = name(id) ?? return "-"
    var c = Cfg("z".copy())
    c = cfg(id) ?? return "-"
    return "\\{x} \\{s} \\{c.label}"
}

func args = (int id, out string) {
    const n = take(find(id) ?? return "-")
    const r = take(parse(id) !! return "-")
    return show(name(id) ?? return "-") + " \\{n} \\{r}"
}

var total = 0
for i of 0..4 {
    total = total + (find(i) ?? continue) * 2
}
Console.write_line("\\{assign(1)} | \\{assign(2)} | \\{args(1)} | \\{args(2)} | \\{total}")
`,
		"early_exit_nested",
		"10 ann c | - | [ann] 11 11 | - | 20\n",
		{ js: true },
	);

	batch.test(
		"?? and !! exits run on every backend",
		`
error FetchError {
    case notfound
}

func fetch = (string url, out string ! FetchError) {
    if url == "" {
        return .notfound
    }
    return "got \\{url}"
}

mv struct Pt {
    var int x
    mv string s
}

func find = (int id, out Pt?) {
    if id == 1 {
        return Pt(4, "four")
    }
    return null
}

func name = (int id, out string?) {
    if id == 1 {
        return "one"
    }
    return null
}

func count = (int id, out int?) {
    if id == 1 {
        return 7
    }
    return null
}

func run = (string u, out int) {
    const v = fetch(u) !! return -1
    var w = fetch(u + u) !! return -2
    w = w + "!"
    return v.length + w.length
}

func run2 = (int id, out int) {
    const p = find(id) ?? return -1
    var n = name(id) ?? return -2
    n = n + "!"
    const int c = count(id) ?? return -3
    return p.x + p.s.length + n.length + c
}

func total = (out int) {
    var sum = 0
    for i of 0..4 {
        const c = count(i % 2) ?? continue
        sum = sum + c
    }
    var j = 0
    while true {
        const c = count(j) ?? break
        sum = sum + c
        j = j + 1
    }
    return sum
}

func say = (int id) {
    const n = name(id) ?? return
    Console.write_line(n)
}

Console.write_line("\\{run("a")} \\{run("")} \\{run2(1)} \\{run2(2)} \\{total()}")
say(1)
say(2)
`,
		"early_exit_coalesce",
		"12 -1 19 -1 14\none\n",
		{ js: true },
	);

	batch.test(
		"panic and todo exits narrow like return",
		`
error FetchError {
    case notfound
}

func fetch = (string url, out string ! FetchError) {
    if url == "" {
        return .notfound
    }
    return "got \\{url}"
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func need = (int id, out int) {
    const n = find(id) ?? panic("no slot")
    return n + 1
}

func later = (string url, out int) {
    const body = fetch(url) !! todo("handle a missing page")
    return body.length
}

Console.write_line("\\{need(1)} \\{later("a")}")
`,
		"early_exit_panic",
		"11 5\n",
		{ js: true },
	);

	batch.test(
		"an owning ok payload moves out of the result once",
		`
mv struct Req {
    mv string path
}

mv error ReqError {
    case closed
    case bad(string why)
}

func next = (int n, out Req ! ReqError) {
    if n == 7 {
        return .bad("odd \\{n}")
    }
    if n > 4 {
        return .closed
    }
    return Req("/p\\{n}")
}

func names = (int n, out List<string> ! ReqError) {
    if n == 0 {
        return .closed
    }
    var l = List<string>()
    l.push("x\\{n}")
    return l
}

func first = (int n, out int) {
    const req = next(n) !! return -1
    return req.path.length
}

func count = (int n, out int) {
    const l = names(n) !! return 0
    return l.length
}

var chars = 0
var skipped = 0
var i = 0
while i < 8; i += 1 {
    if i == 2 {
        const r = next(i) !! continue
        skipped += r.path.length
        continue
    }
    const req = next(i) !! break
    chars += req.path.length
}
Console.write_line("\\{chars} \\{skipped} \\{first(1)} \\{first(7)} \\{first(9)} \\{count(2)} \\{count(0)}")
`,
		"early_exit_owned_payload",
		"12 3 3 -1 -1 1 0\n",
		{ js: true },
	);
});

function messages(body: string): string[] {
	return compile_module(`
func count = (int id, out int?) {
    if id == 1 {
        return 7
    }
    return null
}

func take = (int x, out int) {
    return x
}

${body}

pub func main = () {
    Console.write_line("\\{run(1)}")
}
`).map((e) => e.message);
}

describe("early-exit coalesce errors", () => {
	test("after another call in the statement", () => {
		expect(
			messages(`func run = (int id, out int) {
    return take(take(1) + (count(id) ?? return 0))
}`),
		).toContain(
			"'?? return' can't be hoisted here (another call in the statement runs before it) — bind it first: 'const v = x ?? return'",
		);
	});

	test("in a conditionally evaluated position", () => {
		expect(
			messages(`func run = (int id, out int) {
    const ok = id > 0 && (count(id) ?? return 0) > 1
    return 1
}`),
		).toContain(
			"'?? return' can't be hoisted here (it is evaluated only conditionally) — bind it first: 'const v = x ?? return'",
		);
	});

	test("in a loop header", () => {
		expect(
			messages(`func run = (int id, out int) {
    var n = 0
    while n < (count(id) ?? return 0) {
        n += 1
    }
    return n
}`),
		).toContain(
			"'?? return' can't be hoisted here (a loop header runs per iteration) — bind it first: 'const v = x ?? return'",
		);
	});

	test("?? needs a nullable left", () => {
		expect(
			messages(`func run = (int id, out int) {
    const v = id ?? return 0
    return v
}`),
		).toEqual(["'??' needs a nullable left — 'int' is not nullable; the exit could never run"]);
	});

	test("!! needs a result left", () => {
		expect(
			messages(`func run = (int id, out int) {
    const v = count(id) !! return 0
    return v
}`),
		).toEqual(["'!!' coalesces results — use '??' for a nullable ('int?')"]);
	});

	test("the exit's return value is type-checked", () => {
		expect(
			messages(`func run = (int id, out int) {
    const v = count(id) ?? return "no"
    return v
}`),
		).toContain("Type mismatch in return: string (expected int)");
	});

	test("break needs a loop", () => {
		expect(
			messages(`func run = (int id, out int) {
    const v = count(id) ?? break
    return v
}`),
		).toContain("Break must be inside a for or while loop");
	});
});

describe("initializer_early_exit", () => {
	// aarch64 registers a binding for scope-exit cleanup before it builds the
	// initializer, so a `return`, `break` or `continue` inside that initializer
	// (an arm of the binding's own match/if/switch) reclaimed the still-empty slot:
	// the audit reported stale frees. The exit now skips a binding in flight.
	test("an exit from a binding's own initializer leaves the binding alone", async () => {
		const input = `import System

error FetchError {
	case notfound
}

mv struct Page {
	pub mv string body
}

mv enum Shape {
	case named(string name)
	case dot
}

func fetch = (string url, out Page ! FetchError) {
	if url == "" {
		return .notfound
	}
	return Page("content:" + url)
}

func s_str = (string a, out int) {
	const s = if a == "" {
		return -1
	} else {
		let a + "!"
	}
	return s.length
}

func s_enum = (string a, out int) {
	const sh = switch {
		case a == "" {
			return -1
		}
		case _ -> Shape.named(a + "?")
	}
	match sh {
		case .named(nm) -> Console.write(nm)
		case .dot -> Console.write(".")
	}
	return 1
}

func s_loop = (out int) {
	var total = 0
	for i of 0 .. 4 {
		const p = match fetch(if i == 2 -> "" else -> "x") {
			case .ok(pg) -> pg
			case .fail(e) {
				break
			}
		}
		total += p.body.length
	}
	return total
}

func s_cont = (out int) {
	var total = 0
	for i of 0 .. 4 {
		const p = try fetch(if i == 2 -> "" else -> "x") catch {
			case .notfound {
				continue
			}
		}
		total += p.body.length
	}
	return total
}

pub func main = () {
	Console.write("\\{s_str("")} \\{s_str("ab")} ")
	Console.write("\\{s_enum("")} \\{s_enum("q")} ")
	Console.write_line("\\{s_loop()} \\{s_cont()}")
}
`;
		await build_and_check_output(input, "initializer_early_exit", "-1 3 q?-1 1 18 27\n", true, {
			js: true,
		});
	});
});
