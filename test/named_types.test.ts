import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// `type Month = uint8: self >= 1 && self <= 12` names a base type and a
// constraint. Reads take the constraint as a fact, so nothing may put a value in
// a `Month` without proving it.

const MONTH = "type Month = uint8: self >= 1 && self <= 12";

const parsed = (source: string) =>
	parse_program(`import System\n\n${MONTH}\n${source}\n\npub func main = () {\n}\n`);

const errors = (source: string): string[] =>
	parsed(source).errors.map((e) => e.message.split("\n")[0]);

const codes = (source: string): (string | undefined)[] => parsed(source).errors.map((e) => e.code);

const NEED = "func need = (Month m) {\n}";

describe("a named type's constraint is a fact", () => {
	test.each([
		["a parameter", `${NEED}\nfunc f = (Month m) {\n\tneed(m)\n}`],
		["a variable", `${NEED}\nfunc f = () {\n\tvar Month m = 3\n\tneed(m)\n\tm = 12\n\tneed(m)\n}`],
		["a variable a loop writes", LOOP()],
		["a field", `${NEED}\nstruct P {\n\tvar Month m\n}\nfunc f = (P p) {\n\tneed(p.m)\n}`],
		["a result", `${NEED}\nfunc g = (out Month) {\n\treturn 3\n}\nfunc f = () {\n\tneed(g())\n}`],
		["a global", `${NEED}\nvar Month now = 4\nfunc f = () {\n\tneed(now)\n}`],
		[
			"a nullable, once it is known not to be null",
			`${NEED}
struct P {
	var Month? m = null
}
func f = (Month? m, P p) {
	if m != null {
		need(m)
	}
	const k = p.m
	if k != null {
		need(k)
	}
	need(m ?? 1)
}`,
		],
		[
			"the value of a result that may be an error",
			`${NEED}
error Bad {
	case low
}
func find = (int n, out Month ! Bad) {
	if n >= 1 && n <= 12 {
		return n as uint8
	}
	return .low
}
func f = (int n, out int ! Bad) {
	need(find(n)!)
	need(find(n) !! 5)
	const k = find(n) !! return 3
	need(k)
	return 1
}`,
		],
		[
			"a `ref` parameter, before and after the call",
			`${NEED}
func next = (ref Month m) {
	need(m)
	m = if m < 12 -> m + 1 else -> 1
}
func f = () {
	var Month m = 1
	next(ref m)
	need(m)
}`,
		],
		[
			"checked with a guard",
			`${NEED}\nfunc f = (uint8 n) {\n\tif n >= 1 && n < 13 {\n\t\tneed(n)\n\t}\n}`,
		],
		[
			"as an index",
			`func days = (Month m, out int) {
	const all = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
	return all.at(m - 1)
}`,
		],
		[
			"cast to a wider type",
			`func f = (Month m, int[] xs: xs.length > 12, out int) {\n\treturn xs.at(m as int)\n}`,
		],
		["as a divisor", "func f = (Month m, uint8 n, out uint8) {\n\treturn n / m\n}"],
		["passed as its base type", "func g = (uint8 n) {\n}\nfunc f = (Month m) {\n\tg(m)\n}"],
		[
			"with more added",
			`${NEED}\nfunc late = (Month m: m > 6) {\n\tneed(m)\n}\nfunc f = (Month m) {\n\tif m > 6 {\n\t\tlate(m)\n\t}\n}`,
		],
		[
			"of a type made from another",
			`${NEED}\ntype Late = Month: self > 6\nfunc f = (Late m) {\n\tneed(m)\n}`,
		],
		[
			"in a method added to a library type",
			`${NEED}
extend struct List<T> {
	func pick = (self, Month m, out Month) {
		need(m)
		return m
	}
}
func f = (List<int> xs) {
	need(xs.pick(3))
}`,
		],
		[
			"of a string",
			`type Name = string: self.length > 0
func first = (Name s, out char) {
	return s.at(0)
}
func f = (string s) {
	first("x")
	first(Name.check(s) ?? "none")
}`,
		],
		[
			"of a float",
			`type Share = float: self >= 0.0 && self <= 1.0
func use = (Share s) {
}
func f = (float x, Share s) {
	use(0.5)
	use(s)
	use(Share.check(x) ?? 1.0)
	if x > 0.25 && x < 0.75 {
		use(x)
	}
}`,
		],
	])("%s", (_, source) => {
		expect(errors(source)).toEqual([]);
	});

	function LOOP(): string {
		return `${NEED}
func f = (int n) {
	var Month m = 1
	var i = 0
	while i < n {
		if m < 12 {
			m += 1
		} else {
			m = 1
		}
		need(m)
		i += 1
	}
}`;
	}

	test("`type` is still a name", () => {
		expect(errors("func f = (out int) {\n\tvar type = 5\n\ttype = 6\n\treturn type\n}")).toEqual(
			[],
		);
	});

	test("a local or a type parameter may have its name", () => {
		expect(
			errors(`func f = (out int) {
	const Month = 5
	return Month
}
func id = (type Month, mv Month x, out Month) {
	return x
}`),
		).toEqual([]);
	});
});

