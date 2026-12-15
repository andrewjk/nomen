import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";
import { compile_module } from "./spec/_helpers";

const batch = output_batch("generic_methods");

// Generic methods (`func map<U> = (self, ...)`): each call binds the
// method's own type parameters and specializes a clone onto the struct
// (check_function_call_node's specialize_method).

function messages(source: string): string[] {
	return compile_module(source).map((e) => e.message);
}

describe("generic methods", () => {
	batch.test(
		"methods bind their own type parameters on every backend",
		`
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }

    pub func fold<A> = (self, A start, func (A, T, out A) f, out A) {
        return f(f(start, self.first), self.second)
    }
}

struct Labeler {
    var prefix = 7

    pub func label<V> = (self, V value, func (V, out string) show, out string) {
        return "#\\{self.prefix}" + show(value)
    }

    pub func pick<V> = (self, bool first, V a, V b, out V) {
        if first {
            return a
        }
        return b
    }
}

const p = Pair<int>(3, 4)
const squared = p.map((int x, out int) => x * x)
Console.write_line("\\{squared.first} \\{squared.second}")
const doubled = p.map((int x, out int) => x * 2)
Console.write_line("\\{doubled.first} \\{doubled.second}")
Console.write_line("\\{p.fold(10, (int acc, int x, out int) => acc + x)}")
const words = Pair<string>("n3", "n4")
const joined = words.fold("", (string acc, string w, out string) => acc + w)
Console.write_line(joined)

const l = Labeler()
Console.write_line(l.label(42, (int n, out string) => "\\{n}"))
Console.write_line(l.label(true, (bool b, out string) => "\\{b}"))
Console.write_line("\\{l.pick(true, 1, 2)} \\{l.pick(false, 5, 6)}")
Console.write_line(l.pick<string>(false, "a", "b"))
`,
		"generic_methods",
		"9 16\n6 8\n17\nn3n4\n#742\n#7true\n1 6\nb\n",
		{ js: true },
	);

	test("a written type argument count must match", () => {
		expect(
			messages(`
struct Box2 {
    var n = 0

    pub func same<V> = (self, V v, out V) {
        return v
    }
}

const b = Box2()
const x = b.same<int, int>(1)
`),
		).toContain("'same' takes 1 type argument(s), got 2");
	});
});

describe("generic methods in generic bodies", () => {
	batch.test(
		"a generic method may call another",
		`
mv struct Pair<T> {
    var T first
    var T second

    pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
        return Pair<U>(f(self.first), f(self.second))
    }

    pub func map_twice<U> = (self, func (T, out U) f, out Pair<U>) {
        const once = self.map(f)
        return Pair<U>(once.first, once.second)
    }
}

const p = Pair<int>(5, 6)
const q = p.map_twice((int x, out int) => x + 1)
Console.write_line("\\{q.first} \\{q.second}")
`,
		"generic_methods_nested",
		"6 7\n",
		{ js: true },
	);
});

