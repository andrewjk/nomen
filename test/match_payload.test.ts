import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch.ts";
import { parse_raw } from "./parse_with_imports.ts";

// A `match` arm that changes a struct or enum payload changes the matched
// value. The backends once bound every payload as a shallow copy, so the
// change was lost, and a payload that owned a buffer leaked or freed it twice.
describe("changing a match payload", () => {
	const batch = output_batch("match_payload");

	const NODE = `
mv struct Node {
	var int n = 0
	mv kids = List<int>()
	mv name = ""
	pub func grow = (ref self, int by) {
		self.n += by
		self.kids.push(by)
		self.name = "n\\{self.n}"
	}
}

mv enum Pick {
	case some(Node node)
	case pair(int id, Node node)
	case none
}

func show = (Pick p) {
	match p {
		case .some(b) -> Console.write("\\{b.n}/\\{b.kids.length}/\\{b.name} ")
		case .pair(id, b) -> Console.write("\\{id}:\\{b.n}/\\{b.kids.length}/\\{b.name} ")
		case .none -> Console.write("none ")
	}
}

func set_node = (ref Node node) {
	node.n = 40
	node.kids.push(4)
}
`;
	const run = (title: string, body: string, name: string, expected: string) =>
		batch.test(title, NODE + body, name, expected, { js: true });

	run(
		"through a method, a field, a nested collection and a ref argument",
		`
var p = Pick.some(Node())
match p {
	case .some(b) {
		b.grow(1)
		b.grow(2)
	}
	case _ -> Console.write("")
}
show(p)
match p {
	case .some(b) {
		b.n += 7
		b.name = "field"
	}
	case _ -> Console.write("")
}
show(p)
match p {
	case .some(b) -> b.kids.push(9)
	case _ -> Console.write("")
}
show(p)
match p {
	case .some(b) {
		set_node(ref b)
	}
	case _ -> Console.write("")
}
show(p)
`,
		"payload_changes",
		"3/2/n3 10/2/field 10/3/field 40/4/field ",
	);

	run(
		"a payload after a scalar one, in a loop",
		`
var p = Pick.pair(7, Node())
for i of 0..5 {
	match p {
		case .pair(id, b) -> b.grow(id + i)
		case _ -> Console.write("")
	}
}
show(p)
`,
		"payload_loop",
		"7:45/5/n45 ",
	);

	// (aarch64 and JS never matched a case without data written this way.)
	run(
		"cases named in full",
		`
func kind = (Pick p, out int) {
	return match p {
		case Pick.none -> 1
		case Pick.pair(id, b) -> id + b.n
		case Pick.some(b) -> b.n + 100
	}
}
const some = Pick.some(Node())
const pair = Pick.pair(7, Node())
const none = Pick.none
Console.write("\\{kind(some)} \\{kind(pair)} \\{kind(none)}")
`,
		"payload_full_names",
		"100 7 1",
	);

	run(
		"replacing the payload whole",
		`
var p = Pick.some(Node())
match p {
	case .some(b) {
		b.grow(1)
		b = Node()
		b.grow(5)
	}
	case _ -> Console.write("")
}
show(p)
`,
		"payload_replace",
		"5/1/n5 ",
	);

	run(
		"of a field, a ref parameter and ref self",
		`
mv struct State {
	mv pick = Pick.none
	func touch = (ref self) {
		match self.pick {
			case .some(b) -> b.grow(1)
			case _ -> Console.write("")
		}
	}
}
func touch_state = (ref State state) {
	match state.pick {
		case .some(b) -> b.grow(10)
		case _ -> Console.write("")
	}
}
func touch_pick = (ref Pick pick) {
	match pick {
		case .some(b) -> b.grow(100)
		case _ -> Console.write("")
	}
}
var s = State()
s.pick = Pick.some(Node())
s.touch()
touch_state(ref s)
touch_pick(ref s.pick)
match s.pick {
	case .some(b) -> Console.write("\\{b.n}/\\{b.kids.length}/\\{b.name}")
	case _ -> Console.write("none")
}
`,
		"payload_places",
		"111/3/n111",
	);

	run(
		"of a call's result, and returning out of the arm",
		`
func make = (mv out Pick) {
	return Pick.some(Node())
}
func total = (out int) {
	match make() {
		case .some(b) {
			b.grow(3)
			b.grow(4)
			return b.n * 10 + b.kids.length
		}
		case _ {
			return -1
		}
	}
}
Console.write("\\{total()}")
`,
		"payload_temporary",
		"72",
	);

	run(
		"of a payload that is an enum itself",
		`
mv enum Outer {
	case inner(Pick pick)
	case empty
}
var o = Outer.inner(Pick.some(Node()))
match o {
	case .inner(p) {
		match p {
			case .some(b) -> b.grow(6)
			case _ -> Console.write("")
		}
	}
	case .empty -> Console.write("")
}
match o {
	case .inner(p) -> show(p)
	case .empty -> Console.write("empty")
}
`,
		"payload_nested",
		"6/1/n6 ",
	);

	run(
		"of a list element",
		`
var ps = List<Pick>()
ps.push(Pick.some(Node()))
if ps.length > 0 {
	ref pick = ps.at(0)
	match pick {
		case .some(b) -> b.grow(8)
		case _ -> Console.write("")
	}
	show(ps.at(0))
}
`,
		"payload_list_element",
		"8/1/n8 ",
	);

	run(
		"the same name binds a copy in the next arm",
		`
mv enum Mixed {
	case node(Node v)
	case num(int v)
}
func step = (ref Mixed m, out int) {
	match m {
		case .node(v) {
			v.grow(2)
			return v.n
		}
		case .num(v) {
			v += 1
			return v
		}
	}
}
var a = Mixed.node(Node())
var b = Mixed.num(4)
Console.write("\\{step(ref a)} \\{step(ref a)} \\{step(ref b)} \\{step(ref b)}")
`,
		"payload_same_name",
		"2 4 5 5",
	);

	test("a changed payload makes the matched variable changed too", () => {
		const parsed = parse_raw(`import System
${NODE}
func main = () {
	var p = Pick.some(Node())
	match p {
		case .some(b) -> b.grow(1)
		case _ -> Console.write("")
	}
}`);
		expect(parsed.errors).toEqual([]);
		expect((parsed.warnings ?? []).filter((w) => w.message.includes("'p'"))).toEqual([]);
	});

	test("matching an element read copies the element, so it can't change", () => {
		for (const make of [
			"[Pick.some(Node()), Pick.none]",
			"List<Pick>()\n\tps.push(Pick.some(Node()))",
		]) {
			const parsed = parse_raw(`import System
${NODE}
func main = () {
	var ps = ${make}
	match ps.at_or_panic(0) {
		case .some(b) -> b.grow(1)
		case _ -> Console.write("")
	}
}`);
			expect(parsed.errors.map((e) => e.message)).toEqual([
				"Cannot call mutating method 'grow' on a const reference",
			]);
		}
	});

	batch.test(
		"the matched variable can be replaced once the payload is done with",
		`
import System
mv struct Node {
	mv string name
	mv List<int> kids
	func rename = (ref self, string s) { self.name = s.to_string() }
}
struct Pt {
	var int x
	var int y
}
mv enum Pick {
	case some(Node node)
	case two(Node a, Node b)
	case pt(Pt pt)
	case none
}
mv struct Hold {
	mv Pick pick
	mv Pick other
}
func node = (string s, mv out Node) { return Node(s + "!", List<int>()) }
pub func main = () {
	var p = Pick.some(node("a"))
	match p {
		case .some(b) {
			b.kids.push(1)
			b.rename("zz")
			b.kids.push(2)
			b.name = b.name + "k"
			Console.write("\\{b.kids.length} \\{b.name} ")
			p = Pick.pt(Pt(1, 2))
		}
		case _ -> Console.write("-")
	}
	match p {
		case .pt(w) {
			p = Pick.none
			Console.write("\\{w.x} ")
		}
		case _ -> Console.write("-")
	}
	var q = Pick.two(node("a"), node("b"))
	match q {
		case .two(a, b) {
			a.kids.push(3)
			b.rename("bb")
			b.kids.push(3)
			a.rename("aa")
			Console.write("\\{a.name}\\{b.name} \\{a.kids.length} ")
		}
		case _ -> Console.write("-")
	}
	var h = Hold(Pick.some(node("h")), Pick.none)
	match h.pick {
		case .some(b) {
			b.kids.push(1)
			h.other = Pick.some(node("o"))
			b.rename("hh")
			Console.write("\\{b.kids.length} \\{b.name} ")
		}
		case _ -> Console.write("-")
	}
	var i = 0
	while i < 3 {
		i += 1
		match p {
			case .some(b) {
				b.rename("loop\\{i}")
				Console.write(b.name + " ")
				p = Pick.none
			}
			case _ { p = Pick.some(node("n")) }
		}
	}
}
`,
		"payload_then_replace",
		"2 zzk 1 aabb 1 1 hh loop2 ",
		{ js: true, raw: true },
	);

	test("a payload can't be used after its matched variable is replaced", () => {
		const after = (arm: string, top = "") =>
			parse_raw(`import System
${NODE}
func clear = (ref Pick p) { p = Pick.none }
${top}
func main = () {
	var p = Pick.some(Node())
	match p {
		case .some(b) {
			${arm}
		}
		case _ -> Console.write("")
	}
}`).errors.map((e) => e.message);
		const replaced =
			"Borrow 'b' was invalidated by a mutation of its owner of 'p'; read it before the mutation, or match again";
		expect(after("p = Pick.none\n\t\t\tb.grow(1)")).toEqual([replaced]);
		expect(after("p = Pick.none\n\t\t\tConsole.write(b.name)")).toEqual([replaced]);
		expect(after("clear(ref p)\n\t\t\tb.grow(1)")).toEqual([replaced]);
		expect(after("b.grow(1)\n\t\t\tp = Pick.none")).toEqual([]);
		expect(
			after("while b.n < 3 {\n\t\t\t\tb.grow(1)\n\t\t\t\tp = Pick.none\n\t\t\t}")[0],
		).toContain("is invalidated later in this loop");
	});
});

test("a mv enum can't be used after it is passed with mv", () => {
	const errors = (body: string) =>
		parse_raw(`import System
mv enum Pick {
	case word(string s)
	case none
}
func take = (mv Pick p) {}
func main = () {
	var p = Pick.word("a")
	${body}
}`).errors.map((e) => e.message);
	expect(errors("take(mv p)\n\ttake(mv p)")).toEqual(["Variable 'p' used after mv"]);
	expect(errors("take(p.copy())\n\ttake(mv p)")).toEqual([]);
	expect(errors("take(mv p)\n\tp = Pick.none\n\ttake(mv p)")).toEqual([]);
});

test("a payload case on something else says so once", () => {
	const { errors } = parse_raw(`import System

pub func main = () {
	const n = 3
	match n {
		case .some(b) -> Console.write_line("some")
		case _ -> Console.write_line("other")
	}
}
`);
	expect(errors.map((e) => e.message.split("\n")[0])).toEqual([
		"Type int is not an enum or bitset",
	]);
});