const UNPROVED = "Parameter constraint cannot be verified: m";
const FAILS = "Parameter constraint not satisfied: m";

describe("an unproved value is rejected", () => {
	const bad = "func bad = (ref uint8 n) {\n\tn = 40\n}";
	test.each([
		["an argument", `${NEED}\nfunc f = (uint8 n) {\n\tneed(n)\n}`, UNPROVED],
		["a literal out of range", `${NEED}\nfunc f = () {\n\tneed(13)\n}`, FAILS],
		[
			"a method added to a library type",
			"extend struct List<T> {\n\tfunc pick = (self, Month m) {\n\t}\n}\nfunc f = (List<int> xs, uint8 n) {\n\txs.pick(n)\n}",
			UNPROVED,
		],
		["arithmetic on one", `${NEED}\nfunc f = (Month m) {\n\tneed(m + 1)\n}`, UNPROVED],
		[
			"a sum that wraps",
			`${NEED}\nfunc f = (uint8 n) {\n\tif n > 250 {\n\t\tneed(n + 6)\n\t}\n}`,
			UNPROVED,
		],
		[
			"a narrowing cast",
			`${NEED}\nfunc f = (int n) {\n\tif n > 0 {\n\t\tneed(n as uint8)\n\t}\n}`,
			UNPROVED,
		],
		[
			"a float cast",
			`${NEED}\nfunc f = (float x) {\n\tif x > 0.0 && x < 12.0 {\n\t\tneed(x as uint8)\n\t}\n}`,
			UNPROVED,
		],
		[
			"a check with a bad fallback",
			`${NEED}\nfunc f = (int n) {\n\tneed(Month.check(n) ?? 0)\n}`,
			UNPROVED,
		],
		[
			"a variable",
			"func f = (uint8 n) {\n\tvar Month m = n\n}",
			"Constraint cannot be verified: m",
		],
		[
			"an assignment",
			"func f = (uint8 n) {\n\tvar Month m = 1\n\tm = n\n}",
			"Constraint cannot be verified: m",
		],
		["an update", "func f = () {\n\tvar Month m = 12\n\tm += 1\n}", "Constraint not satisfied: m"],
		[
			"a result",
			"func f = (uint8 n, out Month) {\n\treturn n\n}",
			"Return constraint cannot be verified: out",
		],
		[
			"a field's first value",
			"struct P {\n\tvar Month m\n}\nfunc f = (uint8 n, out P) {\n\treturn P(n)\n}",
			UNPROVED,
		],
		[
			"a field write",
			"struct P {\n\tvar Month m\n}\nfunc f = (ref P p, uint8 n) {\n\tp.m = n\n}",
			"Constraint cannot be verified: m",
		],
		["a field's default", "struct P {\n\tvar Month m = 0\n}", "Constraint not satisfied: m"],
		[
			"a field `#init` forgets",
			"struct P {\n\tvar Month m\n\t#init = (ref self) {\n\t}\n}",
			"Field 'm' is not assigned by '#init' and has no default",
		],
		[
			"a `ref` to its base type",
			`${bad}\nfunc f = () {\n\tvar Month m = 1\n\tbad(ref m)\n}`,
			"Constraint cannot be verified: m",
		],
		[
			"a `ref` to a field",
			`${bad}\nstruct P {\n\tvar Month m\n}\nfunc f = (ref P p) {\n\tbad(ref p.m)\n}`,
			"Constraint cannot be verified: m",
		],
		[
			"an element's field",
			"struct P {\n\tvar Month m\n}\nfunc f = (uint8 n) {\n\tvar ps = List<P>()\n\tps.push(P(3))\n\tfor ref p of ps {\n\t\tp.m = n\n\t}\n}",
			"Constraint cannot be verified: m",
		],
		[
			"a captured variable",
			"func each = (func (uint8) g) {\n\tg(99)\n}\nfunc f = () {\n\tvar Month m = 3\n\teach(func (uint8 n) { m = n })\n}",
			"Constraint cannot be verified: m",
		],
		[
			"a default argument that is used",
			"func g = (Month m = 13) {\n}\nfunc f = () {\n\tg()\n}",
			FAILS,
		],
		[
			"a generic's zero value",
			"struct P {\n\tvar Month m\n}\nfunc zero = (type T, out T) {\n\treturn T()\n}\nfunc f = () {\n\tconst p = zero(P)\n}",
			FAILS,
		],
		[
			"a reflected write",
			"struct P {\n\tvar Month m\n}\nfunc zero = (type T, ref T x) {\n\t#for field of META.info(T).fields {\n\t\tfield.set(x, 0)\n\t}\n}\nfunc f = () {\n\tvar p = P(3)\n\tzero(P, ref p)\n}",
			"Constraint not satisfied: m",
		],
		[
			"a function that would lose it",
			`${NEED}\nfunc f = () {\n\tconst g = need\n}`,
			"'need' constrains 'm' (m >= 1 && m <= 12), but a function type can't carry that, so calls through it wouldn't be checked --> wrap it in a lambda that checks the value first",
		],
		[
			"a conformer with a looser result",
			"trait T {\n\tfunc a = (self, out Month)\n}\nstruct S: T {\n\tfunc a = (self, out uint8) {\n\t\treturn 40\n\t}\n}",
			"Return constraint not satisfied: out",
		],
		[
			"a trait's field its conformer doesn't constrain",
			`${NEED}\ntrait T {\n\tvar Month m\n}\nstruct S: T {\n\tvar uint8 m\n}\nfunc f = (T t) {\n\tneed(t.m)\n}`,
			UNPROVED,
		],
		[
			"a global that code sets, read before that code runs",
			`${NEED}\nvar first = early()\nvar Month now = one()\nfunc one = (out Month) {\n\treturn 1\n}\nfunc early = (out int) {\n\tneed(now)\n\treturn 1\n}`,
			"'early' uses 'now', which isn't set yet when this runs --> move the declaration of 'now' above it",
		],
	])("%s", (_, source, message) => {
		expect(errors(source)).toContain(message);
	});
});