describe("generic_destructure_clone", () => {
	// Two checker fixes that came out of closing the B1 variadic-pair residual
	// (FOLLOWUP.md), probed with Map's pairs-init shape:
	//
	// 1. clone_node's access_field case dropped the destructuring markers, so a
	//    generic method body cloned per mono turned every `var [a, b] = expr`
	//    binding into a plain field access with the binding's name ("Field not
	//    found: k"). Any destructuring inside a generic struct's method hit this.
	// 2. A variadic parameter registered as const, so a `ref self` method call on
	//    it (`pairs.move(i)`, or any future mutation) failed with "Update to
	//    const: pairs" — the call site packs a fresh array per call, so the
	//    callee owns it and may mutate it.

	function errors_of(input: string): string[] {
		const parsed = parse_with_imports(input);
		return parsed.errors.map((e) => e.message);
	}

	describe("destructuring inside a generic method body", () => {
		test("plain bindings survive the per-mono body clone", () => {
			const input = `
mv struct Holder<TK, TV> {
	var int n = 0
	pub func #init = (ref self, ...[TK, TV] pairs) {
		var i = 0
		while i < pairs.length; i += 1 {
			var [k, v] = pairs.at(i)
			Console.write("\\{k}\\{v}")
			self.n += 1
		}
	}
}
var Holder<string, int> h = Holder<string, int>(["a", 1], ["b", 2])
Console.write_line("\\{h.n}")
`;
			expect(errors_of(input)).toEqual([]);
		});

		test("mv bindings survive the per-mono body clone", () => {
			const input = `
mv struct Holder<TK, TV> {
	var int n = 0
	func take = (ref self, mv TK k) {
		self.n = self.n + 1
	}
	pub func #init = (ref self, ...[TK, TV] pairs) {
		var i = 0
		while i < pairs.length; i += 1 {
			var [mv k, mv v] = pairs.at(i)
			self.take(mv k)
		}
	}
}
var Holder<string, int> h = Holder<string, int>(["a", 1])
Console.write_line("\\{h.n}")
`;
			expect(errors_of(input)).toEqual([]);
		});
	});

	describe("variadic parameters are callee-owned (mutable)", () => {
		test("a ref-self call on a variadic param is accepted", () => {
			const input = `
func f = (...int xs) {
	if xs.length > 0 {
		xs.set(0, 99)
		Console.write("\\{xs.at(0)}")
	}
}
f(1, 2)
`;
			expect(errors_of(input)).toEqual([]);
		});
	});
});

describe("generic_enum_return", () => {
	describe("generic enum return from a generic-struct method", () => {
		batch.test(
			"Option<T> return monomorphizes and runs",
			`
struct Holder<T> {
    var bool has

    pub func try_get = (self, mv T item, out Option<T>) {
        if self.has {
            return Option<T>.some(mv item)
        }
        var Option<T> none = Option<T>.none
        return none
    }
}
var h = Holder<string>(true)
var Option<string> opt = h.try_get("hello")
Console.write_line(match opt {
    case .some(v) -> v
    case .none -> "missing"
})
var empty = Holder<int>(false)
var Option<int> absent = empty.try_get(0)
Console.write_line(match absent {
    case .some(v) -> v.to_string()
    case .none -> "missing"
})
`,
			"generic_enum_return",
			"hello\nmissing",
		);
	});
});

describe("generic_field_layout", () => {
	// A value typed `Pair<string>` / `Pair<bool>` (a call's `out` type, a local
	// constructed from `Pair<T>(...)`) must read and write its fields at the
	// MONO struct's offsets: the bare generic sizes a `T` field as one word,
	// which put a string's second half and a sub-word field in the wrong place
	// on aarch64. Run under --audit on every backend.
	const pair = `
mv struct Pair<T> {
	var T first
	var T second

	pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
		return Pair<U>(f(self.first), f(self.second))
	}

	pub func names = (self, out Pair<string>) {
		return Pair<string>("a\\{self.first}", "b\\{self.second}")
	}
}
`;

	describe("generic struct field layout", () => {
		batch.test(
			"fields of a returned generic struct",
			pair +
				`
func words = (Pair<int> p, out Pair<string>) {
	return Pair<string>("n\\{p.first}", "n\\{p.second}")
}
func odd = (Pair<int> p, out Pair<bool>) {
	return Pair<bool>(p.first % 2 == 1, p.second % 2 == 1)
}
const w = words(Pair<int>(3, 4))
Console.write_line(w.first + " " + w.second)
const b = odd(Pair<int>(3, 4))
Console.write_line("\\{b.first} \\{b.second}")
`,
			"generic_field_layout_return",
			"n3 n4\ntrue false\n",
			{ audit: true, js: true },
		);

		batch.test(
			"fields of a generic struct from a method",
			pair +
				`
const p = Pair<int>(3, 4)
const s = p.map((int x, out string) => "n\\{x}")
Console.write_line(s.first + " " + s.second)
const b = p.map((int x, out bool) => x % 2 == 1)
Console.write_line("\\{b.first} \\{b.second}")
const n = p.names()
Console.write_line(n.first + " " + n.second)
`,
			"generic_field_layout_method",
			"n3 n4\ntrue false\na3 b4\n",
			{ audit: true, js: true },
		);

		batch.test(
			"field writes on a generic struct",
			pair +
				`
mv struct Holder {
	mv Pair<bool> flags
}
func odd = (Pair<int> p, out Pair<bool>) {
	return Pair<bool>(p.first % 2 == 1, p.second % 2 == 1)
}
func show = (bool x, out string) {
	return "\\{x}"
}
var w = Pair<string>("a", "b")
w.second = "z"
Console.write_line(w.first + " " + w.second)
var b = odd(Pair<int>(3, 4))
b.second = true
b.first = false
Console.write_line(show(b.first) + " " + show(b.second))
const h = Holder(odd(Pair<int>(4, 5)))
Console.write_line("\\{h.flags.first} \\{h.flags.second}")
`,
			"generic_field_layout_write",
			"a z\nfalse true\nfalse true\n",
			{ audit: true, js: true },
		);
	});
});

