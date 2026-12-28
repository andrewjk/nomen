import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

const codes = (source: string): (string | undefined)[] =>
	parse_program(
		`import System\nimport System::Text\n\n${source}\n\npub func main = () {\n}\n`,
	).errors.map((e) => e.code);

type Case = [name: string, expected: string[], source: string];

const table = (cases: Case[]): void => {
	test.each(cases)("%s", (_, expected, source) => {
		expect(codes(source)).toEqual(expected);
	});
};

const WANT = "func want = (float x: x >= 0.0, out float) => x";
const guard = (body: string) => `${WANT}\nfunc f = (float x, bool b, out float) {\n${body}\n}`;

// NaN fails every ordered comparison, so `x < 0.0` being false says nothing.
describe("a float comparison that is false proves nothing", () => {
	table([
		[
			"a guard that exits",
			["parameter_constraint_not_verified"],
			guard("\tif x < 0.0 {\n\t\treturn 0.0\n\t}\n\treturn want(x)"),
		],
		[
			"an else",
			["parameter_constraint_not_verified"],
			guard("\tif x < 0.0 {\n\t\treturn 0.0\n\t} else {\n\t\treturn want(x)\n\t}"),
		],
		["a true comparison does", [], guard("\tif x >= 0.0 {\n\t\treturn want(x)\n\t}\n\treturn 0.0")],
		["and so does its `!`", [], guard("\tif !(x >= 0.0) {\n\t\treturn 0.0\n\t}\n\treturn want(x)")],
	]);
});

describe("a trait's field constraint", () => {
	const trait = "trait T {\n\tconst int m: m >= 0 && m < 4\n}";
	table([
		[
			"has to be on the conformer's field",
			["trait_field_constraint"],
			`${trait}\nstruct A : T {\n\tconst int m\n}`,
		],
		[
			"is a fact through the trait",
			[],
			`${trait}\nstruct A : T {\n\tconst int m: m >= 0 && m < 4\n}\nfunc f = (T t, int[4] xs, out int) {\n\treturn xs.at(t.m)\n}`,
		],
	]);

	test("the error names the trait as it was written", () => {
		const { errors } = parse_program(
			`import System\n\ntrait Tall {\n\tvar int m: m >= 0\n}\nstruct A : Tall {\n\tvar int m\n}\n\npub func main = () {\n}\n`,
		);
		expect(errors.map((e) => e.message)).toEqual([expect.stringContaining("Trait 'Tall'")]);
	});
});

describe("everything is given a value", () => {
	const two = "struct P {\n\tvar int m\n\tvar int n\n}";
	const init = (body: string, field = "var int n") =>
		`struct A {\n\t${field}\n\t#init = (ref self, bool b) {\n${body}\n\t}\n}`;
	table([
		[
			"a struct set one field at a time",
			["variable_not_initialized"],
			`${two}\nfunc f = (out int) {\n\tvar P p\n\tp.m = 4\n\treturn p.n\n}`,
		],
		[
			"a function that may end without returning",
			["missing_return"],
			"func f = (int n, out int) {\n\tif n > 3 {\n\t\treturn 3\n\t}\n}",
		],
		[
			"a function that returns on every path",
			[],
			"func f = (int n, out int) {\n\tif n > 3 {\n\t\treturn 3\n\t} else {\n\t\treturn 4\n\t}\n}",
		],
		[
			"a field `#init` may skip",
			["field_not_assigned"],
			init("\t\tif b {\n\t\t\tself.n = 4\n\t\t}"),
		],
		[
			"a field an early return skips",
			["field_not_assigned"],
			init("\t\tif b {\n\t\t\treturn\n\t\t}\n\t\tself.n = 4"),
		],
		[
			"a field both branches set",
			[],
			init("\t\tif b {\n\t\t\tself.n = 4\n\t\t} else {\n\t\t\tself.n = 5\n\t\t}"),
		],
		["a field with a default", [], init("\t\tif b {\n\t\t\tself.n = 4\n\t\t}", "var int n = 3")],
	]);
});