// None of these are about named types, but each gave a constrained value nothing
// had checked.
describe("a value nothing set", () => {
	const P = "struct P {\n\tvar int m: m >= 1\n\tvar int k: k >= 1\n}";

	test("a fixed array starts at zero", () => {
		expect(errors(`${P}\nfunc f = () {\n\tvar P[3] ps\n}`)).toEqual([
			"Constraint not satisfied: m",
		]);
		const nested = "struct Q {\n\tvar P p\n}";
		expect(errors(`${P}\n${nested}\nfunc f = () {\n\tvar Q[3] qs\n}`)).toEqual([
			"Constraint not satisfied: m",
		]);
	});

	test("zero may be a value it can have", () => {
		expect(errors("struct Z {\n\tvar int m: m >= 0\n}\nfunc f = () {\n\tvar Z[3] zs\n}")).toEqual(
			[],
		);
	});

	test("a struct set one field at a time", () => {
		expect(errors(`${P}\nfunc f = () {\n\tvar P p\n\tp.m = 4\n}`)).toEqual([
			"Variable 'p' is not initialized",
		]);
	});

	test("a missing key gives a zeroed struct", () => {
		expect(errors(`${P}\nfunc f = (Map<string, P> ps) {\n\tconst p = ps.get("a")\n}`)).toEqual([
			"Constraint not satisfied: m",
		]);
		expect(
			errors(`${P}\nfunc f = (Map<string, P> ps) {\n\tconst p = ps.get_or("a", P(1, 1))\n}`),
		).toEqual([]);
	});

	const MISSING =
		"Missing return: some path ends without one, so the result might break a constraint";
	test.each([
		["an `if`", "if n > 0 {\n\t\treturn 3\n\t}"],
		["a `switch`", "switch {\n\t\tcase n > 1 {\n\t\t\treturn 3\n\t\t}\n\t}"],
		["a `match` on ranges", "match n {\n\t\tcase 1..=2 {\n\t\t\treturn 3\n\t\t}\n\t}"],
		["a loop", "while n > 3 {\n\t\treturn 3\n\t}"],
		[
			"a loop with a way out",
			"while true {\n\t\tif n > 3 {\n\t\t\tbreak\n\t\t}\n\t}\n\tif n > 9 {\n\t\treturn 3\n\t}",
		],
	])("%s that may not return", (_, body) => {
		expect(errors(`func f = (int n, out Month) {\n\t${body}\n}`)).toEqual([MISSING]);
	});

	test.each([
		["both sides of an `if`", "if n > 0 {\n\t\treturn 3\n\t} else {\n\t\treturn 4\n\t}"],
		["an endless loop", "while true {\n\t\tif n > 3 {\n\t\t\treturn 3\n\t\t}\n\t}"],
		["a panic", 'if n > 0 {\n\t\treturn 3\n\t}\n\tpanic("no")'],
	])("%s returns", (_, body) => {
		expect(errors(`func f = (int n, out Month) {\n\t${body}\n}`)).toEqual([]);
	});
});

