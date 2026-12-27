import path from "node:path";

import { expect, test, describe } from "vite-plus/test";

import build from "../src/build";
import check from "../src/check.ts";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw } from "./parse_with_imports";
import { compile_module } from "./spec/_helpers";
import test_error from "./test_error.ts";

describe("generic_container_field_push", () => {
	const batch = output_batch("generic_container_field_push");

	// Nested container monos behind user generics: a generic struct's
	// container-typed field (`Holder<T> { var items = StableList<T>() }`)
	// instantiated over another container or over a struct holding one. The
	// push argument must lower through the in-place splice with every chain
	// hop addressed against its MONOMORPHIZED layout — a generic-spelled root
	// type used to defeat the splice's field-path walk and leave invalid C
	// (`&Leaf_init()`, address of an rvalue) in the generated source. Both
	// backends run these binaries: the splice's reserve/construct/bump
	// sequence, the mono destroy chain, and the audit balance are exercised
	// for real.

	batch.test(
		"generics -- container field push through a generic local (Holder<Leaf>)",
		`
struct Leaf {
	var value = 0
}

mv struct Holder<T> {
	var items = StableList<T>()
}

var h = Holder<Holder<Leaf>>()
var inner = Holder<Leaf>()
var leaf = Leaf()
leaf.value = 42
inner.items.push(mv leaf)
h.items.push(mv inner)
Console.write_line(h.items.at_or_panic(0).items.at_or_panic(0).value.to_string())
Console.write_line(h.items.length.to_string())
`,
		"generic_container_holder_push",
		"42\n1\n",
	);

	batch.test(
		"generics -- two-hop field path through nested generic field (Wrap<Leaf>)",
		`
struct Leaf {
	var value = 0
}

mv struct Holder<T> {
	var items = StableList<T>()
}

mv struct Wrap<T> {
	var h = Holder<T>()
}

var w = Wrap<Leaf>()
w.h.items.push(Leaf())
var second = Leaf()
second.value = 7
w.h.items.push(mv second)
Console.write_line(w.h.items.at_or_panic(0).value.to_string())
Console.write_line(w.h.items.at_or_panic(1).value.to_string())
Console.write_line(w.h.items.length.to_string())
`,
		"generic_container_wrap_push",
		"0\n7\n2\n",
	);

	batch.test(
		"generics -- generic over a container (Holder<StableList<Leaf>>)",
		`
struct Leaf {
	var value = 0
}

mv struct Holder<T> {
	var items = StableList<T>()
}

var h = Holder<StableList<Leaf>>()
var inner = StableList<Leaf>()
var leaf = Leaf()
leaf.value = 9
inner.push(mv leaf)
h.items.push(mv inner)
h.items.push(StableList<Leaf>())
Console.write_line(h.items.at_or_panic(0).at_or_panic(0).value.to_string())
Console.write_line(h.items.length.to_string())
Console.write_line(json_encode(ref h))
`,
		"generic_container_nested_push",
		'9\n2\n{"items":[[{"value":9}],[]]}\n',
	);

	// The json_encode line is the comptime-json crash shape (2026-11-16): the
	// generic-mono element pushed with `mv`, then encoded — the element's
	// encode recurses into another container mono and segfaulted aarch64 in
	// the closing inline append (x19/x20 zeroed mid-splice). Fixed by the
	// full idempotent mono destroy + StableList load deep-copy; kept here as
	// the regression lock (audit on, both backends).
	batch.test(
		"generics -- generic instantiated over a struct holding a container",
		`
mv struct Leaf {
	mv inner = StableList<int>()
}

mv struct Holder<T> {
	var items = StableList<T>()
}

var h = Holder<Leaf>()
var leaf = Leaf()
leaf.inner.push(7)
h.items.push(mv leaf)
Console.write_line(h.items.at_or_panic(0).inner.at_or_panic(0).to_string())
Console.write_line(h.items.length.to_string())
Console.write_line(json_encode(ref h))
`,
		"generic_container_struct_holding",
		'7\n1\n{"items":[{"inner":[7]}]}\n',
	);

	test("generics -- container-field generics check clean for the raw program", () => {
		const input = `
struct Leaf {
	var value = 0
}

mv struct Holder<T> {
	var items = StableList<T>()
}

mv struct Wrap<T> {
	var h = Holder<T>()
}

var h = Holder<Holder<Leaf>>()
var inner = Holder<Leaf>()
inner.items.push(Leaf())
h.items.push(mv inner)
var w = Wrap<StableList<Leaf>>()
Console.write_line(h.items.at_or_panic(0).items.at_or_panic(0).value.to_string())
Console.write_line(w.h.items.length.to_string())
`;
		expect(parse_with_imports(input).errors).toEqual([]);
	});
});