describe("a constraint on part of a struct field", () => {
	const types = `struct P {
	var int i
	func neg = (ref self) {
		self.i = -1
	}
	func same = (ref self {}) {
	}
}
struct R {
	var P p: p.i >= 0
}`;
	table([
		[
			"a method that may break it",
			["constraint_not_verified"],
			`${types}\nfunc f = (ref R r) {\n\tr.p.neg()\n}`,
		],
		["a method that changes nothing", [], `${types}\nfunc f = (ref R r) {\n\tr.p.same()\n}`],
		[
			"JSON decodes into it",
			[],
			`${types}\nfunc f = (string s, ref R r) {\n\tjson_decode_into(s, ref r)\n}`,
		],
	]);
});

describe("a `ref` to a number", () => {
	const types =
		"struct R {\n\tvar int pos\n\tfunc at = (ref self, ref out int) {\n\t\treturn self.pos\n\t}\n}";
	table([
		[
			"in a field",
			["ref_to_copy"],
			`${types}\nfunc f = (ref R r) {\n\tvar ref x = r.pos\n\tx = -1\n}`,
		],
		[
			"from a method",
			["ref_to_copy"],
			`${types}\nfunc f = (ref R r) {\n\tvar ref x = r.at()\n\tx = 4\n}`,
		],
		[
			"in a list",
			[],
			"func f = (ref List<int> xs: xs.length > 0) {\n\tvar ref x = xs.at(0)\n\tx = 3\n}",
		],
	]);
});

test("a slice that is valid for some values can't be verified", () => {
	const { errors } = parse_program(`import System

func f = (string doc, int i: i >= 0 && i <= doc.length, int a0) {
	var a = a0
	if a >= 0 && a < i {
		a += 2
		view s = doc.slice(a, i)
		Console.write_line("\\{s}")
	}
}

pub func main = () {
}
`);
	expect(errors.map((e) => e.message.split("\n")[0])).toEqual([
		"Parameter constraint cannot be verified: start",
		"Parameter constraint cannot be verified: end",
	]);
});

describe("a moved name", () => {
	const types = "mv struct T {\n\tmv string s\n}\nfunc eat = (mv T t) {\n}";
	const body = (inner: string) => `${types}\nfunc f = (bool b) {\n\tconst t = T("a")\n${inner}\n}`;
	table([
		[
			"declared again in a block",
			[],
			body('\teat(mv t)\n\tfor i of 0..2 {\n\t\tconst t = T("b")\n\t\teat(mv t)\n\t}'),
		],
		[
			"moved in a block that hides it",
			[],
			body('\tif b {\n\t\tconst t = T("b")\n\t\teat(mv t)\n\t}\n\teat(mv t)'),
		],
		[
			"still moved after a block that hides it",
			["use_after_mv"],
			body('\teat(mv t)\n\tif b {\n\t\tconst t = T("b")\n\t}\n\teat(mv t)'),
		],
		[
			"moved, then hidden, in one block",
			["use_after_mv"],
			body('\tif b {\n\t\teat(mv t)\n\t\tconst t = T("b")\n\t}\n\teat(mv t)'),
		],
	]);
});

describe("a borrow from a method", () => {
	const program = (change: string, label = "return self.name") => `mv struct H {
	mv string name
	mv string other
	func label = (self, bool b, out view string) {
		${label}
	}
}
func f = () {
	var h = H("a", "b")
	view l = h.label(true)
	${change}
	Console.write("\\{l}")
}`;
	table([
		["lasts while another field changes", [], program('h.other = "c".copy()')],
		[
			"ends when its field changes",
			["borrow_invalidated_mutation"],
			program('h.name = "c".copy()'),
		],
		[
			"ends when the whole struct changes",
			["borrow_invalidated_mutation"],
			program('h = H("x", "y")'),
		],
		[
			"ends when either field it may return changes",
			["borrow_invalidated_mutation"],
			program('h.other = "c".copy()', "if b { return self.other }\n\t\treturn self.name"),
		],
	]);
});

const batch = output_batch("named_and_moved");
batch.test(
	"a local variable hides a function it is used beside",
	`import System
func step = (int n, out int) {
	return n + 1
}

func twice = (int twice, out int) {
	if twice > 4 { return twice }
	return twice(twice * 2)
}

pub func main = () {
	var total = 0
	for step of 0..2 {
		total += step(step)
	}
	Console.write("\\{total}")
	const step = step(5)
	Console.write("\\{step} \\{twice(1)}")
}
`,
	"hidden_function",
	"36 8",
	// Own program: its file-scope functions are what is hidden.
	{ js: true, raw: true, alone: true },
);

