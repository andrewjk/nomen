import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_program } from "./parse_with_imports";

/**
 * `ref out T` (SPEC, "Returned Ownership"): the return slot says who owns the
 * result, and callers read only the signature. A `ref out` result is a borrow
 * of the receiver (or a parameter); a plain `out T` is always owned.
 */

const SHELF = (methods: string, main = "") => `import System
mv struct Shelf {
	mv titles = List<string>()
${methods}
}

pub func main = () {
${main}
}
`;

function apply(
	source: string,
	offset_fix: {
		insert_offset?: number;
		insert_text?: string;
		replace_start?: number;
		replace_end?: number;
		replace_text?: string;
	},
): string {
	if (offset_fix.insert_offset !== undefined) {
		return (
			source.slice(0, offset_fix.insert_offset) +
			offset_fix.insert_text +
			source.slice(offset_fix.insert_offset)
		);
	}
	return (
		source.slice(0, offset_fix.replace_start!) +
		offset_fix.replace_text +
		source.slice(offset_fix.replace_end!)
	);
}

function signature_of(source: string, name: string): string | undefined {
	return source
		.split("\n")
		.find((l) => l.includes(`func ${name} =`))
		?.trim();
}

describe("ref out body check", () => {
	test("lending an element of self checks cleanly", () => {
		const parsed = parse_program(
			SHELF(`	func first = (self, ref out string) {
		return self.titles.at_or(0, "none")
	}`),
		);
		expect(parsed.errors).toEqual([]);
	});

	test("returning a new value is an error, and the fix drops ref", () => {
		const source = SHELF(`	func joined = (self, ref out string) {
		return self.titles.at_or(0, "") + "!"
	}`);
		const parsed = parse_program(source);
		const diag = parsed.errors.find((e) => e.message.includes("declared 'ref out'"));
		expect(diag?.message).toBe(
			"'joined' is declared 'ref out' but returns a new value here, which nothing would free --> return a borrow of 'self' or a parameter, or declare 'out string' to hand the value over",
		);
		expect(diag?.quick_fix?.title).toBe("Declare `out string`");
		const edited = apply(source, diag!.quick_fix!);
		expect(signature_of(edited, "joined")).toBe("func joined = (self, out string) {");
		expect(parse_program(edited).errors).toEqual([]);
	});
});

describe("missing ref out warning", () => {
	test("forwarding a ref out call through plain out warns, and the fix adds ref", () => {
		const source = SHELF(`	func first = (self, out string) {
		return self.titles.at_or(0, "none")
	}`);
		const parsed = parse_program(source);
		expect(parsed.errors).toEqual([]);
		const warning = parsed.warnings.find((w) => w.message.includes("borrowed element as a copy"));
		expect(warning?.message).toBe(
			"'first' returns a borrowed element as a copy --> declare 'ref out string' to lend it instead",
		);
		const edited = apply(source, warning!.quick_fix!);
		expect(signature_of(edited, "first")).toBe("func first = (self, ref out string) {");
		const reparsed = parse_program(edited);
		expect(reparsed.errors).toEqual([]);
		expect(reparsed.warnings.filter((w) => w.message.includes("as a copy"))).toEqual([]);
	});

	test("a plain out that builds a value does not warn", () => {
		const parsed = parse_program(
			SHELF(`	func shout = (self, out string) {
		return self.titles.at_or(0, "") + "!"
	}`),
		);
		expect(parsed.warnings.filter((w) => w.message.includes("as a copy"))).toEqual([]);
	});
});

describe("ref out at run time", () => {
	test("a ref out result held past a mutation of its owner is an error", () => {
		const parsed = parse_program(
			SHELF(
				`	func first = (self, ref out string) {
		return self.titles.at_or(0, "none")
	}`,
				`	var s = Shelf()
	s.titles.push("a")
	const f = s.first()
	s.titles.push("b")
	Console.write_line(f)`,
			),
		);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Borrow 'f' was invalidated by a mutation of its owner of 's'; re-fetch it after the mutation",
		]);
	});

	test("lending and copying both run without leaks or double frees", async () => {
		await build_and_check_output(
			SHELF(
				`	func first = (self, ref out string) {
		return self.titles.at_or(0, "none")
	}

	func label = (self, out string) {
		return self.titles.at_or(0, "none")
	}`,
				`	var s = Shelf()
	s.titles.push("a".copy())
	const f = s.first()
	const l = s.label()
	Console.write_line("\\{f} \\{l} \\{s.first()} \\{s.label()}")`,
			),
			"ref_out_run",
			"a a a a",
			true,
		);
	});
});

/**
 * `at_or` lends its fallback, so a temporary fallback (`a + "back"`) must not
 * outlive the scope it was made in. Each program reads a later allocation
 * after the scope ends, so a dangling borrow shows as wrong output or an
 * audit stale free.
 */
