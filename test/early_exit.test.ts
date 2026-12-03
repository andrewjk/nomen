import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

// Early-exit narrowing: `const v = x ?? return` / `const v = r !! return`
// (plus `break` / `continue`) bind the value or leave the scope.

describe("early-exit coalesce", () => {
	test("exits in assignments, arguments and operands hoist", async () => {
		const input = `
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
`;
		await build_and_check_output(
			input,
			"early_exit_nested",
			"10 ann c | - | [ann] 11 11 | - | 20\n",
			false,
			{
				audit: true,
				js: true,
			},
		);
	});

	test("?? and !! exits run on every backend", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "early_exit_coalesce", "12 -1 19 -1 14\none\n", false, {
			js: true,
		});
	});

	test("panic and todo exits narrow like return", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "early_exit_panic", "11 5\n", false, {
			audit: true,
			js: true,
		});
	});

	test("an owning ok payload moves out of the result once", async () => {
		const input = `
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
`;
		await build_and_check_output(input, "early_exit_owned_payload", "12 3 3 -1 -1 1 0\n", false, {
			audit: true,
			js: true,
		});
	});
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
