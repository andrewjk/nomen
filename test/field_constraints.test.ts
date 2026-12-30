import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// A field's constraint is true wherever the field is read. That is only safe if
// every write is checked, the first one included.

const errors = (source: string): string[] =>
	parse_program(`import System\n\n${source}\n\npub func main = () {\n}\n`).errors.map(
		(e) => e.message.split("\n")[0],
	);

const INDEX = "Parameter constraint cannot be verified: index";
const DIVISOR = "Parameter constraint cannot be verified: divisor";

/** Reads `xs` at `index`, guarded from above only. */
const reads = (fields: string, index = "r.pos", before = "") => `struct R {
	${fields}
}
func f = (ref R r, int[] xs, int n, out int) {
	${before}
	if ${index} < xs.length { return xs.at(${index}) }
	return 0
}`;

describe("a field's constraint is a fact", () => {
	test.each([
		["at least zero", reads("var int pos: pos >= 0")],
		["the other way round", reads("var int pos: 0 <= pos")],
		["one of several", reads("var int pos: pos < 9 && pos > 0")],
		["a const field", reads("const int pos: pos >= 0")],
		[
			"less than its least value",
			`struct R {
	var int pos: pos >= 2
}
func f = (R r, int[] xs, out int) {
	if r.pos < xs.length { return xs.at(r.pos - 2) }
	return 0
}`,
		],
		["through a local", reads("var int pos: pos >= 0", "p", "const p = r.pos")],
		["after a write", reads("var int pos: pos >= 0", "r.pos", "if n >= 0 { r.pos = n }")],
		[
			"of a field's field",
			`${reads("var int pos: pos >= 0")}
struct Q {
	var R r
}
func g = (Q q, int[] xs, out int) {
	if q.r.pos < xs.length { return xs.at(q.r.pos) }
	return 0
}`,
		],
		[
			"in its own method",
			`struct R {
	var int pos: pos >= 0
	func read = (self, int[] xs, out int) {
		if self.pos < xs.length { return xs.at(self.pos) }
		return 0
	}
}`,
		],
		[
			"in a generic struct",
			`struct R<T> {
	var int pos: pos >= 0
	var T t
}
func f = (R<int> r, int[] xs, out int) {
	if r.pos < xs.length { return xs.at(r.pos) }
	return 0
}`,
		],
		["against another field", reads("var int low: low >= 0\n\tvar int pos: pos >= low")],
	])("%s", (_, source) => {
		expect(errors(source)).toEqual([]);
	});

	test.each([
		["no constraint", reads("var int pos")],
		["another field's", reads("var int pos\n\tvar int other: other >= 0")],
		["one that allows less", reads("var int pos: pos >= -1")],
		["less than its least value", reads("var int pos: pos >= 0", "r.pos - 1")],
		["either of two", reads("var int pos: pos >= 0 || pos == -5")],
		["against a field that may be less", reads("var int low\n\tvar int pos: pos >= low")],
		["negated", reads("var int pos: !(pos >= 0)")],
	])("not from %s", (_, source) => {
		expect(errors(source)).toEqual([INDEX]);
	});

	test("a callee's own `self` doesn't lend its constraint", () => {
		const source = (inner: string) => `struct In {
	var int pos${inner}
	func read = (self, int[] xs, out int) {
		if self.pos < xs.length { return xs.at(self.pos) }
		return 0
	}
}
struct Out {
	var int pos: pos >= 0
	var In inner
	func read = (self, int[] xs, out int) => self.inner.read(xs)
}`;
		expect(errors(source(""))).toEqual([INDEX]);
		expect(errors(source(": pos >= 0"))).toEqual([]);
	});

	test("a divisor", () => {
		const divides = (constraint: string, by = "r.n", before = "") => `struct R {
	var int n${constraint}
	var int m
}
func f = (R r, int k, out int) {
	${before}
	return k / ${by}
}`;
		expect(errors(divides(": n > 0"))).toEqual([]);
		expect(errors(divides(": n != 0"))).toEqual([]);
		expect(errors(divides(": n < 0"))).toEqual([]);
		expect(errors(divides(": n > 0", "n", "const n = r.n"))).toEqual([]);
		expect(errors(divides(": n >= 0"))).toEqual([DIVISOR]);
		expect(errors(divides(": n != 1"))).toEqual([DIVISOR]);
		expect(errors(divides(": n > 0", "(r.n - 1)"))).toEqual([DIVISOR]);
		expect(errors(divides(": n > 0", "n", "var n = r.n\n\tn -= 1"))).toEqual([DIVISOR]);
	});
});

