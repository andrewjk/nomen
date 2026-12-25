import { expect, describe, test } from "vite-plus/test";

import { parse_raw } from "./parse_with_imports";

// Deep-const for collections: extracting a `Box<T>` element from a const source
// yields a read-only (`is_const_ref`) reference — field writes, ref/mv
// forwarding, and mutating (`ref self`) dispatch through it are rejected.
// See FOLLOWUP.md "Deep-const for collections".

const WIDGET = `
pub mv struct Widget {
	mv string title = "default"
	pub func set_title = (ref self, string t) {
		self.title = t.copy()
	}
}
`;

/** Filter out the `.at(i)` constraint-verification noise (list length unknown). */
function filter_constraint(errors: { message: string }[]) {
	return errors.filter((e) => !e.message.includes("Parameter constraint cannot be verified"));
}

describe("deep-const — extraction from const source", () => {
	test("field write through extracted const_ref is rejected", () => {
		const input = `
import System
${WIDGET}
func leak = (List<Box<Widget>> list) {
	var w = list.at(0)
	w.title = "mutated"
}
`;
		const parsed = parse_raw(input);
		const messages = filter_constraint(parsed.errors).map((e) => e.message);
		expect(messages).toContain("Cannot mutate field of const reference: w");
	});

	test("ref param forwarding of const_ref is rejected", () => {
		const input = `
import System
${WIDGET}
func take_ref = (ref Box<Widget> w) {
	w.title = "changed"
}
func leak = (List<Box<Widget>> list) {
	take_ref(ref list.at(0))
}
`;
		const parsed = parse_raw(input);
		const messages = filter_constraint(parsed.errors).map((e) => e.message);
		expect(messages).toContain(
			"Cannot pass a const reference to ref parameter 'w' — extract from a non-const source or use a plain (copy) parameter",
		);
	});

	test("mv param forwarding of const_ref is rejected", () => {
		const input = `
import System
${WIDGET}
func take_mov = (mv Box<Widget> w) {
	w.title = "changed"
}
func leak = (List<Box<Widget>> list) {
	take_mov(mv list.at(0))
}
`;
		const parsed = parse_raw(input);
		const messages = filter_constraint(parsed.errors).map((e) => e.message);
		expect(messages).toContain(
			"Cannot pass a const reference to mv parameter 'w' — extract from a non-const source or use a plain (copy) parameter",
		);
	});

	test("mutating method dispatch on const_ref is rejected", () => {
		const input = `
import System
${WIDGET}
func leak = (List<Box<Widget>> list) {
	var w = list.at(0)
	w.set_title("x")
}
`;
		const parsed = parse_raw(input);
		const messages = filter_constraint(parsed.errors).map((e) => e.message);
		expect(messages).toContain("Cannot call mutating method 'set_title' on a const reference");
	});

	test("explicit type annotation cannot strip const_ref", () => {
		const input = `
import System
${WIDGET}
func leak = (List<Box<Widget>> list) {
	var Box<Widget> w = list.at(0)
	w.title = "mutated"
}
`;
		const parsed = parse_raw(input);
		const messages = filter_constraint(parsed.errors).map((e) => e.message);
		expect(messages).toContain("Cannot mutate field of const reference: w");
	});
});

describe("deep-const — opt-outs and escapes", () => {
	test("value-type elements are not const-ified (int list)", () => {
		const input = `
import System
func ok = (List<int> list) {
	var n = list.at(0)
	n = 5
}
`;
		const parsed = parse_raw(input);
		expect(filter_constraint(parsed.errors)).toEqual([]);
	});

	test("ref (mutable borrow) list extraction is not const-ified", () => {
		const input = `
import System
${WIDGET}
func ok = (ref List<Box<Widget>> list) {
	var Box<Widget> w = list.at(0)
	w.title = "ok"
}
`;
		const parsed = parse_raw(input);
		expect(filter_constraint(parsed.errors)).toEqual([]);
	});

	test("reading a field through const_ref is allowed", () => {
		const input = `
import System
${WIDGET}
func read = (List<Box<Widget>> list) {
	var t = list.at(0).title.copy()
	Console.write(t)
}
`;
		const parsed = parse_raw(input);
		expect(filter_constraint(parsed.errors)).toEqual([]);
	});

	// The reader's const once landed on the field's own type, so every later
	// read of a `Box<Widget>`, in any function, was const as well.
	test("a const read in one function leaves other functions alone", () => {
		const program = (reader: string) => `
import System
${WIDGET}
mv struct Shelf {
	mv widgets = Arena<Box<Widget>>()
	var ArenaRef<Box<Widget>> top = ArenaRef<Box<Widget>>()
}

func read = (Shelf shelf) {
	const Box<Widget> w = shelf.widgets.get(shelf.top)
	${reader}
}

func change = (ref Shelf shelf) {
	const Box<Widget> w = shelf.widgets.get(shelf.top)
	w.set_title("ok")
}
`;
		expect(parse_raw(program("Console.write(w.title)")).errors).toEqual([]);
		expect(parse_raw(program('w.set_title("no")')).errors.map((e) => e.message)).toEqual([
			"Cannot call mutating method 'set_title' on a const reference",
		]);
	});
});