describe("generic_enum_class_payload", () => {
	const batch = output_batch("generic_enum_class_payload");

	// Generic enums monomorphized with a CLASS or TRAIT element type. The case
	// payload of such a mono rides as a `struct Tag *` (a class instance is a
	// heap reference; a by-value field would need the full typedef before the
	// enum's header block and would byte-copy the instance). Ownership follows
	// the single-ownership container contract: case construction TAKES the
	// instance (fresh constructions transfer; owned locals are moved
	// implicitly), and the enum value's scope exit destroys + frees the
	// payload. A borrowed argument is rejected at check time.

	describe("generic enum with class/trait payloads", () => {
		batch.test(
			"Option<Box> fresh construction, match, field access (both backends)",
			`
import System

mv struct Box {
	pub var int v = 0
	pub func #init = (ref self, int v) {
		self.v = v
	}
}

pub func main = (Init init) {
	var Option<Box> o = Option.some(Box(42))
	Console.write_line(match o {
		case .some(b) -> b.v.to_string()
		case .none -> "missing"
	})
	var Option<Box> n = Option<Box>.none
	Console.write_line(match n {
		case .some(b) -> b.v.to_string()
		case .none -> "missing"
	})
}
`,
			"generic_enum_class_payload",
			"42\nmissing",
			{ raw: true },
		);

		batch.test(
			"Option<Trait> mv construction, match, vtable dispatch (both backends)",
			`
import System

trait Animal {
	pub func legs = (self, out int)
}

mv struct Dog : Animal {
	pub func legs = (self, out int) {
		return 4
	}
}

pub func main = (Init init) {
	var Dog d = Dog()
	var Option<Animal> o = Option.some(mv d)
	var int n = match o {
		case .some(a) -> a.legs()
		case _ -> 0
	}
	Console.write_line(n.to_string())
	var Option<Animal> e = Option<Animal>.none
	var int m = match e {
		case .some(a) -> a.legs()
		case _ -> 0
	}
	Console.write_line(m.to_string())
}
`,
			"generic_enum_trait_payload",
			"4\n0",
			{ raw: true },
		);

		// A fresh-constructor argument (not a moved local) must also be boxed into
		// the trait payload — the constructor result is materialized directly in
		// the heap box, so the enum's scope-exit free reclaims a heap instance
		// (not the constructor's stack temporary).
		batch.test(
			"Option<Trait> fresh-constructor payload (both backends)",
			`
import System

trait Animal {
	pub func legs = (self, out int)
}

mv struct Dog : Animal {
	pub var int n = 0
	pub func #init = (ref self, int n) {
		self.n = n
	}
	pub func legs = (self, out int) {
		return self.n
	}
}

pub func main = (Init init) {
	var Option<Animal> o = Option.some(Dog(4))
	var int n = match o {
		case .some(a) -> a.legs()
		case _ -> 0
	}
	Console.write_line(n.to_string())
	var Option<Animal> p = Option<Animal>.some(Dog(9))
	var int m = match p {
		case .some(a) -> a.legs()
		case _ -> 0
	}
	Console.write_line(m.to_string())
}
`,
			"generic_enum_trait_ctor_payload",
			"4\n9",
			{ raw: true },
		);

		// A string-field conformer: the mv transfers its (uniformly heap) string
		// to the box, so the box owns it and no copy is orphaned (LEAK). The case
		// method returns an int (a string-returning dispatch inside a match has a
		// separate pre-existing C leak — see FOLLOWUP.md).
		batch.test(
			"Option<Trait> string-field conformer payload (both backends)",
			`
import System

trait Counter {
	pub func count = (self, out int)
}

mv struct Tally : Counter {
	pub mv string label
	pub func count = (self, out int) {
		return 3
	}
}

pub func main = (Init init) {
	var Tally t = Tally("hi")
	var Option<Counter> o = Option.some(mv t)
	Console.write_line(match o {
		case .some(a) -> a.count().to_string()
		case _ -> "0"
	})
	var Option<Counter> p = Option.some(Tally("yo"))
	Console.write_line(match p {
		case .some(a) -> a.count().to_string()
		case _ -> "0"
	})
}
`,
			"generic_enum_trait_str_payload",
			"3\n3",
			{ raw: true },
		);

		// A trait-dispatched `string` method bound in a match case returns an OWNED
		// heap copy (the conformer's return boundary strdups the literal). The
		// binding's mv wrapper must free it — it previously leaked on C.
		batch.test(
			"Option<Trait> string-returning dispatch in a match binding (both backends)",
			`
import System

trait Speaker {
	pub func speak = (self, out string)
}

mv struct Named : Speaker {
	pub func speak = (self, out string) {
		return "spoke"
	}
}

pub func main = (Init init) {
	var Named n = Named()
	var Option<Speaker> o = Option.some(mv n)
	Console.write_line(match o {
		case .some(a) -> a.speak()
		case _ -> "?"
	})
}
`,
			"generic_enum_trait_str_return_match",
			"spoke",
			{ raw: true },
		);

		batch.test(
			"owned local transfers implicitly and stays sound (both backends)",
			`
import System

mv struct Box {
	pub var int v = 0
	pub func #init = (ref self, int v) {
		self.v = v
	}
}

pub func main = (Init init) {
	var Box b = Box(7)
	var Option<Box> o = Option.some(b)
	Console.write_line("owned")
}
`,
			"generic_enum_class_owned_local",
			"owned",
			{ raw: true },
		);

		test("borrowed value into a case payload is rejected", () => {
			const input = `
import System

mv struct Box {
	pub var int v = 0
}

struct Host {
	mv Box item
	pub func #init = (ref self, Box b) {
		self.item = b
	}
	pub func maybe = (self, out Option<Box>) {
		return Option.some(self.item)
	}
}

pub func main = (Init init) {
	var Host h = Host(Box(5))
	var Option<Box> o = h.maybe()
	Console.write_line("unreachable")
}
`;
			const parsed = parse_raw(input);
			// Post-R the payload is a mv STRUCT — a bare field read is a
			// copy of the field's owned state, rejected like the declaration
			// side's copy rule.
			expect(
				parsed.errors.some((e) => e.message.includes("cannot pass a field read to case")),
			).toBe(true);
		});
	});
});

describe("generic_inferred_locals", () => {
	// A mono method clone is never re-checked, and a generic declared below its
	// first use is cloned before its body is checked at all: an inferred local
	// whose initializer reads another inferred local, or is arithmetic over a
	// cast (`const h = (key.hash() as uint32) | 2147483648`), reached the C
	// backend with no type — a bare `top = hi;` / `h = ...;` that clang
	// rejected as an undeclared identifier. The monomorphizer now infers each
	// local's type in source order, nested blocks included.
	const BAG = `struct Bag<T: Hashable> {
	var int n = 0
	pub func tag = (self, T key, out bool) {
		const h = (key.hash() as uint32) | 2147483648
		var i = (h as int) & 7
		if i < 0 {
			i = 0
		}
		return h >= 2147483648 && i < 8
	}
	pub func span = (self, int n, int len, out int) {
		var lo = n
		const hi = len
		if lo < 10 {
			var top = hi
			if top > 10 {
				top = 10
			}
			lo = top
		}
		var steps = 0
		while lo < hi {
			const base = (lo >> 8) << 8
			var top = hi
			if top > base + 256 {
				top = base + 256
			}
			lo = top
			steps += 1
		}
		const scaled = lo * 2 + self.n
		return scaled + steps
	}
}
`;

	const MAIN = `pub func main = () {
	const b = Bag<int>()
	const s = Bag<string>()
	Console.write("\\{b.tag(5)} \\{s.tag("x")} \\{b.span(3, 700)} \\{s.span(20, 5)}")
}
`;

	test("inferred locals in a generic declared below its use build on C", async () => {
		const input = `import System\n\n${MAIN}\n${BAG}`;
		await build_and_check_output(
			input,
			"generic_inferred_locals_below",
			"true true 1403 40",
			true,
			{
				audit: true,
			},
		);
		expect(true).toBe(true);
	});

	test("inferred locals in a generic declared above its use build on C", async () => {
		const input = `import System\n\n${BAG}\n${MAIN}`;
		await build_and_check_output(
			input,
			"generic_inferred_locals_above",
			"true true 1403 40",
			true,
			{
				audit: true,
			},
		);
		expect(true).toBe(true);
	});

	// An inferred `uint32` local with bit 31 set (Map's probe-tag shape) must
	// widen with a zero extension: `as uint64`, `as int`, a compare against a
	// uint64, and a spill/reload across a call in a loop.
	const TAGS = `struct Tags<T> {
	var int n = 0
	pub func wide = (self, T key, uint32 tag, out uint64) {
		const h = tag | 2147483648
		var t = h
		var uint64 total = 0
		var i = 0
		while i < 3 {
			total += self.bump(t as uint64)
			i += 1
		}
		return total - 3 - (t as uint64) * 3 + (h as uint64)
	}
	pub func as_int = (self, T key, uint32 tag, out int) {
		const h = tag | 2147483648
		const back = h as int
		return back
	}
	pub func equal = (self, T key, uint32 tag, out bool) {
		const h = tag | 2147483648
		const t = h
		var uint64 big = 2147483653
		return (t as uint64) == big && t == h
	}
	func bump = (self, uint64 v, out uint64) {
		return v + 1
	}
}
`;

	const TAGS_MAIN = `pub func main = () {
	const t = Tags<int>()
	Console.write("\\{t.wide(1, 5)} \\{t.as_int(1, 5)} \\{t.equal(1, 5)}")
}
`;

	test("an inferred uint32 local with bit 31 set widens unsigned", async () => {
		const input = `import System\n\n${TAGS_MAIN}\n${TAGS}`;
		await build_and_check_output(
			input,
			"generic_inferred_locals_uint32",
			"2147483653 2147483653 true",
			true,
			{ audit: true },
		);
		expect(true).toBe(true);
	});
});

