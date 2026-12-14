import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import build_and_check_output from "./build_and_check_output.ts";
import check_output from "./check_output.ts";
import parse_with_imports from "./parse_with_imports.ts";

describe("mv value struct copy()", () => {
	test("copy is independent — writes to the copy don't escape", async () => {
		await build_and_check_output(
			`
mv struct Info { mv string name = ""  var int n = 0 }
var Info a = Info()
a.name = "x"
var Info b = a.copy()
b.name = "y"
b.n = 2
Console.write_line(a.name)
Console.write_line(b.name)
Console.write_line(a.n.to_string())
Console.write_line(b.n.to_string())
`,
			"copy_independent",
			"x\ny\n0\n2\n",
		);
	});

	test("ref argument: callee writes DO escape", async () => {
		// The in-place write strdups into the caller's storage and records in
		// the callee scope, whose exit drops the record — the documented
		// ref-param leak (bounded per write), so audit is off. The assertion
		// is about WRITE-THROUGH visibility, which pass-by-value must not
		// have.
		const input = `
mv struct Info { mv string name = "" }
func mutate = (ref Info p) {
	p.name = "changed"
}
var Info a = Info()
a.name = "original"
mutate(ref a)
Console.write_line(a.name)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "c", audit: false });
		await check_output("pbv_ref_write_through", result, "changed\n", {
			audit: false,
			arch: "c",
		});
	});

	test("copy argument is legal and equals the plain by-value form", async () => {
		await build_and_check_output(
			`
mv struct Info { mv string name = "" }
func show = (Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "kept"
show(a.copy())
Console.write_line(a.name)
`,
			"pbv_copy_arg",
			"kept\nkept\n",
		);
	});
});

describe("pass-by-value ownership table", () => {
	test("mv keyword pairing rules are kept for pbv params", () => {
		// The ref/mv keyword pairing rules survive pass-by-value: a `mv`
		// keyword on a non-mv parameter is rejected (a pbv struct's byte
		// copy is sound, so transfer semantics are unnecessary), and the
		// stray keyword still invalidates the source.
		const input = `
mv struct Info { mv string name = "" }
func take = (Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "moved-in"
take(mv a)
Console.write_line(a.name)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([
			expect.objectContaining({ message: expect.stringContaining("Unexpected 'mv' keyword") }),
		]);
	});

	test("fresh values (construction, call results) pass copy-free", async () => {
		await build_and_check_output(
			`
mv struct Info { mv string name = "" }
func make = (string s, out Info) {
	var i = Info()
	i.name = s + "!"
	return i
}
func show = (Info p) {
	Console.write_line("got: " + p.name)
}
show(Info())
show(make("built"))
`,
			"pbv_fresh_args",
			"got: \ngot: built!\n",
		);
	});
});

describe("mv transfer of mv value structs", () => {
	test("transfer: callee owns and frees the strings, no copy at the boundary", async () => {
		await build_and_check_output(
			`
mv struct Info { mv string name = "" }
func consume = (mv Info p) {
	p.name = "consumed"
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "mine"
consume(mv a)
Console.write_line("done")
`,
			"pbv_move_transfer",
			"consumed\ndone\n",
		);
	});

	test("transfer param requires the mv keyword for owned variables", () => {
		const input = `
mv struct Info { mv string name = "" }
func consume = (mv Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "mine"
consume(a)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([
			expect.objectContaining({
				message: expect.stringContaining("Missing 'mv' keyword for mv parameter 'p'"),
			}),
		]);
	});

	test("an owned array into a mv Array<T> parameter requires the mv keyword", () => {
		// The callee frees the buffer and so does the caller's scope exit: a
		// bare argument was a double free.
		const input = `
func keep = (mv Array<int> xs, out int) {
	return xs.length
}
var Array<int> v = [1, 2]
const c = Array<int>.with(0, 4)
Console.write_line("\\{keep(v)} \\{keep(c)}")
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([
			expect.objectContaining({
				message: expect.stringContaining("pass 'mv v' to move the array in, or 'v.copy()'"),
			}),
			expect.objectContaining({
				message: expect.stringContaining("pass 'mv c' to move the array in, or 'c.copy()'"),
			}),
		]);
	});

	test("mv Array<T> arguments: moved, copied, fresh or fixed-size", async () => {
		await build_and_check_output(
			`
func keep = (mv Array<int> xs, out int) {
	return xs.length
}
func make = (out Array<int>) {
	return [4, 5, 6]
}
var Array<int> v = [1, 2]
const c = Array<int>.with(0, 4)
const Array<int> t = [7, 8, 9]
const fixed = [1, 2, 3, 4, 5]
Console.write_line("\\{keep(mv v)} \\{keep(mv c)} \\{keep(t.copy())} \\{keep([1])} \\{keep(make())} \\{keep(fixed)} \\{fixed.length} \\{t.length}")
`,
			"mv_array_param_arguments",
			"2 4 3 1 3 5 5 3\n",
			false,
			{ js: true },
		);
	});

	test("transferred source is invalidated", () => {
		const input = `
mv struct Info { mv string name = "" }
func consume = (mv Info p) {
	Console.write_line(p.name)
}
var Info a = Info()
a.name = "mine"
consume(mv a)
Console.write_line(a.name)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((e) => e.message.includes("used after mv"))).toBe(true);
	});

	test("moving a pbv struct out of a field requires swap", () => {
		const input = `
mv struct Info { mv string name = "" }
struct Holder { mv Info info = Info() }
func consume = (mv Info p) {
	Console.write_line(p.name)
}
var Holder h = Holder()
h.info.name = "inner"
consume(mv h.info)
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors.some((e) => e.message.includes("use 'mv ... swap <replacement>'"))).toBe(
			true,
		);
	});
});

describe("copy_synthesis", () => {
	describe("copy() synthesis coverage", () => {
		test("mono struct copy is independent and leak-free", async () => {
			await build_and_check_output(
				`
mv struct Box<T> { var T value }
var Box<string> b = Box<string>("x")
var Box<string> c = b.copy()
c.value = "y"
Console.write_line(b.value)
Console.write_line(c.value)
`,
				"copy_mono_struct",
				"x\ny\n",
			);
		});

		test("struct with a required (non-defaulted) string field gets copy()", async () => {
			await build_and_check_output(
				`
mv struct Info { mv string name }
var Info a = Info("n")
var Info b = a.copy()
b.name = "m"
Console.write_line(a.name)
Console.write_line(b.name)
`,
				"copy_required_field",
				"n\nm\n",
			);
		});
	});
});
