import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_program from "./parse_with_imports";

// Compiler bugs found while adding System.Process and building the Machine
// shell (FOLLOWUP.md), each reduced to a small program.

describe("constructors", () => {
	test("overloads with array parameters resolve", async () => {
		const input = `
mv struct Cmd {
	mv name = ""
	var n = 0

	func #init = (ref self, string name, Array<string> args) {
		self.name = name.copy()
		self.n = args.length
	}

	func #init = (ref self, string name, int[] nums) {
		self.name = name.copy()
		self.n = 100 + nums.length * 10 + nums.at_or(2, 0)
	}

	func #init = (ref self, string name) {
		self.name = name.copy()
	}
}

const a = Cmd("x", ["a", "b"])
const b = Cmd("y")
const c = Cmd("z", [1, 2, 3])
Console.write("\\{a.name} \\{a.n} \\{b.name} \\{b.n} \\{c.name} \\{c.n}")
`;
		await build_and_check_output(input, "ctor_overload_arrays", "x 2 y 0 z 133", false, {
			js: true,
		});
	});

	test("reassigning from a constructor with an array argument", async () => {
		const input = `
mv struct Cmd {
	mv args = List<string>()
	var k = 0

	func #init = (ref self, Array<string> args, int k) {
		for a of args {
			self.args.push(a.copy())
		}
		self.k = k
	}
}

var c = Cmd(["a"], 3)
c = Cmd(["q", "r"], 7)
Console.write("\\{c.args.length} \\{c.args.at_or(0, "?")} \\{c.k}")
`;
		await build_and_check_output(input, "ctor_reassign_array", "2 q 7", false, { js: true });
	});
});

describe("match on a string", () => {
	test("string literal patterns", async () => {
		const input = `
func kind = (string name, out string) {
	return match name {
		case "pwd", "cd" -> "builtin"
		case "ls" -> "list"
		case _ -> "other"
	}
}

const name = "pwd".copy()
const r = match name {
	case "pwd" -> "ok"
	case _ -> "failed"
}
match "ls".copy() {
	case "cd" -> Console.write("cd ")
	case "ls" -> Console.write("ls ")
}
Console.write("\\{r} \\{kind("cd")} \\{kind("ls")} \\{kind("x".copy())}")
`;
		await build_and_check_output(
			input,
			"match_string_literals",
			"ls ok builtin list other",
			false,
			{
				js: true,
			},
		);
	});
});

describe("List.at_or_null", () => {
	test("elements that own strings", async () => {
		const input = `
mv struct Word {
	mv text = ""
	var is_op = false
}

struct Pt {
	var int x
}

var words = List<Word>()
var w = Word()
w.text = "hello".copy()
words.push(mv w)
var i = 0
while i < 3; i += 1 {
	const found = words.at_or_null(i)
	if found != null {
		Console.write(found.text)
	}
	if found == null {
		Console.write(" none")
	}
}
var pts = List<Pt>()
pts.push(Pt(3))
const q = pts.at_or_null(7)
if q == null {
	Console.write(" none2")
}
`;
		await build_and_check_output(input, "at_or_null_owning", "hello none none none2", false, {
			js: true,
		});
	});
});

test("a function returning string[]", async () => {
	const input = `
func layout_dirs = (out string[]) {
	return ["/bin", "/etc"]
}

const d = layout_dirs()
for s of d {
	Console.write(s)
}
Console.write(" \\{d.length}")
`;
	await build_and_check_output(input, "return_string_array", "/bin/etc 2", false, { js: true });
});

test("postfix ! propagation", async () => {
	const input = `
error ParseError {
	case empty
	case bad(int at)
}

error IoError {
	case missing
}

func parse = (string s, out int ! ParseError) {
	if s.length == 0 {
		return ParseError.empty
	}
	if s == "x" {
		return ParseError.bad(3)
	}
	return s.length
}

func twice = (string s, out int ! ParseError) {
	const n = parse(s)!
	return n * 2
}

func check = (string s, out ! ParseError) {
	var _ = parse(s)!
}

func load = (string s, out int ! ParseError, IoError) {
	if s == "?" {
		return IoError.missing
	}
	return parse(s)! + 1
}

func show = (int ! ParseError r, out string) {
	return match r {
		case .ok(v) -> "ok \\{v}"
		case .fail(e) -> "fail"
	}
}

Console.write("\\{show(twice("abc"))} \\{show(twice(""))} ")
match check("") {
	case .ok -> Console.write("ok ")
	case .fail(e) -> Console.write("checkfail ")
}
match load("x") {
	case .ok(v) -> Console.write("ok \\{v}")
	case .fail(e) {
		match e {
			case .ParseError(pe) -> Console.write("parse")
			case .IoError(ie) -> Console.write("io")
		}
	}
}
match load("ab") {
	case .ok(v) -> Console.write(" ok \\{v}")
	case .fail(e) -> Console.write(" fail")
}
`;
	await build_and_check_output(
		input,
		"postfix_propagate",
		"ok 6 fail checkfail parse ok 3",
		false,
		{
			js: true,
		},
	);
});