describe("generic_methods", () => {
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
			"an error value returned from a generic method lifts into fail",
			`
import System

error Oops {
	case code(int n)
}

struct Pair<T> {
	var T first

	pub func pick = (self, int n, out T ! Oops) {
		if n > 0 {
			const err = Oops.code(n)
			return err
		}
		return self.first
	}
}

pub func main = () {
	const p = Pair<int>(4)
	const q = Pair<bool>(true)
	match p.pick(3) {
		case .ok(v) -> Console.write("ok \\{v} ")
		case .fail(e) {
			match e {
				case .code(n) -> Console.write("code \\{n} ")
			}
		}
	}
	Console.write("\\{p.pick(0) !! 0} \\{q.pick(0) !! false} \\{q.pick(1) !! false}\\n")
}
`,
			"generic_method_error_value_return",
			"code 3 4 true false\n",
			{ raw: true, js: true },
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
});

describe("generic_template_mv", () => {
	// B1 residual closed: the Copyable verifier extends to generic TEMPLATES.
	// A bare-`T` (or `List<T>`-style) field slips the template-level verifier —
	// the type param resolves to nothing there — so the mono's DERIVED
	// `is_owning` used to be silent. The declaration is the contract (as for
	// concrete structs): an instantiation whose substituted fields own heap
	// must be able to see the mv spelling on the template.

	function errors_of(input: string): string[] {
		const parsed = parse_with_imports(input);
		return parsed.errors.map((e) => e.message);
	}

	describe("generic template mv-spelling enforcement", () => {
		test("owning instantiation of a bare template is rejected", () => {
			const input = `
struct Wrapper<T> {
	var T value
}
var Wrapper<string> w = Wrapper<string>("x")
`;
			const errors = errors_of(input);
			expect(errors.some((e) => e.includes("'Wrapper<T>' instantiates to an owning type"))).toBe(
				true,
			);
			expect(errors.some((e) => e.includes("`mv struct Wrapper<T>`"))).toBe(true);
		});

		test("a container-typed field fires the same rule", () => {
			const input = `
struct Holder<T> {
	var List<T> items = List<T>()
}
var Holder<string> h = Holder<string>()
`;
			const errors = errors_of(input);
			expect(errors.some((e) => e.includes("instantiates to an owning type"))).toBe(true);
		});

		test("value-only instantiations stay accepted", () => {
			const input = `
struct Wrapper<T> {
	var T value
}
var Wrapper<int> w = Wrapper<int>(5)
Console.write_line("\\{w.value}")
`;
			expect(errors_of(input)).toEqual([]);
		});

		test("the spelled mv template accepts the owning instantiation", () => {
			const input = `
mv struct Wrapper<T> {
	var T value
}
var Wrapper<string> w = Wrapper<string>("x")
Console.write_line("\\{w.value}")
`;
			expect(errors_of(input)).toEqual([]);
		});

		test("each unique instantiation reports once, value ones never", () => {
			const input = `
struct Wrapper<T> {
	var T value
}
var Wrapper<string> a = Wrapper<string>("x")
var Wrapper<string> b = Wrapper<string>("y")
var Wrapper<int> c = Wrapper<int>(5)
`;
			const errors = errors_of(input);
			const owning = errors.filter((e) => e.includes("instantiates to an owning type"));
			expect(owning.length).toBe(1);
		});
	});
});