describe("where a named type can't be used", () => {
	test.each([
		["a list's elements", "func f = (List<Month> ms) {\n}"],
		["an array's elements", "func f = (Month[] ms) {\n}"],
		["a tuple", "func f = (out [Month, int]) {\n\treturn [1, 2]\n}"],
		["a function type", "func f = (func (Month) g) {\n}"],
		["a cast", "func f = (uint8 n) {\n\tconst m = n as Month\n}"],
		["a constructor", "func f = () {\n\tconst m = Month(5)\n}"],
		["another method", "func f = () {\n\tconst m = Month.parse(5)\n}"],
		[
			"a type argument",
			"func z = (type T, out T) {\n\treturn T()\n}\nfunc f = () {\n\tconst m = z(Month)\n}",
		],
		["an enum's payload", "enum E {\n\tcase on(Month m)\n}"],
	])("%s", (_, source) => {
		expect(codes(source)).toContain("named_type_not_allowed_here");
	});
});

describe("declaring a named type", () => {
	test.each([
		["no constraint", "type A = uint8", "named_type_needs_constraint"],
		["a base that isn't a number or string", "type A = bool: self == true", "named_type_base"],
		["itself as its base", "type A = A: self > 1", "named_type_base"],
		["a cycle", "type A = B: self > 1\ntype B = A: self > 1", "named_type_base"],
		["no value it could have", "type A = uint8: self > 255", "named_type_has_no_values"],
		["`||`", "type A = int: self > 5 || self < 3", "named_type_constraint"],
		["a variable", "type A = int: self > n", "named_type_constraint"],
		[
			"a name twice",
			"type A = int: self > 1\ntype A = int: self > 2",
			"named_type_already_declared",
		],
		[
			"a struct's name",
			"struct A {\n\tvar int x\n}\ntype A = int: self > 1",
			"named_type_already_declared",
		],
		["inside a function", "func f = () {\n\ttype A = int: self > 1\n}", "cannot_appear_here"],
	])("%s", (_, source, code) => {
		expect(codes(source)).toContain(code);
	});

	test("a constant may be a limit", () => {
		expect(errors("const TOP = 10\ntype A = int: self >= -5 && self < TOP * 2")).toEqual([]);
	});
});