test("a copy of a string parameter in an array literal", async () => {
	const input = `
func arr = (string command, out int) {
	const a = ["-c", command.copy()]
	return a.length
}

const s = "echo".copy()
Console.write("\\{arr(s)} \\{s}")
`;
	await build_and_check_output(input, "array_literal_mv_param", "2 echo", false, { js: true });
});

// aarch64: the range loop's bound lived in a caller-saved register the loop
// body's inlined call (StringBuilder's grow → realloc) clobbered.
test("a range loop bound survives a call in the body", async () => {
	const input = `
func tail = (List<string> lines, ref StringBuilder output {}, int count, out int) {
	var start = 0
	const len = lines.length
	if len > count {
		start = len - count
	}
	for n of start .. len {
		output.append_string_view(lines.at_or(n, ""))
		output.append('\\n')
	}
	return 0
}

var l = List<string>()
l.push("a".copy())
l.push("b".copy())
l.push("c".copy())
var res = StringBuilder()
var _ = tail(l, ref res, 2)
Console.write(res.to_string())
`;
	await build_and_check_output(input, "range_bound_across_call", "b\nc\n", false, { js: true });
});

test("a scalar ref parameter gets no field-set advice", () => {
	const parsed = parse_program(`
func flip = (ref bool in_word) {
	in_word = !in_word
}
var b = false
flip(ref b)
Console.write("\\{b}")
`);
	expect(parsed.errors).toEqual([]);
	expect(parsed.warnings.map((w) => w.message)).toEqual([]);
});

// C: a List's slab teardown called `<T>_destroy`, which for a struct with a
// user `#destroy` is that body alone, so the element's fields leaked.
test("list elements with a user #destroy free their fields", async () => {
	const input = `
mv struct Res {
	mv name = ""

	func #destroy = (self) {
		Console.write("d")
	}
}

var l = List<Res>()
var r = Res()
r.name = "one".copy()
l.push(mv r)
Console.write("\\{l.length}")
`;
	await build_and_check_output(input, "list_user_destroy_fields", "1d");
});

// aarch64: `bl b1` read the callee as the register b1.
test("functions named like registers", async () => {
	const input = `
func b1 = (out int) {
	return 1
}

func x2 = (int a, out int) {
	return a + 2
}

Console.write("\\{b1()} \\{x2(3)}")
`;
	await build_and_check_output(input, "register_named_functions", "1 5", false, { js: true });
});

// JS: the constructor factory took every field in order, so `Pt(3)` set the
// defaulted `x` instead of the required `y`.
test("positional constructor arguments skip defaulted fields", async () => {
	const input = `
struct Pt {
	var x = 0
	var int y
}

const p = Pt(3)
Console.write("\\{p.x} \\{p.y}")
`;
	await build_and_check_output(input, "ctor_skips_defaults", "0 3", false, { js: true });
});

test("a copy of a string parameter into a mv string parameter", async () => {
	const input = `
func sink = (mv string s, out int) {
	return s.length
}

func pass = (string s, out int) {
	return sink(s.copy())
}

const p = "ls".copy()
Console.write("\\{pass(p)} \\{p}")
`;
	await build_and_check_output(input, "mv_param_into_mv_param", "2 ls", false, { js: true });
});

// `const f = one` typed the binding as a bare `func`: calls through it
// returned `func` (C called an undeclared `func_to_string`) and `g(2, 3)`
// was "too many parameters". It now takes the function's signature, as the
// annotated `func (out int) f = one` does.
test("an inferred binding of a named function", async () => {
	const input = `
func one = (out int) {
	return 1
}

func add = (int a, int b, out int) {
	return a + b
}

func twice = (func (out int) f, out int) {
	return f() + f()
}

const f = one
const g = add
const v = f()
Console.write("\\{v} \\{f()} \\{g(2, 3)} \\{twice(f)}")
`;
	await build_and_check_output(input, "inferred_func_binding", "1 1 5 2", false, { js: true });
});

// JS: a func binding's stamped type is its return type, so `h = two`
// int-wrapped the function (`BigInt.asIntN(64, two)`) and threw.
test("reassigning a func binding to another function", async () => {
	const input = `
func one = (out int) {
	return 1
}

func two = (out int) {
	return 2
}

var func (out int) h = one
var k = one
h = two
k = two
Console.write("\\{h()} \\{k()}")
`;
	await build_and_check_output(input, "func_binding_reassign", "2 2", false, { js: true });
});