// A plain parameter, plain `self` and a `const` local own-or-borrow a value
// that must not change through them, however deep the change is.
describe("read-only parameters, self and const locals", () => {
	const TYPES = `
import System

mv struct Leaf {
	var int v = 0
	pub func bump = (ref self {}) {
		self.v += 1
	}
}

mv enum Pick {
	case some(Leaf leaf)
	case number(int n)
	case none
}

func set_int = (ref int n) {
	n = 4
}

func set_leaf = (ref Box<Leaf> leaf {}) {
	leaf.v = 4
}
`;
	const FIELDS = `
	mv Box<Leaf> root = mv Box<Leaf>(mv Leaf())
	mv Box<Leaf>? maybe = null
	mv Leaf inline = mv Leaf()
	mv nums = List<int>()
	mv nodes = List<Box<Leaf>>()
	mv Pick pick = Pick.none
	var int i = 0
`;
	const program = {
		param: (body: string) => `${TYPES}
mv struct State {${FIELDS}}
func f = (State x) {
	${body}
}`,
		ref: (body: string) => `${TYPES}
mv struct State {${FIELDS}}
func f = (ref State x) {
	${body}
}`,
		self: (body: string) => `${TYPES}
mv struct State {${FIELDS}
	func f = (self) {
		${body.replaceAll(/\bx\./g, "self.")}
	}
}`,
		const: (body: string) => `${TYPES}
mv struct State {${FIELDS}}
func f = () {
	const x = State()
	${body}
}`,
	};
	const messages = (source: string) => parse_raw(source).errors.map((e) => e.message);

	const PARAM = "Update to const: x — declare the parameter 'ref' to change the caller's value";
	const SELF = "Cannot mutate 'self' — it is immutable; declare as 'ref self' to allow mutation";
	const direct: [string, string][] = [
		["a field passed to a ref parameter", "set_int(ref x.i)"],
		["a Box field passed to a ref parameter", "set_leaf(ref x.root)"],
		["a mutating method on a Box field", "x.root.bump()"],
		["a mutating method on an inline field", "x.inline.bump()"],
		["a mutating method on a collection field", "x.nums.push(1)"],
		["a mutating method on an element", "if x.nodes.length > 0 {\n\t\tx.nodes.at(0).bump()\n\t}"],
		["a narrowed nullable field", "if x.maybe != null {\n\t\tx.maybe.bump()\n\t}"],
		["a mutating method through a ref alias", "ref r = x.root\n\tr.bump()"],
		["a ref alias passed to a ref parameter", "ref r = x.root\n\tset_leaf(ref r)"],
		["a ref alias's field passed to a ref parameter", "ref r = x.root\n\tset_int(ref r.v)"],
		["a field moved out with swap", "mv old = x.root swap Box<Leaf>(mv Leaf())"],
	];
	for (const [title, body] of direct) {
		test(`${title} is rejected`, () => {
			expect(messages(program.param(body))).toEqual([PARAM]);
			expect(messages(program.self(body))).toEqual([SELF]);
			expect(messages(program.const(body))).toEqual(["Update to const: x"]);
			expect(messages(program.ref(body))).toEqual([]);
		});
	}

	const borrowed: [string, string, string][] = [
		[
			"a field write through a borrowed local",
			"var r = x.root\n\tr.v += 10",
			"Cannot mutate field of const reference: r",
		],
		[
			"a mutating method on a match payload",
			'match x.pick {\n\t\tcase .some(leaf) -> leaf.bump()\n\t\tcase _ -> Console.write("")\n\t}',
			"Cannot call mutating method 'bump' on a const reference",
		],
		[
			"a field write to a match payload",
			'match x.pick {\n\t\tcase .some(leaf) {\n\t\t\tleaf.v = 1\n\t\t}\n\t\tcase _ -> Console.write("")\n\t}',
			"Cannot mutate field of const reference: leaf",
		],
	];
	for (const [title, body, message] of borrowed) {
		test(`${title} is rejected`, () => {
			for (const kind of ["param", "self", "const"] as const) {
				expect(messages(program[kind](body)), kind).toEqual([message]);
			}
			expect(messages(program.ref(body))).toEqual([]);
		});
	}

	test("reads, copies and scalar payload copies still compile", () => {
		const body = `Console.write("\\{x.i} \\{x.root.v} \\{x.nums.length}")
	for node of x.nodes {
		Console.write("\\{node.v}")
	}
	var nums = x.nums.copy()
	nums.push(1)
	match x.pick {
		case .some(leaf) -> Console.write("\\{leaf.v}")
		case .number(n) {
			n += 1
			Console.write("\\{n}")
		}
		case .none -> Console.write("none")
	}`;
		for (const kind of ["param", "self", "const", "ref"] as const) {
			expect(messages(program[kind](body)), kind).toEqual([]);
		}
	});

	test("a ref alias pointed at its own value is no longer read-only", () => {
		const body = "ref r = x.root\n\tr = Box<Leaf>(mv Leaf())\n\tr.bump()";
		expect(messages(program.param(body))).toEqual([]);
	});

	test("destructuring takes the parts out of a const temporary", () => {
		expect(
			messages(`import System
func pair = (mv out [List<int>, string]) {
	return [List<int>(), "a".copy()]
}
func main = () {
	const [mv xs, s] = pair()
	Console.write("\\{xs.length} \\{s}")
}`),
		).toEqual([]);
	});

	test("an Atomic is there to be shared, so it can still change", () => {
		expect(
			messages(`import System
mv struct Server {
	var requests = Atomic<int>()
}
func handle = (Server server) {
	var _ = server.requests.fetch_add(1)
}`),
		).toEqual([]);
	});
});
