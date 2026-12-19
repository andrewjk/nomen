import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// System generic structs checked for one instantiation (check_mono_method):
// their errors are reported, so every method must check for every T.

const batch = output_batch("library_instances");

describe("System generics over owning elements", () => {
	batch.test(
		"StableList.copy clones Box elements",
		`import System

struct Pt {
	var x = 0
}

pub func main = () {
	var a = StableList<Box<Pt>>()
	a.push(Box(Pt()))
	{
		const b = a.copy()
		Console.write("\\{b.length}")
	}
	Console.write_line("\\{a.length}")
}
`,
		"stable_list_box_copy",
		"11\n",
		{ raw: true, alone: true },
	);

	batch.test(
		"StableList.copy deep-copies nested lists",
		`import System

mv struct Feature {
	mv tags = StableList<string>()
	mv kids = StableList<Leaf>()
}

mv struct Leaf {
	mv name = ""
}

pub func main = () {
	var a = StableList<Feature>()
	var f = Feature()
	f.tags.push("t".copy())
	var l = Leaf()
	l.name = "leaf".copy()
	f.kids.push(mv l)
	a.push(mv f)
	var b = a.copy()
	b.push(mv Feature())
	var c = b.copy()
	if c.length > 0 {
		ref e = c.at(0)
		e.tags.push("u".copy())
		Console.write_line("\\{e.tags.length} \\{e.kids.length}")
	}
	if a.length > 0 {
		ref e = a.at(0)
		Console.write_line("\\{e.tags.length} \\{e.kids.at_or_panic(0).name}")
	}
	Console.write_line("\\{a.length} \\{b.length} \\{c.length}")
}
`,
		"stable_list_nested_copy",
		"2 1\n1 leaf\n1 2 2\n",
		{ raw: true },
	);

	batch.test(
		"Map.copy deep-copies array, Box and struct values",
		`import System

mv struct Named {
	mv string name
	mv List<string> tags
}

pub func main = () {
	var l = Map<string, string[]>()
	l.set("a", ["q".copy(), "r".copy()])
	var c = l.copy()
	c.set("a", ["z".copy()])
	c.set("b", ["y".copy()])
	const v = l.get_or_panic("a")
	Console.write_line("\\{l.length} \\{c.length} \\{v.at_or(1, "")}")

	var o = Map<int, Box<Named>>()
	o.set(1, Box(Named("x".copy(), List<string>())))
	{
		const n = o.copy()
		Console.write("\\{n.length}")
	}
	var q = Map<int, Named>()
	q.set(1, Named("y".copy(), List<string>()))
	{
		const n = q.copy()
		Console.write("\\{n.length}")
	}
	Console.write_line("\\{o.length}\\{q.length}")
}
`,
		"map_copy_owning_values",
		"1 2 r\n1111\n",
		{ raw: true },
	);

	// The element's copy isn't synthesized yet when its List is made.
	batch.test(
		"a List of the struct that holds it copies",
		`import System

mv struct Value {
	mv name = ""
	mv items = List<Value>()
}

pub func main = () {
	var v = Value()
	var c = Value()
	c.name = "child".copy()
	v.items.push(mv c)
	{
		const other = v.items.copy()
		Console.write_line("\\{other.length} \\{other.at_or_panic(0).name}")
	}
	Console.write_line("\\{v.items.length} \\{v.items.at_or_panic(0).name}")
}
`,
		"recursive_list_copy",
		"1 child\n1 child\n",
		{ raw: true },
	);

	// aarch64 copied its own code bytes into the result.
	batch.test(
		"Map.get returns a zero struct or data enum for a missing key",
		`import System

struct Pt {
	var x = 0
	var y = 0
	var z = 0
}

mv struct Deep {
	mv items = List<int>()
	mv name = ""
}

enum Shape {
	case circle(int r)
	case square(int w, int h)
}

func probe = (Map<string, Deep> d, string key, out int) {
	return d.get(key).items.length
}

pub func main = () {
	var p = Map<string, Pt>()
	const empty = p.get("x")
	Console.write_line("\\{empty.x} \\{empty.z}")
	var one = Pt()
	one.z = 3
	p.set("k".copy(), one)
	const miss = p.get("x")
	Console.write_line("\\{miss.x} \\{miss.z} \\{p.get("k").z}")
	var d = Map<string, Deep>()
	Console.write_line("\\{probe(d, "x")}")
	var v = Deep()
	v.name = "deep".copy()
	v.items.push(1)
	d.set("k".copy(), mv v)
	Console.write_line("\\{probe(d, "x")} \\{probe(d, "k")} [\\{d.get("x").name}] \\{d.get("k").name}")
	var e = Map<string, Shape>()
	e.set("k".copy(), .square(2, 5))
	match e.get("x") {
		case .circle(r) {
			Console.write_line("circle \\{r}")
		}
		case .square(w, h) {
			Console.write_line("square \\{w} \\{h}")
		}
	}
}
`,
		"map_get_missing_struct",
		"0 0\n0 0 3\n0\n0 1 [] deep\ncircle 0\n",
		{ raw: true },
	);
});

const DECLS = `
mv struct Deep {
	mv items = List<int>()
}
mv struct NoCopy {
	var fd = 0

	func #destroy = (self) {
		Console.write("")
	}
}
trait Animal {
	func speak = (self, out string)
}
struct Pt {
	var x = 0
}
struct Line {
	view text = ""
}
enum Maybe {
	case some(int n)
	case none
}
`;

function errors(body: string): string[] {
	return parse_program(`import System\n${DECLS}\npub func main = () {\n${body}\n}\n`).errors.map(
		(e) => `${e.line}: ${e.message.split("\n")[0]}`,
	);
}

describe("System generics check for every element type", () => {
	for (const type of [
		"List<Deep>",
		"List<NoCopy>",
		"List<Animal>",
		"List<Box<Pt>>",
		"List<Maybe>",
		"List<Line>",
		"List<Task<int>>",
		"StableList<Deep>",
		"StableList<NoCopy>",
		"StableList<Animal>",
		"StableList<Box<Pt>>",
		"Tree<Box<Pt>>",
		"Map<string, Box<Pt>>",
		"Map<string, Animal>",
		"Map<string, NoCopy>",
	]) {
		test(type, () => {
			expect(errors(`\tconst a = ${type}()`)).toEqual([]);
		});
	}

	test("an undeclared type argument is an error at its line", () => {
		expect(errors("\tconst a = List<Nope>()")).toEqual(["28: Unknown type: Nope"]);
	});

	test("binding a nullable data enum needs a fallback", () => {
		expect(errors("\tconst a = List<Maybe>()\n\tconst m = a.at_or_null(0)")).toEqual([
			"29: Nullable type 'Maybe?' is not supported: enums with associated data have no separate null flag — give a fallback value ('… ?? .some_case')",
		]);
		expect(errors("\tconst a = List<Maybe>()\n\tconst m = a.at_or_null(0) ?? .none")).toEqual([]);
	});
});
