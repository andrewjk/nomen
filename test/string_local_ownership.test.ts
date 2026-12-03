import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// String-slot bugs the HttpServer library work turned up on aarch64.

test("a static method returning a match of string literals keeps the length", async () => {
	// The `return match` join slot was sized from function_return_type, which
	// a struct method's body builds without — an 8-byte slot took the arms'
	// (ptr, len) pair, and the length half landed in the next slot over.
	const input = `
import System

struct Codes {
	var x = 0

	pub func name = (int code, out string) {
		return match code {
			case 200 -> "OK"
			case 201 -> "Created"
			case _ -> ""
		}
	}
}

pub func main = () {
	const a = Codes.name(201)
	const b = Codes.name(999)
	Console.write_line("[\\{a}] \\{a.length} [\\{b}] \\{b.length}")
}
`;
	await build_and_check_output(input, "static_method_string_match", "[Created] 7 [] 0\n", true, {
		audit: true,
	});
});

test("a literal local a branch reassigns from a method call is freed only when owned", async () => {
	// `b = other.substring(...)` on one branch: the force-heap scan missed
	// the method call (its result type sits on the call node), so `b` kept
	// its rodata initializer and the scope-exit free reclaimed it on the
	// path that skipped the branch — an abort on aarch64.
	const input = `
import System

mv struct One {
	pub var mv string b
}

func show = (bool c, string other) {
	var b = ""
	if c {
		b = other.substring(0, 2)
	}
	Console.write_line("[\\{b}]")
}

func make = (bool c, string other, out One) {
	var b = ""
	if c {
		b = other.substring(0, 2)
	}
	return One(mv b)
}

pub func main = () {
	show(false, "abc")
	show(true, "abc")
	const x = make(false, "abc")
	const y = make(true, "abc")
	Console.write_line("[\\{x.b}][\\{y.b}]")
}
`;
	await build_and_check_output(
		input,
		"branch_reassigned_literal_local",
		"[]\n[ab]\n[][ab]\n",
		true,
		{ audit: true },
	);
});

test("two functions with a same-named literal local each get their own owns-flag", async () => {
	// The string owns-flags were name-keyed and never reset per function: the
	// second function's \`b\` reused the first one's frame offset — never
	// zeroed there, and outside its smaller frame (over the saved x29/x30).
	const input = `
import System

mv struct Pair {
	pub var mv string a
	pub var mv string b
}

func first = (out Pair) {
	var a = "x"
	var b = ""
	var c = "padding"
	var d = "more padding"
	Console.write_line("\\{c}\\{d}")
	return Pair(mv a, mv b)
}

func second = (bool split, out Pair) {
	var b = ""
	if split {
		b = "abc".substring(0, 2)
	}
	return Pair("k", mv b)
}

pub func main = () {
	const p = first()
	const q = second(false)
	const r = second(true)
	Console.write_line("[\\{p.a}][\\{q.b}][\\{r.b}]")
}
`;
	await build_and_check_output(
		input,
		"owns_flag_per_function",
		"paddingmore padding\n[x][][ab]\n",
		true,
		{ audit: true },
	);
});

test("a string operator expression used as a method receiver is freed", async () => {
	// The C backend freed call receivers (`make().to_lowercase()`) but not
	// operator ones: `(name ?? "")` and `(a + b)` each build a fresh string
	// that nobody freed after the method consumed it.
	const input = `
import System

func find = (string name, out string?) {
	if name == "a" {
		return "Close".copy()
	}
	return null
}

pub func main = () {
	const x = "ab"
	const y = "CD"
	const string? name = "Named"
	const a = (find("a") ?? "").to_lowercase()
	const b = (find("b") ?? "").to_lowercase()
	const c = (x + y).to_lowercase()
	const d = (name ?? "none").to_uppercase()
	const e = (find("a") ?? "").contains("los")
	Console.write_line("\\{a}|\\{b}|\\{c}|\\{d}|\\{e}")
}
`;
	await build_and_check_output(
		input,
		"string_operator_receiver",
		"close||abcd|NAMED|true\n",
		true,
		{ audit: true },
	);
});