describe("generic_local_field_call", () => {
	// Inside a generic body, a method call on a field of a generic local
	// (`dst.items.push(...)` for `var dst = Bag<T>(...)`) or of a generic
	// parameter resolves against the monomorphized struct's field type, not
	// the generic `List<T>` (which linked to an undefined `List_T_push`). The
	// `Bag<T>(List<T>())` constructor, deferred in the generic body, passes its
	// call-result argument by address on C (it used to pass it by value).
	batch.test(
		"method calls on fields of generic locals and params",
		`import System

mv struct Bag<T> {
	mv List<T> items

	pub func doubled = (self, out Bag<T>) {
		var dst = Bag<T>(List<T>())
		var i = 0
		while i < self.items.length; i += 1 {
			dst.items.push(self.items.at(i))
			dst.items.push(self.items.at(i))
		}
		return dst
	}

	pub func add_all = (ref self, Bag<T> other) {
		var i = 0
		while i < other.items.length; i += 1 {
			self.items.push(other.items.at(i))
		}
	}
}

pub func main = () {
	var b = Bag<int>(List<int>())
	b.items.push(3)
	b.items.push(4)
	var d = b.doubled()
	d.add_all(b)
	Console.write_line("\\{d.items.length} \\{d.items.at_or(0, 0)} \\{d.items.at_or(5, 0)}")
}
`,
		"generic_local_field_call",
		"6 3 4\n",
		{ raw: true, js: true },
	);
});

describe("generic_local_struct", () => {
	// A generic function declared in a function body (every generic in a
	// script's `main`) specializes over that body's local structs: on JS the
	// clone is emitted beside its generic, inside the function, so it can reach
	// the structs' methods.
	batch.test(
		"a generic specialization calls a local struct's method",
		`
struct Version {
	var int major
	var int minor

	pub func later = (self, Version other, out bool) {
		if self.major != other.major {
			return self.major > other.major
		}
		return self.minor > other.minor
	}
}
func newest<T> = (T a, T b, out T) {
	if a.later(b) {
		return a
	}
	return b
}
func twice<T> = (T value, out string) {
	return "\\{value} \\{value}"
}
const v = newest(Version(1, 9), Version(2, 0))
Console.write_line("\\{v.major}.\\{v.minor}")
Console.write_line(twice(4))
`,
		"generic_local_struct",
		"2.0\n4 4\n",
		{ js: true },
	);
});

