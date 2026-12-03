import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import { parse_raw } from "./parse_with_imports";
import { load_system_fn_names, load_system_struct_names, system_lib_fresh } from "./system_lib";
import test_error from "./test_error";

// TODO: I think we should automatically create two constructors:
// - only necessary fields (i.e. with no default)
// - all fields

// BUILD
describe("construction build", () => {
	test("construct empty struct", async () => {
		const input = `
struct Empty {}
var Empty e = Empty()
Console.write("ok")
`;
		await build_and_check_output(input, "construct_empty", "ok");
	});

	test("construct struct with string param", async () => {
		const input = `
mv struct Person {
  mv string name
}
var Person p = Person("Andrew")
Console.write("\\{p.name}")
`;
		await build_and_check_output(input, "construct_string_param", "Andrew");
	});

	test("construct struct with default field", async () => {
		const input = `
mv struct Person {
  mv string name
  var int age = 0
}
var Person p = Person("Bob")
Console.write("\\{p.name} \\{p.age}")
`;
		await build_and_check_output(input, "construct_default_field", "Bob 0");
	});

	test("construct struct and use field in expression", async () => {
		const input = `
struct Point {
  var int x
  var int y
}
var Point p = Point(10, 20)
const sum = p.x + p.y
Console.write("\\{sum}")
`;
		await build_and_check_output(input, "construct_field_expr", "30");
	});

	test("construct struct and modify field", async () => {
		const input = `
struct Counter {
  var int count = 0
}
var Counter c = Counter()
c.count = 5
c.count = c.count + 10
Console.write("\\{c.count}")
`;
		await build_and_check_output(input, "construct_modify_field", "15");
	});

	test("construct two instances independently", async () => {
		const input = `
struct Box {
  var int value = 0
}
var Box a = Box()
var Box b = Box()
a.value = 100
b.value = 200
Console.write("\\{a.value} \\{b.value}")
`;
		await build_and_check_output(input, "construct_two_instances", "100 200");
	});

	test("custom #init with a ref param round-trips the caller's value", async () => {
		// A `ref` init param must lower to a pointer in the synthesized
		// constructor signature AND be dereferenced at body use sites —
		// previously the signature was by-value while the call site passed
		// `&arg` (garbage read). Locked by the shared param classification
		// (classify_param) both signature sites use.
		const input = `
struct Scale {
  var int factor = 1
  pub func #init = (ref self, ref int n) {
    self.factor = n
  }
}
var int a = 7
var Scale s = Scale(ref a)
Console.write("\\{s.factor}")
`;
		await build_and_check_output(input, "construct_ref_init_param", "7");
	});
});

