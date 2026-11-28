import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

// Early-exit narrowing: `const v = x ?? return` / `const v = r !! return`
// (plus `break` / `continue`) bind the value or leave the scope.

describe("early-exit coalesce", () => {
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
	test("only a binding's whole initializer", () => {
		expect(
			messages(`func run = (int id, out int) {
    return take(count(id) ?? return 0)
}`),
		).toContain(
			"'?? return' must be a binding's whole initializer — write 'const v = x ?? return'",
		);
	});

	test("an assignment is not a binding", () => {
		expect(
			messages(`func run = (int id, out int) {
    var x = 0
    x = count(id) ?? return 0
    return x
}`),
		).toContain(
			"'?? return' must be a binding's whole initializer — write 'const v = x ?? return'",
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