describe("generic_string_field", () => {
	// Regression: a generic struct method's monomorphized body must substitute
	// the element type through EVERYTHING the builder reads — including the
	// checker-hoisted call-argument temps (`const _param_N = self.value` in
	// func_call.allocations). Before the fix the hoisted temp kept the generic
	// `T` types, and the aarch64 body loaded the mono fat-string field with one
	// `ldr` (ptr half only — len half garbage), so `f(self.value)` received a
	// corrupt pair and the printed value was garbage.
	//
	// Both legs run with audit off: the round-trip through the fn boundary
	// strdups the string and the final value lives in the struct field through a
	// `ref self` callee, so the heap_string_fields record is scope-local (the
	// accepted bounded leak — see FOLLOWUP.md "Cross-scope string field stores
	// leak the stored copy"). The printed value is the regression signal.

	const INPUT = `
mv struct Box<T> {
	var T value

	func modify = (ref self, func (T, out T) f) {
		self.value = f(self.value)
	}
}

var Box<string> bs = Box<string>("a")
var func (string, out string) bang = (s, out string) => s + "!"
bs.modify(bang)
Console.write_line(bs.value)
`;

	async function run_arch(arch: "c" | "aarch64", name: string) {
		const parsed = parse_with_imports(INPUT, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch, audit: false });
		await check_output(name, result, "a!\n", { arch, audit: false });
	}

	test("mono body substitutes T through hoisted arg temps (C)", async () => {
		await run_arch("c", "generic_string_field_c");
	});

	test("mono body substitutes T through hoisted arg temps (aarch64)", async () => {
		await run_arch("aarch64", "generic_string_field_a64");
	});
});

describe("cross_file_generic_return", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	/**
	 * Element type of a cross-file generic return must not depend on merge order.
	 *
	 * The program is split the way `join` concatenates it: the ENTRY file (with
	 * `main`) first, the callee's file later, and the System library appended
	 * after both by parse(). The callee's `out List<Diff>` annotation used to be
	 * instantiated only during the callee's own check — so a `const diffs =
	 * combined(a, b)` binding in the entry resolved `.at()` against the bare
	 * generic (`out T`), and the first element-typed access degraded
	 * order-dependently ("Field not found: moved" + "condition must be a bool,
	 * not <empty>"). The mono instantiation is now flowed at call-resolution
	 * time and materialized on demand at member-access sites, so both merge
	 * orders check clean.
	 */

	const callee_file = `
// file://src/combined.nm
import System

pub mv struct Diff {
	var moved = false
}

pub func combined = (string a, string b, out List<Diff>) {
	var List<Diff> d = List<Diff>()
	if a == b {
		var Diff e = Diff()
		e.moved = true
		d.push(mv e)
	}
	return d
}
`;

	const entry_file = `
// file://test/main.test.nm
import System

pub func main = (Init init) {
	const diffs = combined("a", "a")
	var int i = 0
	while i < diffs.length {
		if diffs.at(i).moved {
			Console.write_line("moved")
		} else {
			Console.write_line("not moved")
		}
		i += 1
	}
}
`;

	const user_generic_callee_file = `
// file://src/holder.nm
pub struct Holder<T> {
	var T value

	pub func get = (self, out T) {
		return self.value
	}
}

pub func make_holder = (int v, out Holder<int>) {
	var Holder<int> h = Holder<int>(v)
	return h
}
`;

	const user_generic_entry_file = `
// file://test/main.test.nm
import System

pub func main = (Init init) {
	const h = make_holder(41)
	const v = h.get()
	var int doubled = v + v
	Console.write_line("\\{doubled}")
}
`;

	function check_merged(callee: string, entry: string) {
		// Entry first, callee later — the shape of a `*.test.nm` compile (or any
		// merge where the callee's file trails the calling one).
		return parse(entry + "\n" + callee, system);
	}

	test("cross-file generic return -- element type resolves in entry-first merge order", () => {
		const parsed = check_merged(callee_file, entry_file);
		expect(parsed.errors).toEqual([]);
	});

	test("cross-file generic return -- element type resolves in callee-first merge order", () => {
		const parsed = check_merged(callee_file, entry_file);
		const flipped = parse(callee_file + "\n" + entry_file, system);
		expect(parsed.errors).toEqual(flipped.errors);
		expect(flipped.errors).toEqual([]);
	});

	test("cross-file user-declared generic return -- element type resolves regardless of merge order", () => {
		const entry_first = check_merged(user_generic_callee_file, user_generic_entry_file);
		expect(entry_first.errors).toEqual([]);
		const callee_first = parse(user_generic_callee_file + "\n" + user_generic_entry_file, system);
		expect(callee_first.errors).toEqual([]);
	});
});

