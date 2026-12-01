import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_program } from "./parse_with_imports";

// Enums declare methods, conform to traits, and derive copy / to_string /
// hash / eq (src/check/utils/enum_methods.ts).

test("methods and derived to_string, hash, copy", async () => {
	await build_and_check_output(
		`import System

pub mv enum Event: Stringable, Hashable {
	case log(string line)
	case tick(int n)

	pub func label = (self, out string) {
		return match self {
			case .log(line) -> "log \\{line.length}"
			case .tick(n) -> "tick \\{n}"
		}
	}
}

enum Shape: Stringable, Hashable {
	case rect(int w, int h)
	case dot

	func area = (self, out int) {
		return match self {
			case .rect(w, h) -> w * h
			case .dot -> 0
		}
	}
}

pub func main = () {
	const e = Event.log("hello")
	const c = e.copy()
	Console.write_line("\\{e.label()} \\{c.label()} \\{e.to_string()} \\{Event.tick(3).to_string()}")
	const s = Shape.rect(2, 3)
	Console.write_line("\\{s.area()} \\{s.to_string()} \\{Shape.dot.to_string()} \\{s.hash() == Shape.rect(2, 3).hash()} \\{s.hash() == Shape.dot.hash()}")
	var l = List<Event>()
	l.push(e.copy())
	Console.write_line("\\{l.length} \\{e.hash() == c.hash()}")
}
`,
		"enum_methods_derived",
		"log 5 log 5 Event.log(line=hello) Event.tick(n=3)\n6 Shape.rect(w=2, h=3) Shape.dot true false\n1 true\n",
		true,
		{ js: true, audit: true },
	);
});

test("Equatable compares payloads", async () => {
	await build_and_check_output(
		`import System

mv enum Tag: Hashable, Equatable {
	case name(string s)
	case id(int n)
	case none
}

enum Shape: Equatable {
	case rect(int w, int h)
	case dot
}

pub func main = () {
	const a = Tag.name("a")
	const b = Tag.name("b")
	const c = Tag.name("a")
	const s = Shape.rect(1, 2)
	Console.write_line("\\{a == b} \\{a == c} \\{a != b} \\{Tag.none == Tag.none} \\{a == Tag.none} \\{s == Shape.rect(1, 2)} \\{s == Shape.rect(3, 4)} \\{s == .dot}")
	var t = Map<Tag, int>()
	t.set(Tag.name("a"), 5)
	t.set(Tag.name("b"), 6)
	Console.write_line("\\{t.length} \\{t.get_or(Tag.name("b"), 0)}")
}
`,
		"enum_methods_equatable",
		"false true true true false true false false\n2 6\n",
		true,
		{ js: true, audit: true },
	);
});

test("enums as Map and Set keys", async () => {
	await build_and_check_output(
		`import System

enum Shape: Hashable, Equatable {
	case rect(int w, int h)
	case dot
}

mv enum Tag: Hashable, Equatable {
	case name(string s)
	case id(int n)
}

pub func main = () {
	var m = Map<Shape, int>()
	m.set(Shape.dot, 1)
	m.set(Shape.rect(1, 2), 2)
	m.set(Shape.rect(1, 2), 3)
	var s = Set<Shape>()
	s.add(Shape.dot)
	var t = Map<Tag, int>()
	t.set(Tag.name("a"), 5)
	t.set(Tag.id(3), 6)
	Console.write_line("\\{m.length} \\{m.get_or(Shape.rect(1, 2), 0)} \\{s.has(Shape.dot)} \\{t.get_or(Tag.name("a"), 0)} \\{t.length}")
}
`,
		"enum_methods_keys",
		"2 3 true 5 2\n",
		true,
		{ js: true, audit: true },
	);
});

test("mv enum parameters", async () => {
	await build_and_check_output(
		`import System

mv enum Event {
	case log(string line)
	case tick(int n)
}

func len = (mv Event e, out int) {
	return match e {
		case .log(line) -> line.length
		case .tick(n) -> n
	}
}

pub func main = () {
	const e = Event.log("hello")
	const k = Event.log("abc")
	Console.write_line("\\{len(mv e)} \\{len(Event.tick(4))} \\{len(k.copy())} \\{len(mv k)}")
}
`,
		"enum_methods_mv_param",
		"5 4 3 3\n",
		true,
		{ js: true, audit: true },
	);
});

const errors = (source: string): string[] =>
	parse_program(`import System\n\n${source}\n\npub func main = () {}\n`).errors.map(
		(e) => e.message,
	);

test("enum method errors", () => {
	expect(
		errors(`enum E {
	case a
	func bump = (ref self) {}
}`),
	).toContainEqual(
		"enum methods take 'self' read-only — an enum value can't be changed in place; return a new one instead",
	);
	expect(
		errors(`enum E<T> {
	case a(T v)
	func f = (self) {}
}`),
	).toContainEqual("methods and traits on a generic enum are not supported yet ('E')");
	expect(
		errors(`trait Named {
	func name = (self, out string)
}
enum E: Named {
	case a
}`),
	).toContainEqual("Type 'E' does not conform to trait 'Named': missing required method 'name'");
});