describe("ref out lending a temporary argument", () => {
	const FILLER = `	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{s} \\{filler.length}")`;

	const runs: [string, string, string][] = [
		[
			"an owning variable assigned in an inner block takes a copy",
			`	var xs = List<string>()
	var s = "init".copy()
	const a = "fall".copy()
	if xs.length == 0 {
		s = xs.at_or(5, a + "back")
	}
${FILLER}`,
			"fallback 16",
		],
		[
			"an owning variable assigned in a loop takes a copy each iteration",
			`	var xs = List<string>()
	var s = "init".copy()
	for i of 0..3 {
		s = xs.at_or(5, "v\\{i}")
	}
${FILLER}`,
			"v2 16",
		],
		[
			"a temporary bound in its own scope lives as long as the binding",
			`	var xs = List<string>()
	const a = "fall".copy()
	const s = xs.at_or(5, a + "back")
${FILLER}`,
			"fallback 16",
		],
		[
			"a field store takes a copy",
			`	var xs = List<string>()
	var h = Holder()
	const a = "fall".copy()
	if xs.length == 0 {
		h.name = xs.at_or(5, a + "back")
	}
	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{h.name} \\{filler.length}")`,
			"fallback 16",
		],
	];

	runs.forEach(([name, body, expected], i) => {
		test(name, async () => {
			const source = `import System
mv struct Holder {
	mv name = "n".copy()
}

pub func main = () {
${body}
}
`;
			await build_and_check_output(source, `ref_out_temp_${i}`, expected, true);
		});
	});

	test("a borrowing variable re-pointed at a temporary from an inner block is an error", () => {
		const parsed = parse_program(`import System
pub func main = () {
	var xs = List<string>()
	xs.push("x0".copy())
	var s = xs.at_or(0, "none")
	const a = "fall".copy()
	if xs.length == 1 {
		s = xs.at_or(5, a + "back")
	}
	Console.write_line(s)
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'s' would borrow a temporary that is freed at the end of this block --> '.copy()' the value",
		]);
	});

	test("a borrowing variable re-pointed at a temporary receiver's element is an error", () => {
		const parsed = parse_program(`import System
func make_list = (mv out List<string>) {
	var l = List<string>()
	l.push("m0".copy())
	return mv l
}

pub func main = () {
	var xs = List<string>()
	xs.push("x0".copy())
	var s = xs.at_or(0, "none")
	for i of 0..2 {
		s = make_list().at_or(i, "none")
	}
	Console.write_line(s)
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'s' would borrow a temporary that is freed at the end of this block --> '.copy()' the value",
		]);
	});

	test("an element of a temporary receiver bound in its own scope runs cleanly", async () => {
		await build_and_check_output(
			`import System
func make_list = (mv out List<string>) {
	var l = List<string>()
	l.push("m0".copy())
	return mv l
}

pub func main = () {
	const s = make_list().at_or(0, "none")
	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{s} \\{filler.length}")
}
`,
			"ref_out_temp_recv",
			"m0 16",
			true,
		);
	});

	test("the borrowing variable's copy runs cleanly", async () => {
		await build_and_check_output(
			`import System
pub func main = () {
	var xs = List<string>()
	xs.push("x0".copy())
	var s = xs.at_or(0, "none").copy()
	const a = "fall".copy()
	if xs.length == 1 {
		s = xs.at_or(5, a + "back").copy()
	}
	const filler = "zzzzzzzz".copy() + "zzzzzzzz"
	Console.write_line("\\{s} \\{filler.length}")
}
`,
			"ref_out_temp_copy",
			"fallback 16",
			true,
		);
	});

	test("a ref out body passing a temporary argument through is an error", () => {
		const parsed = parse_program(
			SHELF(`	mv name = "shelf".copy()

	func first = (self, ref out string) {
		return self.titles.at_or(0, self.name + "!")
	}`),
		);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"'first' is declared 'ref out' but may lend a temporary argument here, which is freed when 'first' returns --> pass a field or parameter, or declare 'out string' to hand over a copy",
		]);
	});

	test("a user ref out function lending a temporary in an inner block, into an owning variable", async () => {
		await build_and_check_output(
			`import System
func pick = (string a, string b, ref out string) {
	if a.length > b.length {
		return a
	}
	return b
}

pub func main = () {
	var s = "init".copy()
	const x = "ab".copy()
	if x.length > 0 {
		s = pick(x + "cd", "z")
	}
	const filler = "qqqqqqqq".copy() + "qqqqqqqq"
	Console.write_line("\\{s} \\{filler.length}")
}
`,
			"ref_out_temp_user",
			"abcd 16",
			true,
		);
	});
});