// ERRORS
describe("construction errors", () => {
	test("struct not found", () => {
		const input = `
const dog = Dog()
`;
		const expected = [test_error(input, "Function not found: Dog", 2, 13)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("too many parameters", () => {
		const input = `
mv struct Dog {}
const dog = Dog("Spot")
`;
		const expected = [test_error(input, "Too many parameters for function: Dog", 3, 13)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("parameters missing", () => {
		const input = `
mv struct Dog {
  mv string name
}
const dog = Dog()
`;
		const expected = [test_error(input, "Parameters missing for function: Dog", 5, 13)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("param type mismatch", () => {
		const input = `
mv struct Dog {
  mv string name
}
const dog = Dog(5)
`;
		const expected = Array(
			test_error(input, "Type mismatch in param: int (expected string)", 5, 17),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("param type mismatch -- unknown value", () => {
		const input = `
mv struct Dog {
  mv string name
}
const dog = Dog(z0)
`;
		const expected = [test_error(input, "Unknown value: z0", 5, 17)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

describe("init_field_ownership", () => {
	// A custom `#init` starts from a fresh `malloc` — the instance's fields hold
	// garbage until first written. The first `self.<field> = ...` in an init
	// body must NOT run the displaced-value destroy/free (it would reclaim
	// uninitialized memory: instant UB on construction). Later writes in the
	// same init DO displace a real value and reclaim normally, and a field with
	// a declared default holds a real value before the body — its first write
	// reclaims the default.

	describe("custom #init field assignment ownership (runtime, both backends)", () => {
		test("first write to a mv class field skips the displaced reclaim", async () => {
			await build_and_check_output(
				`
import System

pub mv struct Inner {
	pub var int v = 0
}

pub mv struct Outer {
	pub mv Inner inner
	pub mv string name

	pub func #init = (ref self) {
		self.inner = Inner()
		self.name = "x"
	}
}

pub func main = (Init init) {
	var Outer o = Outer()
	Console.write("\\{o.inner.v} \\{o.name}")
}
`,
				"init_first_write_move_field",
				"0 x",
				true,
			);
		});

		test("second write to a field reclaims the displaced value", async () => {
			await build_and_check_output(
				`
import System

pub mv struct Twice {
	pub mv string name = "start"

	pub func #init = (ref self) {
		self.name = "a"
		self.name = "b"
	}
}

pub func main = (Init init) {
	var Twice t = Twice()
	Console.write(t.name)
}
`,
				"init_second_write_reclaims",
				"b",
				true,
				{ audit: true },
			);
		});
	});
});

describe("init_overload", () => {
	describe("constructor overloading", () => {
		test("overloaded #init by param count and type", async () => {
			const input = `
struct Point {
  var int x
  var int y
  pub func #init = (ref self, int x, int y) {
    self.x = x
    self.y = y
  }
  pub func #init = (ref self, int x) {
    self.x = x
    self.y = 100
  }
  pub func #init = (ref self, string label) {
    self.x = label.length
    self.y = -1
  }
}
var Point a = Point(3, 4)
var Point b = Point(5)
var Point c = Point("hello")
Console.write("\\{a.x} \\{a.y} \\{b.x} \\{b.y} \\{c.x} \\{c.y}")
`;
			await build_and_check_output(input, "init_overload", "3 4 5 100 5 -1");
		});

		test("overloaded #init on a class", async () => {
			const input = `
mv struct Box {
  pub var int v
  pub mv string tag
  pub func #init = (ref self, int v) {
    self.v = v
    self.tag = "int"
  }
  pub func #init = (ref self, string tag) {
    self.v = -1
    self.tag = tag.copy()
  }
}
var Box a = Box(7)
var Box b = Box("str")
Console.write("\\{a.v} \\{a.tag} \\{b.v} \\{b.tag}")
`;
			await build_and_check_output(input, "init_overload_class", "7 int -1 str");
		});

		test("overloaded #init on a generic struct", async () => {
			const input = `
struct Holder<T> {
  var T item
  var int stamp
  pub func #init = (ref self, T item) {
    self.item = item
    self.stamp = 1
  }
  pub func #init = (ref self, T item, int stamp) {
    self.item = item
    self.stamp = stamp
  }
}
var Holder<int> a = Holder<int>(5)
var Holder<int> b = Holder<int>(5, 9)
Console.write("\\{a.item} \\{a.stamp} \\{b.item} \\{b.stamp}")
`;
			await build_and_check_output(input, "init_overload_generic", "5 1 5 9");
		});
	});
});

describe("init_param_abi", () => {
	// The aarch64 custom-#init prologue treated a fat `string` param as ONE
	// register slot, so every scalar param AFTER a string param read the wrong
	// register (the string's len half) and two-string inits mis-spilled both
	// halves. These pin the (ptr, len) pair ABI for custom inits on both
	// backends.

	describe("custom init param ABI", () => {
		test("class #init: scalar after a string param", async () => {
			const input = `
import System

mv struct N1 {
	mv string kind
	var int idx

	pub func #init = (ref self, string k, int i) {
		self.kind = k.copy()
		self.idx = i
	}
}

pub func main = (Init init) {
	var n = N1("c", 7)
	Console.write("\\{n.idx} \\{n.kind}\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(input, "init_abi_class_string_int", "7 c\n", true);
		});

		test("struct #init: two string params", async () => {
			const input = `
import System

pub mv struct S2 {
	pub mv string url
	pub mv string title

	pub func #init = (ref self, string u, string t) {
		self.url = u.copy()
		self.title = t.copy()
	}
}

pub func main = (Init init) {
	var r = S2("http://x", "t")
	Console.write("\\{r.url} \\{r.title}\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(input, "init_abi_struct_two_strings", "http://x t\n", true);
		});

		test("struct #init: string, int, string interleaved", async () => {
			const input = `
import System

pub mv struct P2 {
	pub mv string a
	pub var int b
	pub mv string c

	pub func #init = (ref self, string x, int k, string y) {
		self.a = x.copy()
		self.b = k
		self.c = y.copy()
	}
}

pub func main = (Init init) {
	var p = P2("aa", 9, "bb")
	Console.write("\\{p.a},\\{p.b},\\{p.c}\\n")
}
`;
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
			await build_and_check_output(input, "init_abi_struct_interleaved", "aa,9,bb\n", true);
		});
	});
});

describe("override_overloaded_init", () => {
	// A base-bearing override literal `[ .. T(args), f = v ]` is rewritten into
	// its checked base call. With several `#init`s the call must keep the
	// overload's label (and every other check stamp), and the "is a T(...)
	// parameter" rule follows the `#init` the base resolved to.

	const pair = `import System

mv struct Pair {
	mv string a = "default"
	mv string b = "bee"
	var int n = 0

	#init = (ref self, string s) {
		self.b = s.copy()
	}

	#init = (ref self, int n) {
		self.n = n
		self.b = "n"
	}
}
`;

	test("override literals construct with an overloaded #init", async () => {
		await build_and_check_output(
			`${pair}
func make = (out Pair) {
	return [ .. Pair("r"), a = "ret" ]
}

pub func main = (Init init) {
	var p = [ .. Pair("x"), a = "override" ]
	Console.write("\\{p.a} \\{p.b}\\n")
	var q = [ .. Pair(5), a = "o2" ]
	Console.write("\\{q.a} \\{q.b} \\{q.n}\\n")
	q = [ .. Pair("y"), a = "o3" ]
	Console.write("\\{q.a} \\{q.b}\\n")
	const r = make()
	Console.write("\\{r.a} \\{r.b}\\n")
}
`,
			"override_overloaded_init",
			"override x\no2 n 5\no3 y\nret r\n",
			true,
			{ js: true, audit: true },
		);
	});

	test("the #init-parameter rule follows the resolved overload", () => {
		const system = get_library(path.resolve("core"));
		const parse_errors = (body: string) =>
			parse(`${pair}\npub func main = () {\n${body}\n}\n`, system, undefined, {
				allow_internal: true,
			}).errors.map((e) => e.message);
		expect(parse_errors(`\tconst q = [ .. Pair(5), n = 6 ]`)).toEqual([
			"'n' is a Pair(...) parameter, not a [ ... ] override",
		]);
		expect(parse_errors(`\tconst p = [ .. Pair("x"), n = 6 ]`)).toEqual([]);
	});
});

describe("ctor_default_stale_flag", () => {
	// `init_expr_field_default` (aarch64 ctor field defaults) read the STALE
	// `last_result_is_heap` flag to decide whether a class's string field default
	// needed a strdup — the flag was whatever the PREVIOUS field's emission (or
	// the previous function's last statement) had left behind. A heap-setting
	// default followed by a non-flag-setting default (a grouped literal) skipped
	// the dup, stored a rodata pointer in the always-heap class field, and the
	// `<Class>_destroy` free tripped the audit (invalid free of static storage).

	describe("ctor field defaults establish a fresh ownership signal", () => {
		test("heap-setting default followed by a grouped literal (audit clean)", async () => {
			const input = `
import System

func generate = (mv out string) {
	return "heap-one"
}

mv struct C {
	mv string a = generate()
	mv string b = ("literal")
}

pub func main = () {
	var c = C()
	Console.write_line(c.a)
	Console.write_line(c.b)
}
`;
			await build_and_check_output(input, "ctor_default_stale_flag", "heap-one\nliteral\n", true);
		});
	});
});

describe("module_init", () => {
	describe("module-level statements", () => {
		test("module-level var + async compile and run in a split build", async () => {
			// Module-scope runtime statements (a class-typed `var` initialized by
			// a call, an `async { }` block) cannot live at file scope: the C
			// backend rejects the call initializer ("initializer element is not a
			// compile-time constant") and the bare compound statement, and the
			// aarch64 backend cannot even build the class declaration (its
			// storage anchor assumes a stack frame). Both backends now splice the
			// collected statements into main's body as a prologue (see
			// FOLLOWUP.md). The split (user TU + prebuilt system.o) is the shape
			// that regressed; single-TU falls back automatically.
			const input = `
import System

var ch = Channel<uint64>()

async {
	ch.send(1)
}

pub func main = () {
	var int v = (ch.receive() !! 0) as int
	Console.write_line("\\{v}")
}
`;
			const system_names = load_system_struct_names();
			const system_fn_names = load_system_fn_names();
			for (const arch of ["c", "aarch64"] as const) {
				// A STALE system object (library edit the prebuild worker never
				// rebuilt) is treated like a MISSING one: single TU — pairing a
				// stale system.o with a fresh user TU is the struct-layout-crash
				// hazard.
				// Parse per target: checking is target-specific (build() refuses a
				// tree checked for another target — see the test below).
				const parsed = parse_raw(input, { arch });
				expect(parsed.errors).toEqual([]);
				const split = system_lib_fresh(arch, true);
				const options = { arch, audit: true };
				const result = split
					? build(parsed.root, { ...options, emit_mode: "user", system_struct_names: system_names })
					: build(parsed.root, options);
				await check_output(`modlevel_split_${arch}`, result, "1\n", {
					...options,
					system_lib: split,
					system_fn_names,
				});
			}
		});

		test("a tree checked for one target can't be built for another", () => {
			const parsed = parse_raw(`import System\nConsole.write_line("hi")\n`, { arch: "c" });
			expect(parsed.errors).toEqual([]);
			expect(() => build(parsed.root, { arch: "aarch64" })).toThrow(
				/checked for "c" but is being built for "aarch64"/,
			);
		});
	});
});
