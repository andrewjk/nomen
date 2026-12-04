import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

describe("named arguments", () => {
	test("named arguments fill parameters by name and skip defaults", async () => {
		const input = `import System

func describe = (string name, int count = 1, string unit = "item", out string) {
	return "\\{name}: \\{count} \\{unit}"
}

struct Box {
	var int width = 1
	var int height = 1

	func area = (self, int scale = 1, int extra = 0, out int) {
		return self.width * self.height * scale + extra
	}
}

pub func main = () {
	Console.write_line(describe("a"))
	Console.write_line(describe("b", unit = "box"))
	Console.write_line(describe(unit = "crate", name = "c", count = 3))
	const b = Box()
	Console.write_line("\\{b.area(extra = 5)}")
	Console.write_line("\\{b.area(2, extra = 1)}")
}
`;
		await build_and_check_output(
			input,
			"named_args_basic",
			"a: 1 item\nb: 1 box\nc: 3 crate\n6\n3\n",
			true,
			{ js: true },
		);
	});

	test("constructors, ref arguments, generics and overloads take names", async () => {
		const input = `import System

struct Span {
	var int lo
	var int hi
}

mv struct Label {
	mv string text = ""
	var int count = 0

	#init = (ref self, int n) {
		self.text = "n"
		self.count = n
	}

	#init = (ref self, string prefix, int n = 1) {
		self.text = prefix.copy()
		self.count = n
	}
}

func bump = (ref int n, int by = 1) {
	n = n + by
}

func pick<T> = (T a, T b, bool first = true, out T) {
	if first {
		return a
	}
	return b
}

pub func main = () {
	const s = Span(hi = 5, lo = 1)
	Console.write_line("\\{s.lo}..\\{s.hi}")
	var x = 10
	bump(by = 3, n = ref x)
	bump(n = ref x)
	Console.write_line("\\{x}")
	Console.write_line("\\{pick(b = 2, a = 1)} \\{pick(1, 2, first = false)}")
	const p = Label(n = 4, prefix = "p")
	const q = Label(prefix = "q")
	const r = Label(7)
	Console.write_line("\\{p.text}\\{p.count} \\{q.text}\\{q.count} \\{r.text}\\{r.count}")
}
`;
		await build_and_check_output(input, "named_args_calls", "1..5\n14\n1 2\np4 q1 n7\n", true, {
			js: true,
		});
	});

	const errors_of = (body: string): string[] =>
		compile_module(`
func describe = (string name, int count = 1, out string) {
	return name
}

pub func main = () {
${body}
}
`).map((e) => e.message);

	test("an unknown name is an error", () => {
		expect(errors_of(`\tconst _ = describe("a", size = 2)`)).toContain(
			"Unknown parameter 'size' for function: describe",
		);
	});

	test("naming a parameter twice is an error", () => {
		expect(errors_of(`\tconst _ = describe("a", name = "b")`)).toContain(
			"Parameter 'name' is given more than once",
		);
	});

	test("a positional argument after a named one is an error", () => {
		expect(errors_of(`\tconst _ = describe(count = 2, "a")`)).toContain(
			"A positional argument can't follow a named one in a call to: describe",
		);
	});

	test("a required parameter left out is an error", () => {
		expect(errors_of(`\tconst _ = describe(count = 2)`)).toContain(
			"Missing argument for parameter 'name' of function: describe",
		);
	});

	test("a function value takes its arguments by position", () => {
		expect(errors_of(`\tvar func (int, out int) f = (x) => x * 2\n\tconst _ = f(n = 1)`)).toContain(
			"Named arguments need a direct call — 'f' is a function value",
		);
	});
});

describe("nursery options", () => {
	test("options are named with '='", () => {
		expect(
			compile_module(`
pub func main = () {
	async(timeout = 500, mode = race) {
	}
	async pool = Nursery(mode = all) {
	}
}
`),
		).toEqual([]);
	});

	test("the old ':' spelling points at '='", () => {
		expect(compile_module(`async(timeout: 500) {\n}\n`).map((e) => e.message)).toContain(
			"Name a nursery option with '=': 'timeout = …'",
		);
	});

	test("an unknown option or mode is an error", () => {
		const messages = compile_module(`async(limit = 5, mode = fast) {\n}\n`).map((e) => e.message);
		expect(messages).toContain(
			"Unknown nursery option 'limit' (the options are 'timeout' and 'mode')",
		);
		expect(messages).toContain("A nursery's mode is 'all' or 'race'");
	});
});