describe("match_patterns_generic", () => {
	// A generic function's body is cloned for each specialization; the clone
	// keeps each arm's pattern and guard (they used to be dropped, leaving a
	// `case _ && …` arm as an unknown value `_`).

	batch.test(
		"guards and range patterns in a generic function",
		`
import System

func pick<T> = (T fallback, int n, out string) {
	return match n {
		case 0 -> "zero"
		case 1..=9 -> "small"
		case _ && n < 0 -> "negative"
		case _ -> "big"
	}
}

pub func main = () {
	Console.write_line("\\{pick(1, 0)} \\{pick(1, 5)} \\{pick(1, -3)} \\{pick(1, 50)}")
}
`,
		"match_patterns_generic",
		"zero small negative big\n",
		{ raw: true, js: true },
	);
});

// A generic STRUCT's method is specialized from a clone that is never
// re-checked. Its `T ! E` returns kept the template's spelling — the
// generic `Result_ok(v)` / an unresolved `.fail(.empty)` when the template
// was checked first, or a bare `return .empty` when the struct is declared
// below its first use — which C rejected and aarch64 assembled as
// `adr x0, .empty`. The clone's returns now lift into the concrete Result,
// along with an inferred local over a field chain (`self.items.length`), an
// `Enum.case(args)` local, and a unit result's implicit success.
describe("generic struct methods with T ! E returns", () => {
	batch.test(
		"returns lift when the struct is declared first",
		`
import System

error BoxError {
	case empty
	case full
}

mv struct Holder<T> {
	var List<T> items = List<T>()
	pub func take = (self, out int) {
		return self.items.length
	}
	pub func first = (self, out T ! BoxError) {
		if self.items.length == 0 {
			return .empty
		}
		const n = self.take()
		if n > 5 {
			return .full
		}
		return self.items.at_or_panic(0)
	}
}

pub func main = () {
	var h = Holder<int>()
	const a = h.first() !! -1
	h.items.push(42)
	const b = h.first() !! -1
	var s = Holder<string>()
	s.items.push("hi")
	const c = s.first() !! "none"
	Console.write("\\{a} \\{b} \\{c}\\n")
}
`,
		"generic_method_result_checked",
		"-1 42 hi",
		{ raw: true },
	);
	batch.test(
		"returns lift when the struct is declared after its use",
		`
import System

pub func main = () {
	var h = Holder<string>()
	const a = h.first() !! "none"
	h.items.push("x")
	const b = h.first() !! "none"
	const c = h.check(0) !! "bad"
	const d = h.check(3) !! "bad"
	var u = "ok"
	match h.must(1) {
		case .ok { u = "ok" }
		case .fail(err) { u = "fail" }
	}
	var e = "?"
	match h.code(2) {
		case .ok(v) { e = v.copy() }
		case .fail(err) {
			match err {
				case .empty { e = "empty" }
				case .full { e = "full" }
				case .code(n) { e = "code \\{n}" }
			}
		}
	}
	Console.write("\\{a} \\{b} \\{c} \\{d} \\{u} \\{e}\\n")
}

error BoxError {
	case empty
	case full
	case code(int n)
}

mv struct Holder<T> {
	var List<T> items = List<T>()
	pub func first = (self, out T ! BoxError) {
		if self.items.length == 0 {
			return .empty
		}
		const n = self.items.length
		if n > 5 {
			return .full
		}
		return self.items.at_or_panic(0)
	}
	pub func check = (self, int i, out string ! BoxError) {
		if i > 2 {
			return .code(i)
		}
		return "fine"
	}
	pub func must = (self, int i, out ! BoxError) {
		if i > 0 {
			return .full
		}
	}
	pub func code = (self, int i, out string ! BoxError) {
		const err = BoxError.code(i)
		return err
	}
}
`,
		"generic_method_result_unchecked",
		"none x fine bad fail code 2",
		{ raw: true },
	);
	batch.test(
		"a match on a Result in a method checks per instantiation",
		`
import System

error BoxError {
	case empty
	case full
}

mv struct Holder<T> {
	var List<T> items = List<T>()
	pub func take = (self, int n, out T ! BoxError) {
		if self.items.length <= n {
			return .empty
		}
		return self.items.at_or_panic(n)
	}
	pub func count = (self, int n, out int ! BoxError) {
		if n > 5 {
			return .full
		}
		return self.items.length + n
	}
	pub func describe = (self, int n, out string) {
		match self.take(n) {
			case .ok(v) { return "ok" }
			case .fail(err) {
				match err {
					case .empty { return "empty" }
					case .full { return "full" }
				}
			}
		}
	}
	pub func counted = (self, int n, out string) {
		match self.count(n) {
			case .ok(c) { return "\\{c}" }
			case .fail(err) { return "fail" }
		}
	}
}

pub func main = () {
	var h = Holder<int>()
	h.items.push(7)
	var s = Late<string>()
	s.items.push("a")
	Console.write("\\{h.describe(0)} \\{h.describe(3)} \\{h.counted(2)} \\{h.counted(9)}\\n")
	Console.write("\\{s.describe(0)} \\{s.describe(1)} \\{s.counted(1)} \\{s.counted(9)}\\n")
}

mv struct Late<T> {
	var List<T> items = List<T>()
	pub func take = (self, int n, out T ! BoxError) {
		if self.items.length <= n {
			return .empty
		}
		return self.items.at_or_panic(n)
	}
	pub func count = (self, int n, out int ! BoxError) {
		if n > 5 {
			return .full
		}
		return self.items.length + n
	}
	pub func describe = (self, int n, out string) {
		match self.take(n) {
			case .ok(v) { return "ok" }
			case .fail(err) {
				match err {
					case .empty { return "empty" }
					case .full { return "full" }
				}
			}
		}
	}
	pub func counted = (self, int n, out string) {
		match self.count(n) {
			case .ok(c) { return "\\{c}" }
			case .fail(err) { return "fail" }
		}
	}
}
`,
		"generic_method_result_match",
		"ok empty 3 fail\nok empty 2 fail",
		{ raw: true },
	);
	batch.test(
		"a composed error set in a method signature",
		`
import System

error AErr {
	case a
}
error BErr {
	case b
}

mv struct Holder<T> {
	var List<T> items = List<T>()
	pub func name = (self, int i, out string ! AErr, BErr) {
		if i == 1 {
			return AErr.a
		}
		if i == 2 {
			return BErr.b
		}
		return "fine"
	}
}

pub func main = () {
	var h = Holder<int>()
	const a = h.name(0) !! "x"
	const b = h.name(1) !! "x"
	const c = h.name(2) !! "y"
	var l = Late<string>()
	const d = l.name(0) !! "x"
	const e = l.name(2) !! "y"
	Console.write("\\{a} \\{b} \\{c} \\{d} \\{e}\\n")
}

mv struct Late<T> {
	var List<T> items = List<T>()
	pub func name = (self, int i, out string ! AErr, BErr) {
		if i == 1 {
			return AErr.a
		}
		if i == 2 {
			return BErr.b
		}
		return "fine"
	}
}
`,
		"generic_method_composed_errors",
		"fine x y fine y",
		{ raw: true },
	);
});
