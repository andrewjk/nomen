import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("local_names");

// Names declared inside a function body: types, generics, error enums and
// consts that a sibling function declares too (labelled apart, `b_Named`),
// or that a nested function reads. Each program declares the name in two
// functions so the second one's declarations are relabelled.

describe("function-local names", () => {
	batch.test(
		"a lambda's return type names its body's relabelled struct",
		`
import System

func a = () {
	mv struct Named {
		mv string name
		var int hits
	}
	const n = Named("y", 2)
	Console.write("\\{n.name}:\\{n.hits} ")
}

func b = () {
	mv struct Named {
		mv string name
		var int hits
	}
	var func (Named, out Named) touch = func (n, out Named) {
		return Named(n.name.copy(), n.hits + 1)
	}
	const x = touch(Named("x", 1))
	Console.write("\\{x.name}:\\{x.hits}")
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_lambda_return",
		"y:2 x:2",
		{ raw: true },
	);

	batch.test(
		"a nested function reads its parent's literal consts",
		`
import System

func run = () {
	const uint64 MAX = 18446744073709551615
	const LIMIT = 7
	const NAME = "hi"
	const R = 2.5

	func triple = (int v, out int) {
		return v * step + LIMIT
	}

	func add_carry = (uint64 a, uint64 b, out uint64) {
		const uint64 d = a + b
		var uint64 c = 0
		if d < a {
			c = 1
		}
		return c
	}

	func greet = (out string) {
		return NAME + "!"
	}

	func area = (out float) {
		return R * R
	}

	const step = 3

	Console.write("\\{triple(12)} \\{add_carry(MAX, 1)} \\{greet()} \\{area()}")
}

pub func main = () {
	run()
}
`,
		"local_names_nested_const",
		"43 1 hi! 6.25",
		{ raw: true },
	);

	batch.test(
		"a struct field default reads a literal const of its body",
		`
import System

func run = () {
	const int INF = 2147483647
	struct Box {
		var int hi = INF
	}
	const b = Box()
	Console.write("\\{b.hi}")
}

pub func main = () {
	run()
}
`,
		"local_names_field_default_const",
		"2147483647",
		{ raw: true },
	);

	batch.test(
		"a local generic named like a library type leaves the library one usable",
		`
import System

func a = () {
	mv struct Counter {
		var int value
	}
	const b = Box<Counter>(Counter(1))
	Console.write("\\{b.value} ")
}

func c = () {
	struct Box<T> {
		var T v
	}
	const bi = Box<int>(2)
	Console.write("\\{bi.v}")
}

pub func main = () {
	a()
	c()
}
`,
		"local_names_shadowed_library_generic",
		"1 2",
		{ raw: true },
	);

	batch.test(
		"same-named local generic functions specialize apart",
		`
import System

func a = () {
	func first<T> = (T[] xs, T fallback, out T) => xs.at_or(0, fallback)
	Console.write("\\{first([4], 0)} ")
}

func b = () {
	func first<T> = (T[] xs, T fallback, out T) => xs.at_or(1, fallback)
	const xs = [7, 8]
	Console.write("\\{first(xs, 0)} \\{first([9, 6], 0)}")
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_generic_functions",
		"4 8 6",
		{ raw: true },
	);

	batch.test(
		"a local generic struct's field names a sibling local generic",
		`
import System

func a = () {
	struct Leaf {
		var value = 0
	}
	mv struct Holder<T> {
		var items = StableList<T>()
	}
	var inner = Holder<Leaf>()
	inner.items.push(Leaf())
	Console.write("\\{inner.items.length} ")
}

func b = () {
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
	w.h.items.push(Leaf())
	Console.write("\\{w.h.items.length}")
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_nested_generic_field",
		"1 2",
		{ raw: true },
	);

	batch.test(
		"local error enums in results and task error sets",
		`
import System

func a = () {
	error FetchError {
		case notfound
	}
	func fetch = (int n, out int ! FetchError) {
		if n == 0 {
			return .notfound
		}
		return n + 1
	}
	func run = (int n, out int ! FetchError, Cancelled) {
		async {
			var t = Coroutine(fetch(n)).start()
			const r = t.result()!
			return r
		}
	}
	Console.write("\\{run(41) !! 0} \\{run(0) !! 99} ")
}

func b = () {
	error FetchError {
		case gone
		case other
	}
	func fetch = (out Result<int, FetchError>) {
		return .fail(.gone)
	}
	const r = fetch()
	match r {
		case .ok(v) -> Console.write("ok \\{v}")
		case .fail(_) -> Console.write("failed")
	}
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_error_enums",
		"42 99 failed",
		{ raw: true },
	);

	batch.test(
		"a local bitset as a container element",
		`
import System

func run = () {
	bitset Perm {
		case read
		case write
	}
	var perms = List<Perm>()
	perms.push(Perm.write)
	Console.write("\\{perms.contains(Perm.write)} \\{perms.contains(Perm.read)}")
}

pub func main = () {
	run()
}
`,
		"local_names_bitset_element",
		"true false",
		{ raw: true },
	);
	batch.test(
		"same-named declaration lambdas in two bodies",
		`
import System

func apply = (func (int, out int) f, int v, out int) {
	return f(v)
}

func a = () {
	var func (int, out int) add10 = (x, out int) => x + 10
	Console.write("\\{add10(1)} \\{apply(add10, 2)} ")
}

func b = () {
	var func (int, out int) add10 = (x, out int) => x + 20
	Console.write("\\{add10(1)} \\{apply(add10, 2)}")
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_lambda_bindings",
		"11 12 21 22",
		{ raw: true },
	);

	batch.test(
		"local enums in a composed error set lift and match by origin",
		`
import System

func a = () {
	error LoadError {
		case timeout
	}
	const e = LoadError.timeout
	match e {
		case .timeout -> Console.write("t ")
	}
}

func b = () {
	error LoadError {
		case timeout
		case offline
	}
	error ParseError {
		case syntax
	}
	func load = (string path, out int ! LoadError, ParseError) {
		if path == "/slow" {
			return .timeout
		}
		if path == "/bad" {
			return ParseError.syntax
		}
		return 42
	}
	func relay = (string path, out int ! LoadError, ParseError) {
		const v = load(path)!
		return v + 1
	}
	for path of ["/ok", "/slow", "/bad"] {
		match relay(path) {
			case .ok(v) -> Console.write("ok \\{v} ")
			case .fail(err) {
				match err {
					case .LoadError(_) -> Console.write("load ")
					case .ParseError(_) -> Console.write("parse ")
				}
			}
		}
	}
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_composed_errors",
		"t ok 43 load parse ",
		{ raw: true },
	);
	batch.test(
		"a fixed string array's cleanup stays in its own function",
		`
import System

func a = () {
	var s = ["x", "yy"]
	Console.write("\\{s.length} ")
}

func b = () {
	func inner = () {
		var s = ["a"]
		s = s + ["bc", "d"]
		Console.write("\\{s.length}")
	}
	inner()
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_stack_array_cleanup",
		"2 3",
		{ raw: true },
	);
	batch.test(
		"a local generic function with a local error set",
		`
import System

func a = () {
	error E {
		case bad
	}
	func pick<T> = (T value, bool ok, out T ! E) {
		if !ok {
			return .bad
		}
		return value
	}
	Console.write("\\{pick(5, true) !! 0} \\{pick(5, false) !! 1} ")
}

func b = () {
	error E {
		case bad
	}
	func pick<T> = (T value, bool ok, out T ! E) {
		if !ok {
			return E.bad
		}
		return value
	}
	Console.write("\\{pick(6, true) !! 0} \\{pick(6, false) !! 2}")
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_generic_error_set",
		"5 1 6 2",
		{ raw: true },
	);

	batch.test(
		"a local enum's payload names a relabelled local error",
		`
import System

func a = () {
	mv error ParseError {
		case eof
	}
	const e = ParseError.eof
	match e {
		case .eof -> Console.write("eof ")
	}
}

func b = () {
	mv error ParseError {
		case syntax(string message)
	}
	mv enum Wrapper {
		case err(ParseError p)
	}
	func wrap = (out Wrapper) {
		var e = ParseError.syntax("boom")
		return Wrapper.err(e)
	}
	var w = wrap()
	match w {
		case .err(p) {
			match p {
				case .syntax(message) -> Console.write("wrapped: \\{message}")
			}
		}
	}
}

pub func main = () {
	a()
	b()
}
`,
		"local_names_enum_payload",
		"eof wrapped: boom",
		{ raw: true },
	);

	batch.test(
		"a nested function passes its enclosing function's lambda var",
		`
import System

func apply = (func (int, out int) f, int x, out int) { return f(x) }

func outer = () {
	var func (int, out int) quad = (y) => y * 4
	func inner = () {
		Console.write("\\{apply(quad, 3)}")
	}
	inner()
}

pub func main = () {
	outer()
}
`,
		"local_names_nested_lambda_var",
		"12",
		{ raw: true },
	);

	batch.test(
		"a function's own type named like a System type",
		`
import System

func one = () {
	mv struct Cell {
		var int x
		var int y
	}
	var p = Box<Cell>(Cell(10, 20))
	Console.write("\\{p.x + p.y} ")
}

pub func main = () {
	one()
	struct Cell {
		var int value
	}
	const c = Cell(7)
	Console.write("\\{c.value}")
}
`,
		"local_names_system_type_name",
		"30 7",
		{ raw: true },
	);

	batch.test(
		"a static call's type argument names the function's own struct",
		`
import System

func one = () {
	mv struct Rec {
		mv string name
	}
	var q = Array<Rec>.with(Rec("q"), 2)
	Console.write("\\{q.length} ")
}

pub func main = () {
	one()
	mv struct Rec {
		mv string name
	}
	var r = [Rec("p")]
	var q = Array<Rec>.with(Rec("q"), 2)
	const rs = r + q
	var b = Array.with(Box<Rec>(Rec("b")), 2)
	Console.write(rs.at_or(2, Rec("-")).name + b.at_or_panic(1).name)
}
`,
		"local_names_static_type_arg",
		"2 qb",
		{ raw: true },
	);

	batch.test(
		"an extend and a generic call use the function's own struct",
		`
import System

func one = () {
	struct Version {
		var int major
	}
	extend struct Version {
		func bump = (ref self) {
			self.major = self.major + 1
		}
	}
	var v = Version(1)
	v.bump()
	Console.write("\\{v.major} ")
}

pub func main = () {
	one()
	struct Version {
		var int major
		var int minor

		func #op_cmp = (self, Version other, out int) {
			if self.major != other.major {
				return self.major - other.major
			}
			return self.minor - other.minor
		}
	}
	extend struct Version {
		func bump = (ref self) {
			self.minor = self.minor + 1
		}
	}
	func larger<T> = (T a, T b, out T) {
		if a > b {
			return a
		}
		return b
	}
	var top = larger(Version(1, 2), Version(2, 0))
	top.bump()
	Console.write("\\{top.major}.\\{top.minor}")
}
`,
		"local_names_extend_and_infer",
		"2 2.1",
		{ raw: true },
	);

	batch.test(
		"a local generic struct's methods name the function's own types",
		`
import System

func one = () {
	struct Pair<T> {
		var T first
	}
	error Oops {
		case bad
	}
	Console.write("\\{Pair<int>(1).first} ")
}

pub func main = () {
	one()
	error Oops {
		case code(int n)
	}
	mv struct Pair<T> {
		var T first
		var T second

		pub func map<U> = (self, func (T, out U) f, out Pair<U>) {
			return Pair<U>(f(self.first), f(self.second))
		}

		pub func fail = (self, int n, out string ! Oops) {
			const err = Oops.code(n)
			return err
		}
	}
	const p = Pair<int>(3, 4)
	const s = p.map((int x, out string) => "n\\{x}")
	const f = p.fail(7) !! "failed"
	Console.write("\\{s.first} \\{s.second} \\{f}")
}
`,
		"local_names_generic_method_types",
		"1 n3 n4 failed",
		{ raw: true },
	);

	batch.test(
		"a local generic struct's method calls a nested function",
		`
import System

pub func main = () {
	func twice = (int n, out int) {
		return n * 2
	}
	struct Plain {
		var int value
		pub func go = (self, out int) {
			return twice(self.value)
		}
	}
	struct Runner<T> {
		var T value
		pub func go = (self, int n, out int) {
			return twice(n)
		}
	}
	const p = Plain(3)
	const r = Runner<int>(1)
	Console.write("\\{p.go()} \\{r.go(5)} \\{r.value}")
}
`,
		"local_names_generic_method_nested_fn",
		"6 10 1",
		{ raw: true, js: true },
	);

	batch.test(
		"a nested function's List return over a relabelled struct is sized after its fields",
		`
import System

func one = () {
	mv struct ErrorDef {
		mv tag = ""
		var status = 0
	}
	var defs = List<ErrorDef>()
	defs.push(ErrorDef())
	Console.write("\\{defs.length} ")
}

pub func main = () {
	one()
	mv struct Matcher {
		var status = 0
		mv body_values = List<string>()
	}
	mv struct ErrorDef {
		mv tag = ""
		mv matchers = List<Matcher>()
	}
	func make_defs = (out List<ErrorDef>) {
		var ds = List<ErrorDef>()
		var i = 0
		while i < 3; i += 1 {
			var d = ErrorDef()
			d.tag = "t\\{i}"
			var m = Matcher()
			m.body_values.push("v\\{i}")
			d.matchers.push(mv m)
			ds.push(mv d)
		}
		return ds
	}
	var ds = make_defs()
	const def = ds.at_or_panic(1)
	const m = def.matchers.at_or_panic(0)
	Console.write(def.tag.copy() + " " + m.body_values.at_or_panic(0))
}
`,
		"local_names_deferred_list_return",
		"1 t1 v1",
		{ raw: true },
	);
});
