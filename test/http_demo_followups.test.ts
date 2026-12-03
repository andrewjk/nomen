import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_program from "./parse_with_imports";

// Follow-ups recorded while building demos/http_server, now fixed.

describe("http_server demo follow-ups", () => {
	test("for-of over a fixed-array struct field (twice) on every backend", async () => {
		// aarch64 treated the inline field as a heap buffer: it read each
		// element 8 bytes late and freed the struct's interior after the loop.
		const input = `import System

mv struct Holder {
	var n = 0
	var string[3] items = ["a", "bb", "ccc"]
}

pub func main = () {
	var h = Holder()
	var total = 0
	for s of h.items {
		total += s.length
	}
	for s of h.items {
		total += s.length
	}
	Console.write_line("\\{total} \\{h.items.at(2)}")
}
`;
		await build_and_check_output(input, "for_of_fixed_array_field", "12 ccc\n", true);
	});

	test("for-of over init.args sees the program name and empty unused slots", async () => {
		// The slots past argc were uninitialized stack on both backends.
		const input = `import System

pub func main = (Init init) {
	var i = 0
	var empty = 0
	for s of init.args {
		if i >= init.argc && s.length == 0 {
			empty += 1
		}
		i += 1
	}
	Console.write_line("\\{init.argc} \\{i} \\{empty} \\{init.args.at(0).length > 0}")
}
`;
		await build_and_check_output(input, "init_args_for_of", "1 16 15 true\n", true);
	});

	test("a mv param lent by ref is still destroyed when the function returns", async () => {
		// The consumed scan counted \`ref h\` as an ownership escape, so the
		// teardown was skipped and the value leaked.
		const input = `import System

mv struct Handle {
	pub var id = 0

	pub func #destroy = (self) {
		Console.write_line("destroy \\{self.id}")
	}
}

func bump = (ref Handle h {}) {
	h.id += 1
}

func take = (mv Handle h) {
	bump(ref h)
	Console.write_line("took \\{h.id}")
}

pub func main = () {
	var h = Handle()
	take(mv h)
	Console.write_line("after")
}
`;
		await build_and_check_output(
			input,
			"mv_param_ref_lent_destroyed",
			"took 1\ndestroy 1\nafter\n",
			true,
		);
	});

	test("no '{}' advice for a spawned function's mv parameter", () => {
		// The advice named a compile error: a field set is only allowed on a
		// \`ref\` parameter.
		const parsed = parse_program(`
mv struct Handle {
	pub var id = 0
}

func work = (mv Handle h) {
	Console.write_line("\\{h.id}")
}

pub func main = () {
	async {
		var h = Handle()
		Coroutine(work(mv h)).start()
	}
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([]);
		expect(parsed.warnings.map((e) => e.message).filter((m) => m.includes("declare '{}'"))).toEqual(
			[],
		);
	});
});