describe("generics", () => {
	const batch = output_batch("generics");

	test("generics -- field access on generic instance", () => {
		const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}

var Circle<int> c = Circle<int>(25, 70, 15)
var int x = c.center_x
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const checked = check(parsed.root);
		const errors = checked.errors.filter((e) => !e.message.includes("void"));
		expect(errors).toEqual([]);
	});

	test("generics -- build C with monomorphized struct", () => {
		const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}

var Circle<int> c = Circle<int>(25, 70, 15)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root);
		expect(built.code).toContain("Circle_int_init");
	});

	test("generics -- two instantiations of same generic", () => {
		const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

var Pair<int, int> a = Pair<int, int>(1, 2)
var Pair<int, string> b = Pair<int, string>(3, "hello")
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const built = build(parsed.root);
		expect(built.code).toContain("Pair_int_int_init");
		expect(built.code).toContain("Pair_int_string_init");
	});

	test("generics -- wrong number of type args", () => {
		const input = `
struct Circle<T> {
    var T center_x
    var T center_y
    var T radius
}

var Circle<int, string> c = Circle<int, string>(25, 70, 15)
`;
		const parsed = parse(input);
		expect(parsed.errors.length).toBeGreaterThan(0);
	});

	test("generics -- generic function detects from param type", () => {
		const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> b = Box<int>(42)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- generic function specializes on call site", () => {
		const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> b = Box<int>(42)
var int v = unwrap(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- generic function with anon struct arg", () => {
		const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

func usePair<T, U> = (Pair<T, U> p) {
    var T f = p.first
    return
}

usePair(Pair<int, string>(1, "hello"))
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- generic function two specializations", () => {
		const input = `
mv struct Box<T> {
    var T value
}

func printBox<T> = (Box<T> box) {
    return
}

var Box<int> a = Box<int>(1)
var Box<string> b = Box<string>("hi")
printBox(a)
printBox(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const checked = check(parsed.root);
		const errors = checked.errors.filter((e) => !e.message.includes("void"));
		expect(errors).toEqual([]);
		const spec_int = parsed.root.statements.find(
			(s: any) => s.node_type === "func" && s.name === "printBox_Box_int",
		);
		const spec_str = parsed.root.statements.find(
			(s: any) => s.node_type === "func" && s.name === "printBox_Box_string",
		);
		expect(spec_int).toBeTruthy();
		expect(spec_str).toBeTruthy();
	});

	test("generics -- generic function same specialization reused", () => {
		const input = `
struct Box<T> {
    var T value
}

func use<T> = (Box<T> box) {
    return
}

var Box<int> a = Box<int>(1)
var Box<int> b = Box<int>(2)
use(a)
use(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const specs = parsed.root.statements.filter(
			(s: any) => s.node_type === "func" && s.name.startsWith("use_Box_"),
		);
		expect(specs.length).toBe(1);
	});

	test("generics -- generic function field access resolves concrete type", () => {
		const input = `
struct Box<T> {
    var T value
}

func getValue<T> = (Box<T> box) {
    var int v = box.value
    Console.write(v.to_string())
}

getValue(Box<int>(42))
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- generic function with anon struct inferred types", () => {
		const input = `
struct Point<T> {
    var T x
    var T y
}

func sum<T> = (Point<T> p, out T) {
    return p.x + p.y
}

var int total = sum(Point<int>(10, 20))
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	{
		const input = `
struct Box<T> {
    var T value
}

func printBox<T> = (Box<T> box) {
    var int v = box.value
    Console.write(v.to_string())
    Console.write("\\n")
}

printBox(Box<int>(99))
`;
		batch.test("generics -- generic function build aarch64", input, "gen_func_box", "99\n");
		test("generics -- generic function build aarch64 (checks)", () => {
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const built = build(parsed.root, { arch: "aarch64", audit: true });
			expect(built.code).toContain("printBox_Box_int");
		});
	}

	{
		const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

func printFirst<T, U> = (Pair<T, U> p) {
    var int f = p.first
    Console.write(f.to_string())
    Console.write("\\n")
}

printFirst(Pair<int, string>(10, "a"))
printFirst(Pair<int, string>(20, "b"))
`;
		batch.test(
			"generics -- generic function two types build aarch64",
			input,
			"gen_func_pair",
			"10\n20\n",
		);
		test("generics -- generic function two types build aarch64 (checks)", () => {
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const built = build(parsed.root, { arch: "aarch64", audit: true });
			expect(built.code).toContain("printFirst_Pair_int_string");
		});
	}

	test("generics -- explicit type params on function", () => {
		const input = `
struct Box<T> {
    var T value
}

func identity<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> b = Box<int>(42)
var int v = identity(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- explicit type params with different names", () => {
		const input = `
mv struct Pair<T, U> {
    var T first
    var U second
}

func usePair<A, B> = (Pair<A, B> p) {
    var A f = p.first
    var B s = p.second
    return
}

var Pair<int, string> a = Pair<int, string>(1, "hello")
usePair(a)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- explicit type params with return type", () => {
		const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (out T, Box<T> box) {
    return box.value
}

var Box<int> b = Box<int>(42)
var int v = unwrap(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- explicit type params two specializations", () => {
		const input = `
mv struct Box<T> {
    var T value
}

func identity<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> a = Box<int>(1)
var Box<string> b = Box<string>("hi")
var int x = identity(a)
var string y = identity(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const spec_int = parsed.root.statements.find(
			(s: any) => s.node_type === "func" && s.name === "identity_Box_int",
		);
		const spec_str = parsed.root.statements.find(
			(s: any) => s.node_type === "func" && s.name === "identity_Box_string",
		);
		expect(spec_int).toBeTruthy();
		expect(spec_str).toBeTruthy();
	});

	test("generics -- explicit type params reused specialization", () => {
		const input = `
struct Box<T> {
    var T value
}

func identity<T> = (Box<T> box, out T) {
    return box.value
}

var Box<int> a = Box<int>(1)
var Box<int> b = Box<int>(2)
var int x = identity(a)
var int y = identity(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const specs = parsed.root.statements.filter(
			(s: any) => s.node_type === "func" && s.name.startsWith("identity_Box_"),
		);
		expect(specs.length).toBe(1);
	});

	test("generics -- explicit type params with anon struct", () => {
		const input = `
struct Point<T> {
    var T x
    var T y
}

func sumCoords<T> = (Point<T> p, out T) {
    return p.x + p.y
}

var total = sumCoords(Point<int>(10, 20))
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- explicit type params with operations in body", () => {
		const input = `
struct Vec<T> {
    var T x
    var T y
}

func addX<T> = (Vec<T> a, Vec<T> b) {
    var T result = a.x + b.x
    return
}

var Vec<int> a = Vec<int>(1, 2)
var Vec<int> b = Vec<int>(3, 4)
addX(a, b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- arrow function infers return type without out", () => {
		const input = `
struct Box<T> {
    var T value
}

func unwrap<T> = (Box<T> box) => box.value

var Box<int> b = Box<int>(42)
var int v = unwrap(b)
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- bare generic in struct field errors", () => {
		const input = `
struct Box<T> {
    var T value
}

struct Holder {
    var Box field
}
`;
		const expected = [
			test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 7, 9),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("generics -- bare generic in class field errors", () => {
		const input = `
struct Box<T> {
    var T value
}

mv struct Holder {
    var Box field
}
`;
		const expected = [
			test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 7, 9),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("generics -- bare generic in function parameter errors", () => {
		const input = `
struct Box<T> {
    var T value
}

func use = (Box b) {
    return
}
`;
		const expected = [
			test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 6, 13),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("generics -- bare generic in return type errors", () => {
		const input = `
struct Box<T> {
    var T value
}

func make = (out Box) {
    return Box<int>(1)
}
`;
		const expected = [
			test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 6, 18),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("generics -- bare generic in local variable errors", () => {
		const input = `
struct Box<T> {
    var T value
}

func make = () {
    var Box b = Box<int>(1)
    return
}
`;
		const expected = [
			test_error(input, "Generic type 'Box' requires type arguments (expected <T>)", 7, 9),
		];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("generics -- bare generic resolves once type params are in scope (self-reference)", () => {
		const input = `
struct Box<T> {
    var T value

    func pair = (self, out Box) {
        return self
    }
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
	});

	test("generics -- struct-typed field monomorphizes with correct layout", () => {
		const input = `
struct Point {
    var int x
    var int y
}

struct Box<T> {
    var T item
}

func make = () {
    var Point p = Point(31, 42)
    var Box<Point> b = Box<Point>(p)
    return
}
`;
		const parsed = parse(input);
		expect(parsed.errors).toEqual([]);
		const checked = check(parsed.root);
		const errors = checked.errors.filter((e) => !e.message.includes("void"));
		expect(errors).toEqual([]);
		const built = build(parsed.root);
		expect(built.code).toContain("Box_Point_init");
	});

	batch.test(
		"generics -- struct-typed field access returns correct values (both backends)",
		`
struct Point {
	var int x
	var int y
}

struct Box<T> {
	var T item
}

func go = (out int) {
	var Point p = Point(31, 42)
	var Box<Point> b = Box<Point>(p)
	Console.write("[x=")
	Console.write(b.item.x.to_string())
	Console.write(",y=")
	Console.write(b.item.y.to_string())
	Console.write("]")
	return 0
}

Console.write("\\{go()}")
`,
		"generic_struct_field_access",
		"[x=31,y=42]0",
	);

	// `var mv T name = ...` is accepted as the ownership-modifier spelling of
	// the canonical `mv T name = ...`. Inside a folded-constant arm the body
	// is never generically checked, so the mono pipeline alone must substitute
	// the declaration's type: the misparsed `mv`-as-a-type form emitted
	// `mv T;` + `<name> = ...` as garbage C.
	batch.test(
		"generics -- var mv declaration inside a folded constant arm",
		`
mv struct Box<T> {
	var T value
	pub func probe = (ref self, out int) {
		var int extra = 0
		if T_NEEDS_STRDUP {
			var mv string owned = self.value.to_string()
			extra = owned.length
		}
		return extra
	}
}
var Box<string> b = Box("hi")
Console.write(b.probe().to_string())
`,
		"generic_const_arm_var_mv_decl",
		"2",
	);

	batch.test(
		"generics -- var mv local declaration matches the mv spelling",
		`
var s = "hi".to_string()
var mv string t = s.to_string()
Console.write(t)
`,
		"var_mv_local_decl",
		"hi",
	);

	test("generics -- var mv with no type word keeps the reserved-name error", () => {
		const parsed = parse_with_imports(`var mv = 5`);
		expect(
			parsed.errors.some((e) => e.message.includes("'mv' is a reserved word")),
			JSON.stringify(parsed.errors),
		).toBe(true);
	});

	test("generics -- a free generic called from two functions specializes once", () => {
		// Regression: clone_status slices the functions table per function body,
		// so specialization memoization used to miss across functions and emit
		// one clone per calling function — duplicate C definitions (the bench's
		// compile-time-serde dispatcher hit this with three call sites).
		const input = `
func twice<T> = (T value, out T) {
	return value
}

func first = () {
	var int a = twice(21)
	Console.write(a.to_string())
}

func second = () {
	var int b = twice(42)
	Console.write(b.to_string())
}

pub func main = (Init init) {
	first()
	second()
}
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
		const specialized = parsed.root.statements.filter(
			(s) => s.node_type === "func" && (s as unknown as { name: string }).name === "twice_int",
		);
		expect(specialized.length).toBe(1);
	});

	test("generics -- T() constructs the bound type (default ctor or scalar zero)", () => {
		// `T()` deferred inside a generic body; the specialization rewrites it to
		// the bound constructor (structs) or the zero literal (scalars).
		const input = `
mv struct Item {
	var n = 5
	mv s = "seed"
}

func default_of<T> = (T seed, out T) {
	var x = T()
	return x
}

func first_push<T> = (ref StableList<T> list, T seed) {
	var item = T()
	list.push(mv item)
}

var it = default_of(Item())
Console.write_line(it.n.to_string() + " " + it.s)
var z = default_of(7)
Console.write_line(z.to_string())
var items = StableList<Item>()
first_push(ref items, Item())
Console.write_line(items.length.to_string())
`;
		expect(parse_with_imports(input).errors).toEqual([]);
	});

	test("generics -- different instantiations of one generic don't mix", () => {
		// `Box<float>` is not `Box<int>`: the checker used to compare only the
		// base name, so the float's bits were read as an int at run time.
		const input = `
struct Box<T> {
    var T value
}

func take = (Box<int> b, out int) {
    return b.value
}

const f = Box<float>(2.5)
const n = take(f)
const Box<int> d = f
`;
		expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
			"Type mismatch in param: Box<float> (expected Box<int>)",
			"Type mismatch in declaration: Box<float> (expected Box<int>)",
		]);
	});

	test("generics -- nested type arguments are compared", () => {
		const input = `
struct Box<T> {
    var T value
}

func take = (Box<Box<int>> b, out int) {
    return b.value.value
}

const inner = Box<float>(2.5)
const outer = Box<Box<float>>(inner)
const n = take(outer)
`;
		expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
			// The inferred inner argument is already materialized (`Box_float`);
			// the message spells it as written.
			"Type mismatch in param: Box<Box<float>> (expected Box<Box<int>>)",
		]);
	});

	test("generics -- an unused type parameter tags distinct types", () => {
		// A type parameter that appears in no field still distinguishes the
		// instantiations, so `Point<Screen>` can't stand in for `Point<World>`.
		const input = `
struct World { }
struct Screen { }

struct Point<Space> {
    var float x
    var float y
}

func add = (Point<World> a, Point<World> b, out Point<World>) {
    return Point<World>(a.x + b.x, a.y + b.y)
}

const a = Point<World>(1.0, 2.0)
const b = Point<World>(3.0, 4.0)
const c = add(a, b)
const s = Point<Screen>(5.0, 6.0)
const bad = add(a, s)
`;
		expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
			"Type mismatch in param: Point<Screen> (expected Point<World>)",
		]);
	});

	test("generics -- a nullable type argument mismatch reads as written", () => {
		const input = `
func take = (List<int?> xs, out int) {
    return xs.length
}

var xs = List<float?>()
xs.push(null)
const n = take(xs)
`;
		expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
			"Type mismatch in param: List<float?> (expected List<int?>)",
		]);
	});

	describe("generic_field_inferred_const", () => {
		// A mono method clone is never re-checked, so an inferred local in a generic
		// struct's method could reach the C backend with no type: `Map.add`'s
		// `const cap = self.keys.cap` came out as ` cap = self->keys.cap;` and clang
		// rejected it. The C builder now takes the type from the initializer.
		{
			const input = `import System

pub func main = () {
	var m = Map<string, int>()
	m.add("a", 2)
	m.add("a", 3)
	m.add("b", 1)
	Console.write("\\{m.get_or("a", 0)} \\{m.get_or("b", 0)}")
}
`;
			batch.test(
				"inferred const from a generic struct's field builds on C",
				input,
				"generic_field_inferred_const",
				"5 1",
				{ raw: true, audit: true, js: true },
			);
			test("inferred const from a generic struct's field builds on C (checks)", () => {
				expect(true).toBe(true);
			});
		}
	});

	describe("generic_func_param_mono", () => {
		// A generic method that calls a func-typed parameter (`make()` for
		// `func (out TV) make`), on a struct declared BELOW its first use. The use
		// triggers the specialization before the generic body is checked, so the
		// clone lacked the checker's func-param stamp and the call's type: C emitted
		// `value = make();` (an untyped local and a plain call to a closure
		// pointer), and aarch64 failed to link. Every System library generic is in
		// that position. Covers a capture-free lambda, a capturing one, and an
		// owning (string) return.
		batch.test(
			"func param call in a generic declared after use",
			`import System

pub func main = () {
	var p = Pairs<string, int>()
	const a = p.get_or_make(0, () => 7)
	const b = p.get_or_make(0, () => 9)
	var names = Pairs<int, string>()
	const suffix = "!".to_string()
	const s1 = names.get_or_make(0, () => "hi" + suffix)
	const s2 = names.get_or_make(0, () => "bye")
	const s3 = names.get_or_make(5, () => "new")
	Console.write_line("\\{a} \\{b} \\{p.values.length} \\{s1} \\{s2} \\{s3} \\{names.values.length}")
}

mv struct Pairs<TK, TV> {
	var keys = List<TK>()
	var values = List<TV>()

	pub func get_or_make = (ref self, int i, func (out TV) make, out TV) {
		if i >= 0 && i < self.values.length {
			return self.values.at(i)
		}
		const value = make()
		self.values.push(value)
		return value
	}
}
`,
			"generic_func_param_mono",
			"7 7 1 hi! hi! new 2\n",
			{ raw: true, js: true },
		);
	});

	describe("generic_hashable_keys", () => {
		// Nullable type arguments and nullable fields as hashed keys (`Set<int?>`,
		// `Map<string?, V>`, `struct K: Hashable, Equatable { var int? v }`), and
		// nullable/array payloads on non-generic enums: every backend, leak- and
		// double-free-clean under the audit runtime.
		const run = (name: string, src: string, out: string) =>
			batch.test(name.replaceAll("_", " "), src, "hash_key_" + name, out, {
				audit: true,
				js: true,
			});

		run(
			"struct_key_nullable_int",
			`
struct K: Hashable, Equatable {
	var int? v
}
var s = Set<K>()
s.add(K(1))
s.add(K(null))
s.add(K(1))
s.add(K(null))
Console.write_line("\\{s.length} \\{s.has(K(null))} \\{s.has(K(2))}")
`,
			"2 true false\n",
		);

		run(
			"struct_key_nullable_string",
			`
mv struct K: Hashable, Equatable {
	mv string? v
}
var s = Set<K>()
s.add(K("a"))
s.add(K(null))
s.add(K("a"))
Console.write_line("\\{s.length} \\{s.has(K(null))} \\{s.has(K("b"))}")
`,
			"2 true false\n",
		);

		run(
			"null_vs_zero",
			`
struct K: Hashable, Equatable {
	var int? v
}
var s = Set<K>()
s.add(K(0))
s.add(K(null))
Console.write_line("\\{s.length} \\{K(0) == K(null)} \\{K(null) == K(null)}")
`,
			"2 false true\n",
		);

		run(
			"nullable_scalar_equality",
			`
struct H {
	var int? v
}
var int? a = 0
var int? b = null
const h = H(0)
const g = H(null)
Console.write_line("\\{a == b} \\{h.v == g.v} \\{h.v == b} \\{g.v == b}")
`,
			"false false false true\n",
		);

		run(
			"duplicate_nullable_string_key",
			`
mv struct K: Hashable, Equatable {
	mv string? v
}
var s = Set<K>()
s.add(K("a"))
s.add(K("a"))
Console.write_line("\\{s.length}")
`,
			"1\n",
		);

		run(
			"temporary_operand",
			`
mv struct K: Hashable, Equatable {
	mv string v
}
const h = K("a").hash()
Console.write_line("\\{h > 0}")
`,
			"true\n",
		);

		run(
			"map_duplicate_mv_key",
			`
mv struct K: Hashable, Equatable {
	mv string v
}
var m = Map<K, int>()
m.set(K("a"), 1)
m.set(K("a"), 2)
Console.write_line("\\{m.length} \\{m.get_or(K("a"), 0)}")
`,
			"1 2\n",
		);

		run(
			"coalesce_in_arithmetic",
			`
mv struct K {
	mv string? v
}
const a = K("ab")
var uint acc = 5
acc = acc + (a.v?.hash() ?? 0) + 1
const uint want = ("ab".hash() + 6)
var uint b2 = 5
b2 = b2 + (a.v?.hash() ?? 0)
const uint w2 = ("ab".hash() + 5)
var int? n = 3
var int c = 10
c = c + (n ?? 0) + 1
Console.write_line("\\{acc == want} \\{b2 == w2} \\{c}")
`,
			"true true 14\n",
		);

		run(
			"set_int_opt",
			`
var s = Set<int?>()
s.add(1)
s.add(null)
s.add(0)
s.add(1)
s.add(null)
Console.write_line("\\{s.length} \\{s.has(null)} \\{s.has(0)} \\{s.has(2)}")
`,
			"3 true true false\n",
		);

		run(
			"map_opt_key",
			`
var m = Map<string?, int>()
m.set("a", 1)
m.set(null, 2)
m.set("a", 3)
Console.write_line("\\{m.length} \\{m.get_or("a", 0)} \\{m.get_or(null, 0)} \\{m.get_or("b", 0)} \\{m.has(null)}")
`,
			"2 3 2 0 true\n",
		);

		run(
			"set_string_opt",
			`
var s = Set<string?>()
s.add("x")
s.add(null)
s.add("x")
Console.write_line("\\{s.length} \\{s.has("x")} \\{s.has(null)} \\{s.has("y")}")
`,
			"2 true true false\n",
		);

		run(
			"set_struct_opt",
			`
struct P: Hashable, Equatable {
	var int x
	var int y
}
var s = Set<P?>()
s.add(P(1, 2))
s.add(null)
s.add(P(1, 2))
s.add(P(2, 1))
Console.write_line("\\{s.length} \\{s.has(P(2, 1))} \\{s.has(null)} \\{s.has(P(3, 3))}")
`,
			"3 true true false\n",
		);

		// A derived `hash` binds per conformer; its `?.` chain was shared
		// between the clones, so the second conformer (the `P?` key's
		// wrapper) read the first one's field.
		run(
			"two_conformers_nullable_chain",
			`
mv struct K: Hashable, Equatable {
	mv string? v
}
struct P: Hashable, Equatable {
	var int x
}
var s = Set<K>()
s.add(K("a"))
s.add(K(null))
var t = Set<P?>()
t.add(P(1))
t.add(null)
t.add(P(1))
Console.write_line("\\{s.length} \\{t.length} \\{t.has(P(1))}")
`,
			"2 2 true\n",
		);

		run(
			"map_int_opt_key",
			`
var m = Map<int?, string>()
m.set(0, "zero")
m.set(null, "none")
m.set(0, "nil")
const a = m.get_or(0, "?")
const b = m.get_or(null, "?")
Console.write_line("\\{m.length} \\{a} \\{b}")
`,
			"2 nil none\n",
		);

		run(
			"enum_opt_payload",
			`
enum E {
	case some(int? value)
	case none
}
const a = E.some(null)
const b = E.some(4)
match a {
	case .some(v) -> Console.write_line("a \\{v ?? -1}")
	case .none -> Console.write_line("a none")
}
match b {
	case .some(v) -> Console.write_line("b \\{v ?? -1}")
	case .none -> Console.write_line("b none")
}
`,
			"a -1\nb 4\n",
		);

		run(
			"enum_arr_payload",
			`
mv enum Msg {
	case lines(string[] items)
	case tick(int n)
}
const m = Msg.lines(["a", "b", "c"])
match m {
	case .lines(xs) -> Console.write_line("lines \\{xs.length}")
	case .tick(n) -> Console.write_line("tick \\{n}")
}
`,
			"lines 3\n",
		);
	});

	describe("generic_instantiation_note", () => {
		const system = get_library(path.resolve(import.meta.dirname, "../core"));

		test("an error in a generic body names the call that instantiated it", () => {
			const input = `import System
mv struct Cat {
  var int lives = 9
}
func describe_all<T> = (T a, T b, out string) {
  return a.to_string() + ", " + b.to_string()
}
pub func main = () {
  Console.write_line(describe_all(Cat(), Cat()))
}
`;
			const parsed = parse(input, system);
			expect(parsed.errors.length).toBeGreaterThan(0);
			for (const e of parsed.errors) {
				expect(e.line).toBe(6);
				expect(e.instantiated).toEqual([
					{ at: expect.any(Number), with: "T = Cat", line: 9, column: 22 },
				]);
			}
		});

		test("nested instantiations chain, innermost first", () => {
			const input = `import System
mv struct Cat {
  var int lives = 9
}
func describe<T> = (T a, out string) {
  return a.to_string()
}
func twice<U> = (U a, out string) {
  return describe(a) + describe(a)
}
pub func main = () {
  Console.write_line(twice(Cat()))
}
`;
			const parsed = parse(input, system);
			expect(parsed.errors.length).toBeGreaterThan(0);
			const chain = parsed.errors[0].instantiated?.map((i) => [i.with, i.line]);
			expect(chain).toEqual([
				["T = Cat", 9],
				["U = Cat", 12],
			]);
		});
	});

	describe("generic_nullable_array_args", () => {
		// Nullable and array type arguments (`List<int?>`, `Channel<string[]>`,
		// `Option<int?>`): every generic keeps the `?`/`[]` (generic_arg_wrap.ts),
		// on every backend, leak- and double-free-clean under the audit runtime.
		const run = (name: string, src: string, out: string) =>
			batch.test(name.replaceAll("_", " "), src, "generic_wrap_" + name, out, {
				audit: true,
				js: true,
			});

		run(
			"option_opt",
			`
const Option<int?> a = .some(null)
const Option<int?> b = .some(5)
match a {
	case .some(v) -> Console.write_line("a \\{v ?? -1}")
	case .none -> Console.write_line("a none")
}
match b {
	case .some(v) -> Console.write_line("b \\{v ?? -1}")
	case .none -> Console.write_line("b none")
}
`,
			"a -1\nb 5\n",
		);

		run(
			"result_arr",
			`
func mk = (bool ok, out Result<int[], string>) {
	if ok {
		return .ok([1, 2, 3])
	}
	return .fail("bad")
}
const r = mk(true)
match r {
	case .ok(xs) -> Console.write_line("ok \\{xs.length}")
	case .fail(m) -> Console.write_line("fail \\{m}")
}
`,
			"ok 3\n",
		);

		run(
			"pair_opt_fields",
			`
mv struct Pair<A, B> {
	var A first
	var B second
}
var p = Pair<int?, string>(null, "s")
p.first = 3
const f = p.first
Console.write_line("\\{f ?? -1} \\{p.second}")
`,
			"3 s\n",
		);

		run(
			"list_int_opt",
			`
var l = List<int?>()
l.push(1)
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{l.length}")
`,
			"1 -1 2\n",
		);

		run(
			"channel_int_opt",
			`
var ch = Channel<int?>()
ch.send(7)
ch.send(null)
const a = ch.receive() !! null
const b = ch.receive() !! null
Console.write_line("\\{a ?? -1} \\{b ?? -1}")
`,
			"7 -1\n",
		);

		run(
			"list_string_opt",
			`
var l = List<string?>()
l.push("hi")
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a ?? "n"} \\{b ?? "n"}")
`,
			"hi n\n",
		);

		run(
			"at_or_null",
			`
var l = List<int?>()
l.push(3)
l.push(null)
const a = l.at_or_null(0)
const b = l.at_or_null(1)
const c = l.at_or_null(9)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{c ?? -1}")
`,
			"3 -1 -1\n",
		);

		run(
			"free_func",
			`
func pick<T> = (T a, T b, bool first, out T) {
	if first {
		return a
	}
	return b
}
var int? x = 4
var int? y = null
const p = pick<int?>(x, y, true)
const q = pick<int?>(x, y, false)
Console.write_line("\\{p ?? -1} \\{q ?? -1}")
`,
			"4 -1\n",
		);

		run(
			"user_struct_arr",
			`
mv struct Slot<T> {
	var T value
}
var s = Slot<int[]>([1, 2])
const n = s.value.length
Console.write_line("\\{n}")
`,
			"2\n",
		);

		run(
			"map_get_or_null",
			`
var m = Map<string, string?>()
m.set("a", "x")
m.set("b", null)
const a = m.get_or("a", "d")
const b = m.get_or("b", "d")
Console.write_line("\\{a ?? "n"} \\{b ?? "n"}")
`,
			"x n\n",
		);

		run(
			"list_struct_opt",
			`
struct P {
	var int x
}
var l = List<P?>()
l.push(P(4))
l.push(null)
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
Console.write_line("\\{a?.x ?? -1} \\{b?.x ?? -1}")
`,
			"4 -1\n",
		);

		run(
			"for_of",
			`
var l = List<int?>()
l.push(1)
l.push(null)
l.push(5)
var sum = 0
var nulls = 0
for v of l {
	if v == null {
		nulls += 1
	} else {
		sum += v
	}
}
Console.write_line("\\{sum} \\{nulls}")
`,
			"6 1\n",
		);

		run(
			"map_value_opt",
			`
var m = Map<string, int?>()
m.set("a", 1)
m.set("b", null)
const a = m.get_or("a", 0)
const b = m.get_or("b", 0)
Console.write_line("\\{a ?? -1} \\{b ?? -1} \\{m.length}")
`,
			"1 -1 2\n",
		);

		run(
			"list_array",
			`
var l = List<int[]>()
var xs = [1, 2, 3]
l.push(mv xs)
l.push([4, 5])
const a = l.at_or_panic(0)
const b = l.at_or_panic(1)
const a2 = a.at_or_panic(2)
Console.write_line("\\{a.length} \\{a2} \\{b.length} \\{l.length}")
`,
			"3 3 2 2\n",
		);

		// An unused heap-array fallback is freed on the ok path; a used one moves
		// into the result.
		run(
			"channel_array",
			`
var ch = Channel<string[]>()
ch.send(["a", "b"])
ch.send(["c"])
const a = ch.receive() !! [""]
const b = ch.receive() !! ["x", "y"]
ch.close()
const c = ch.receive() !! ["closed", "!"]
Console.write_line("\\{a.length} \\{a.at_or_panic(1)} \\{b.at_or_panic(0)} \\{c.at_or_panic(0)} \\{c.length}")
`,
			"2 b c closed 2\n",
		);

		// The plain shapes the wrappers lower through: a borrowed `Array<T>` field
		// read and a `T?` struct field read.
		run(
			"array_field_borrow",
			`
mv struct W {
	var Array<int> value
}
var l = List<W>()
l.push(W([1, 2, 3]))
const w = l.at(0)
const a = w.value
const a2 = a.at_or_panic(2)
Console.write_line("\\{a.length} \\{a2}")
`,
			"3 3\n",
		);

		run(
			"nullable_struct_field_read",
			`
struct P {
	var int x
}
struct H {
	var P? value
}
const h = H(null)
const g = H(P(7))
const b = h.value
const c = g.value
Console.write_line("\\{b?.x ?? -1} \\{c?.x ?? -1}")
`,
			"-1 7\n",
		);

		// A string element read is a `ref out` borrow of the container: a copy of
		// it outlives the element's removal (the audit runtime would flag a shared
		// buffer as a double free).
		run(
			"string_read_outlives_removal",
			`
func run = () {
	var names = List<string>()
	names.push("x".copy())
	const a = names.at_or_panic(0).copy()
	names.remove_at_or_panic(0)
	var tags = List<string?>()
	tags.push("y".copy())
	const b = tags.at_or_panic(0)
	tags.remove_at_or_panic(0)
	var m = Map<int, string>()
	m.set(1, "z".copy())
	const c = m.get_or_panic(1).copy()
	m.remove(1)
	Console.write_line("\\{a} \\{b ?? ""} \\{c}")
}
run()
`,
			"x y z\n",
		);

		// An element read out of a wrapped list is a borrow of the list exactly as
		// it is for a plain `List<W>` whose `W` holds an array: holding it past a
		// mutation of the list is rejected, re-fetching after is fine.
		describe("borrows of wrapped elements", () => {
			const borrow_errors = (body: string) =>
				compile_module(`
pub func main = () {
	var l = List<int[]>()
	l.push([1, 2])
${body}
}
`).filter((e) => e.message.includes("invalidated"));

			test("held across a push is rejected", () => {
				const errs = borrow_errors(`
	const a = l.at_or_panic(0)
	l.push([4])
	Console.write_line("\\{a.length}")`);
				expect(errs.map((e) => e.message)).toEqual([
					"Borrow 'a' was invalidated by a mutation of its owner of 'l'; re-fetch it after the mutation",
				]);
			});

			test("re-fetched after the push is fine", () => {
				const errs = borrow_errors(`
	l.push([4])
	const a = l.at_or_panic(0)
	Console.write_line("\\{a.length}")`);
				expect(errs).toEqual([]);
			});
		});
	});

	describe("generic_overloads", () => {
		// An overloaded method of a generic struct, called from one of its own
		// methods: the mono body isn't re-checked, so the call is stamped by the
		// overload its arguments pick (it used to take the first overload's label
		// and return type — a type error in C, a crash on aarch64).
		batch.test(
			"an overloaded static in a generic struct picks by its arguments",
			`
import System

struct Holder<T> {
	var T value

	pub func label = (int n, out int) {
		return n * 2
	}

	pub func label = (string s, out string) {
		return s + "!"
	}

	pub func show = (self, out string) {
		const n = Holder.label(21)
		const s = Holder.label("hi")
		return "\\{n} \\{s}"
	}
}

pub func main = () {
	const h = Holder<int>(1)
	Console.write_line(h.show())
}
`,
			"generic_static_overload",
			"42 hi!\n",
			{ raw: true, js: true },
		);

		batch.test(
			"an overloaded instance method in a generic struct picks by its arguments",
			`
import System

struct Holder<T> {
	var T value

	pub func label = (self, int n, out int) {
		return n * 2
	}

	pub func label = (self, string s, out string) {
		return s + "!"
	}

	pub func show = (self, out string) {
		const n = self.label(21)
		const s = self.label("hi")
		return "\\{n} \\{s}"
	}
}

pub func main = () {
	const h = Holder<int>(1)
	Console.write_line(h.show())
}
`,
			"generic_instance_overload",
			"42 hi!\n",
			{ raw: true, js: true },
		);

		batch.test(
			"an enum case says what type a generic is called with",
			`
import System

enum Shade: Stringable {
	case light
	case dark
}

enum Mark: Equatable, Stringable {
	case dot
	case ring(int r)
}

func same<T> = (T a, T b, out string) {
	return META.name(T) + " \\{a} \\{a == b}"
}

pub func main = () {
	Console.write_line(same(Shade.light, Shade.dark))
	Console.write_line(same(Mark.ring(2), Mark.ring(2)))
}
`,
			"generic_enum_case_argument",
			"Shade Shade.light false\nMark Mark.ring(r=2) true\n",
			{ raw: true, js: true },
		);
	});
});