batch.test(
	"a variable named like an enum",
	`import System
enum Shade {
	case light
	case dark
}

struct Bx {
	var int light
}

func f = (Bx Shade, out int) {
	return Shade.light
}

pub func main = () {
	Console.write("\\{f(Bx(7))}")
	const Shade = Bx(9)
	Console.write("\\{Shade.light}")
	const xs = [Shade.light, 3]
	Console.write("\\{xs.at(0)}")
	var ys = [0, 0]
	ys.set(0, Shade.light)
	const z = Shade.light + 1
	Console.write("\\{ys.at(0)} \\{z}")
	if Shade.light == 9 {
		Console.write("nine")
	}
}
`,
	"enum_named_variable",
	"7999 10nine",
	// Own program: the enum has to be at file scope.
	{ js: true, raw: true, alone: true },
);

batch.test(
	"a library type through a trait an `extend` gives it",
	`import System

trait Shown {
	func shown = (self, out string)
	func twice = (self, out string) {
		return "\\{self.shown()}\\{self.shown()}"
	}
}

extend struct List<T> : Shown {
	func shown = (self, out string) {
		return "list of \\{self.length}"
	}
}

extend struct Map<TK, TV> : Shown {
	func shown = (self, out string) {
		return "map of \\{self.length}"
	}
}

extend struct StringBuilder : Shown {
	func shown = (self, out string) {
		return "builder"
	}
}

struct Own : Shown {
	var int n

	func shown = (self, out string) {
		return "own \\{self.n}"
	}
}

func show = (Shown s) {
	Console.write_line(s.shown())
	Console.write_line(s.twice())
}

pub func main = () {
	var xs = List<int>()
	xs.push(4)
	show(xs)
	Console.write_line(xs.twice())
	const ys = xs.copy()
	show(ys)
	const words = "a b c".split(" ").to_list()
	show(words)
	const m = Map<string, int>()
	show(m)
	show(StringBuilder())
	show(Own(3))
}
`,
	"extend_trait_dispatch",
	`list of 1
list of 1list of 1
list of 1list of 1
list of 1
list of 1list of 1
list of 3
list of 3list of 3
map of 0
map of 0map of 0
builder
builderbuilder
own 3
own 3own 3
`,
	// Own program: it extends library types.
	{ js: true, raw: true, alone: true },
);

batch.test(
	"a named type's elements, and constrained fields, in JSON",
	`import System
import System::Text

type Count = int: self >= 1
type Label = string: self.length > 0
type Ratio = float: self >= 0.0 && self <= 1.0

struct Pos {
	var int i = 0
}

mv struct Doc {
	var Pos p: p.i >= 0
	mv StableList<Count> counts = StableList<Count>()
	mv StableList<Label> labels = StableList<Label>()
	mv StableList<Ratio> ratios = StableList<Ratio>()
	mv StableList<Pos> spots = StableList<Pos>()
	mv StableList<int> few: few.length <= 3
}

func show = (ref Doc d) {
	Console.write_line(json_encode(ref d))
}

pub func main = () {
	const at = Pos()
	const few = StableList<int>()
	if at.i < 0 || few.length > 3 { return }
	var d = Doc(at, mv few)
	json_decode_into("{\\"p\\":{\\"i\\":4},\\"counts\\":[1,0,3,-2,5],\\"labels\\":[\\"a\\",\\"\\",\\"c\\"],\\"ratios\\":[0.5,2,1],\\"spots\\":[{\\"i\\":-7}],\\"few\\":[1,2]}", ref d)
	show(ref d)
	json_decode_into("{\\"p\\":{\\"i\\":-4},\\"counts\\":[0,8,9],\\"labels\\":[],\\"few\\":[1,2,3,4]}", ref d)
	show(ref d)
}
`,
	"json_named_elements",
	`{"p":{"i":4},"counts":[1,3,5],"labels":["a","c"],"ratios":[0.5,1.0],"spots":[{"i":-7}],"few":[1,2]}
{"p":{"i":4},"counts":[8,9],"labels":[],"ratios":[0.5,1.0],"spots":[{"i":-7}],"few":[1,2]}
`,
	// Own program: it needs `System::Text`.
	{ js: true, raw: true, alone: true },
);