test("a guard on one field says nothing of another", () => {
	const divides = (guard: string, by: string) => `struct R {
	var int n
	var int m
}
func f = (R r, int k, out int) {
	if ${guard} { return k / ${by} }
	return 0
}`;
	expect(errors(divides("r.n != 0", "r.n"))).toEqual([]);
	expect(errors(divides("r.n > 0", "(r.n)"))).toEqual([]);
	expect(errors(divides("r.n != 0", "r.m"))).toEqual([DIVISOR]);
	expect(errors(divides("r.n > 0", "r.m"))).toEqual([DIVISOR]);
	expect(errors(divides("r.n > 0", "(r.m)"))).toEqual([DIVISOR]);
});

test("a generic struct's constructor checks its arguments", () => {
	const makes = (call: string) => `struct R<T> {
	var int pos: pos >= 0
	var T t
}
func f = (int n) {
	${call}
}`;
	const unproved = ["Parameter constraint cannot be verified: pos"];
	expect(errors(makes("const r = R<int>(n, 1)"))).toEqual(unproved);
	expect(errors(makes("const r = R<int>(t = 1, pos = n)"))).toEqual(unproved);
	expect(errors(makes("if n >= 0 { const r = R<int>(n, 1) }"))).toEqual([]);
});

describe("#init sets a constrained field first", () => {
	const init = (body: string, field = "pos: pos > 0", rest = "") => `struct R {
	var int other
	var int ${field}
	func show = (self, out int) => self.pos
	func setup = (ref self) {
		self.pos = 1
	}
	func #init = (ref self, int n) {
		self.other = n
		${body}
	}
}
func look = (R r, out int) => r.pos
func fill = (ref R r) {
	r.pos = 2
}${rest}`;

	test.each([
		"self.pos = 1",
		"if n > 0 { self.pos = n } else { self.pos = 1 }",
		'if n <= 0 { panic("no") }\n\t\tself.pos = n',
		"switch { case n > 5 { self.pos = n } case n < 2 { self.pos = 2 } case _ { self.pos = 3 } }",
		"match n { case 1 { self.pos = 4 } case _ { self.pos = 2 } }",
		"self.setup()\n\t\tself.other = self.pos",
		"fill(ref self)\n\t\tself.other = look(self)",
		"self.pos = if self.other > 0 -> self.other else -> 1",
	])("accepted: %s", (body) => {
		expect(errors(init(body))).toEqual([]);
	});

	const SKIPPED = expect.stringMatching(/some path through '#init' doesn't assign it/);
	test.each([
		"if n > 0 { self.pos = n }",
		"if n > 5 { return }\n\t\tself.pos = 1",
		"for i of 0..n { self.pos = 1 }",
		"switch { case n > 5 { self.pos = n } }",
		"if n > 5 { self.setup() }",
	])("skipped on some path: %s", (body) => {
		expect(errors(init(body))).toEqual([SKIPPED]);
		expect(errors(init(body, "pos: pos > 0 = 1"))).toEqual([]);
	});

	const EARLY = expect.stringMatching(/may be read before '#init' assigns it/);
	test.each([
		"self.other = self.pos\n\t\tself.pos = 1",
		"self.other = self.show()\n\t\tself.pos = 1",
		"self.other = look(self)\n\t\tself.pos = 1",
		'Console.write_line("\\{self.show()}")\n\t\tself.pos = 1',
		"const copy = self\n\t\tself.pos = 1",
		"self.pos = self.pos + 1",
	])("read too early: %s", (body) => {
		expect(errors(init(body))).toContainEqual(EARLY);
	});

	test("in a generic struct", () => {
		const source = (body: string) => `struct R<T> {
	var int pos: pos > 0
	var T t
	func #init = (ref self, T t, bool b) {
		self.t = t
		${body}
	}
}
func f = (bool b) {
	const r = R<int>(3, b)
}`;
		expect(errors(source("if b { self.pos = 4 }"))).toEqual([SKIPPED]);
		expect(errors(source("self.pos = 4"))).toEqual([]);
	});
});

test("field.accepts takes variables", () => {
	const source = (value: string) => `func put<T> = (ref T target, int n) {
	#for field of META.info(T).fields {
		if field.accepts(target, ${value}) { field.set(target, n) }
	}
}
struct R {
	var int pos: pos >= 0
}
func f = (ref R r, int n) {
	put(ref r, n)
}`;
	expect(errors(source("n"))).toEqual([]);
	expect(errors(source("n + 1"))).toContainEqual(expect.stringMatching(/takes two variables/));
});

output_batch("field_constraints").test(
	"JSON that breaks a constraint is skipped",
	`import System
import System::Text

mv struct R {
	var int pos: pos >= 0 = 1
	mv string name: name.length > 0 = "a"
	var int low = 0
	var int high: high >= low = 10
	var float share: share > 0.5 = 1.0
	var int plain = 0
}

func show = (R r) {
	Console.write_line("\\{r.pos} \\{r.name} \\{r.low} \\{r.high} \\{r.share} \\{r.plain}")
}

pub func main = () {
	var r = R()
	const bad = "{\\"pos\\":-5,\\"name\\":\\"\\",\\"low\\":3,\\"high\\":2,\\"share\\":0.1,\\"plain\\":-7}"
	json_decode_into(bad, ref r)
	show(r)
	json_decode_into("{\\"pos\\":5,\\"name\\":\\"bc\\",\\"high\\":20,\\"share\\":2.5}", ref r)
	show(r)
	// low fits once high is set, whichever comes first.
	json_decode_into("{\\"low\\":30,\\"high\\":40}", ref r)
	show(r)
	json_decode_into("{\\"high\\":2,\\"low\\":1}", ref r)
	show(r)
	json_decode_into("{\\"low\\":9,\\"high\\":8}", ref r)
	show(r)
}
`,
	"field_constraints",
	"1 a 3 10 1.0 -7\n5 bc 3 20 2.5 -7\n5 bc 30 40 2.5 -7\n5 bc 1 2 2.5 -7\n5 bc 1 8 2.5 -7",
	{ raw: true },
);

describe("a declared effect speaks only for its own field", () => {
	const program = (body: string) => `struct P {
	var int a: a >= 0 = 0
	var int b = 0
	readonly int c = 0
	func set = (ref self, int n, out: self.a += 0) {
		if self.a < 9 { self.a += 1 }
		self.b = n
	}
	func at = (self, int i: i >= 0 && i < self.a, out int) => i
	func at_c = (self, int i: i >= 0 && i < self.c, out int) => i
}
func set_b = (ref P p, int n, out: p.a += 0) { p.b = n }
func f = (ref P p, int[] xs, int i, out int) {
	var t = 0
	${body}
	return t
}`;

	test.each([
		"if i >= 0 && i < p.a { p.set(100)\n\t\treturn p.at(i) }",
		"if i >= 0 && i < p.c { p.set(100)\n\t\treturn p.at_c(i) }",
		"if p.a != 0 { p.set(0)\n\t\treturn 9 / p.a }",
		"if i >= 0 && i < p.a { for j of 0..3 { t += p.at(i)\n\t\tp.set(100) } }",
	])("kept: %s", (body) => {
		expect(errors(program(body))).toEqual([]);
	});

	const in_range = "p.b >= 0 && p.b < xs.length";
	test.each([
		[INDEX, `if ${in_range} { p.set(100)\n\t\treturn xs.at(p.b) }`],
		[INDEX, `if ${in_range} { set_b(ref p, 100)\n\t\treturn xs.at(p.b) }`],
		[INDEX, `if ${in_range} { for j of 0..3 { t += xs.at(p.b)\n\t\tp.set(100) } }`],
		[INDEX, `if ${in_range} { for j of 0..3 { p.set(100) }\n\t\treturn xs.at(p.b) }`],
		[DIVISOR, "if p.b != 0 { p.set(0)\n\t\treturn 9 / p.b }"],
	])("dropped (%s): %s", (message, body) => {
		expect(errors(program(body))).toEqual([message]);
	});
});

test("adding to a field that is at least 0 may wrap", () => {
	const adds = (body: string) => `struct R {
	const int cap: cap > 0
	var int n: n >= 0 = 0
	func add = (ref self) { ${body} }
}`;
	expect(errors(adds("if self.n < self.cap { self.n += 1 }"))).toEqual([]);
	expect(errors(adds("self.n += 1"))).toEqual(["Constraint cannot be verified: n"]);
});

test("a call may make a field zero again", () => {
	const source = (call: string) => `struct R {
	var int n = 0
	func set = (ref self, int n) { self.n = n }
	func get = (self, out int) => self.n
}
func f = (ref R r, int k, out int) {
	if r.n != 0 {
		${call}
		return k / r.n
	}
	return 0
}`;
	expect(errors(source("r.get()"))).toEqual([]);
	expect(errors(source("r.set(0)"))).toEqual([DIVISOR]);
});

test("a divisor keeps what is known of it through a wider cast only", () => {
	const source = (type: string, cast: string) => `func f = (${type} n, int k, out int) {
	if n != 0 { return k / (n as ${cast}) }
	return 0
}`;
	expect(errors(source("int32", "int"))).toEqual([]);
	// 256 becomes 0.
	expect(errors(source("int", "int8"))).toContain(DIVISOR);
});

describe("writing one field keeps what is known of the others", () => {
	const program = (body: string) => `mv struct P {
	var int a = 0
	var int b = 0
	mv xs = List<int>()
}
func f = (ref P p, int i, int n, out int) {
	${body}
	return 0
}`;

	test.each([
		"if p.a >= 0 && p.a < p.xs.length { p.b = n\n\t\treturn p.xs.at(p.a) }",
		"if i >= 0 && i < p.xs.length { p.b = n\n\t\treturn p.xs.at(i) }",
	])("kept: %s", (body) => {
		expect(errors(program(body))).toEqual([]);
	});

	test.each([
		"if p.a >= 0 && p.a < p.xs.length { p.a = n\n\t\treturn p.xs.at(p.a) }",
		"if i >= 0 && i < p.xs.length { p.xs = List<int>()\n\t\treturn p.xs.at(i) }",
		"if p.a >= 0 && p.a < p.xs.length { p = P()\n\t\treturn p.xs.at(p.a) }",
		"const k = p.a\n\tif k >= 0 && k < p.xs.length { p.a = n\n\t\treturn p.xs.at(p.a) }",
		"if i >= 0 && p.a <= p.xs.length && i < p.a { p.a = 100\n\t\tif i < p.a { return p.xs.at(i) } }",
	])("dropped: %s", (body) => {
		expect(errors(program(body))).toHaveLength(1);
	});
});

test("a guard that returns says something of both sides", () => {
	const source = (guard: string, amount = 1, before = "") => `mv struct P {
	var int size: size >= 0 = 0
	mv items = List<int>()
	func drop = (ref self, int i, int n) {
		var k = i
		if ${guard} { return }
		${before}
		self.size -= ${amount}
	}
}`;
	const unproved = ["Constraint cannot be verified: size"];
	expect(errors(source("k < 0 || k >= self.size"))).toEqual([]);
	expect(errors(source("k < 0 || k >= self.size", 1, "self.items.push(k)"))).toEqual([]);
	expect(errors(source("k < 0 || k >= self.size", 2))).toEqual(unproved);
	expect(errors(source("k < 0 && k >= self.size"))).toEqual(unproved);
	expect(errors(source("k < 0 || k > self.size"))).toEqual(unproved);
	expect(errors(source("k < 0 || k >= self.size", 1, "self.size = 0"))).not.toEqual([]);
});