describe("a match on every value", () => {
	const f = (arms: string) =>
		errors(
			`type Q = int: self >= 1 && self <= 3\nfunc f = (Q q, out int) {\n\tmatch q {\n${arms}\n\t}\n}`,
		);
	const arm = (pattern: string) => `\t\tcase ${pattern} {\n\t\t\treturn 1\n\t\t}`;

	test("needs no `case _`", () => {
		expect(f([arm("1"), arm("2"), arm("3")].join("\n"))).toEqual([]);
		expect(f([arm("3"), arm("1, 2")].join("\n"))).toEqual([]);
		expect(f([arm("1..3"), arm("3")].join("\n"))).toEqual([]);
	});

	test("one missing", () => {
		expect(f([arm("1"), arm("3")].join("\n"))).toEqual([
			"Non-exhaustive match: missing cases — add a 'case _' arm",
		]);
	});

	test("one behind a guard", () => {
		expect(
			errors(`type Q = int: self >= 1 && self <= 3
func f = (Q q, int k, out int) => match q {
	case 1 -> 1
	case 2 && k > 5 -> 2
	case 3 -> 3
}`),
		).toEqual([
			"Non-exhaustive match: the guarded or refined arms leave values unmatched — add an arm for them (or 'case _')",
		]);
	});
});

describe("named types run", () => {
	const batch = output_batch("named_types");

	batch.test(
		"check, match and update",
		`import System

${MONTH}
type Name = string: self.length > 0
type Share = float: self >= 0.0 && self <= 1.0
type Step = int: self >= -1 && self <= 1

struct Date {
	var Month month
	var Month? other = null
	func next = (ref self) {
		self.month = if self.month < 12 -> self.month + 1 else -> 1
	}
}

func days = (Month m, out int) {
	match m {
		case 2 {
			return 28
		}
		case 4, 6, 9, 11 {
			return 30
		}
		case 1, 3, 5, 7, 8, 10, 12 {
			return 31
		}
	}
}

func word = (Step s, out string) => match s {
	case -1 -> "back"
	case 0 -> "stay"
	case 1 -> "on"
}

func parse_month = (int n, out Month?) {
	const m = Month.check(n) ?? return null
	return m
}

pub func main = () {
	for n of [0, 1, 12, 13, 257, -255] {
		const m = parse_month(n)
		if m == null {
			Console.write("\\{n}:no ")
		} else {
			Console.write("\\{n}:\\{days(m)} ")
		}
	}
	var date = Date(11)
	date.next()
	Console.write("\\{date.month} ")
	date.next()
	date.other = date.month
	Console.write("\\{date.month} \\{date.other ?? 9} ")
	Console.write("\\{word(-1)} \\{word(Step.check(7) ?? 0)} \\{word(1)} ")
	const empty = ""
	Console.write("\\{Name.check(empty) ?? "none"} \\{Name.check("ann") ?? "none"} ")
	Console.write("\\{Share.check(1.5) == null} \\{Share.check(0.5) ?? 0.0}")
}`,
		"named_types_run",
		"0:no 1:31 12:31 13:no 257:no -255:no 12 1 1 back stay on none ann true 0.5",
		// (A named type can only be declared at the top level of a file.)
		{ js: true, raw: true, alone: true },
	);
});
