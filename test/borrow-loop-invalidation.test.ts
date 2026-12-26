import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import { parse_skipping as parse } from "./parse_with_imports";

const lib = get_library(path.resolve(import.meta.dirname, "../core"));

// Borrow invalidation across loops (docs/GROUP_BORROWING.md, "Control flow").
// Two things carry an invalidation past the point where the checker reads it:
// it persists out of the loop (`persist_invalidated`), and it reaches the top
// of the body on the next pass (utils/loop_borrows.ts), where a borrow taken
// before the loop is dead even though the body reads it first.
//
// The borrow shape is a `view string` slice (roots at its source variable);
// the invalidating call is `String.set`, a `ref self` method.

function errors(src: string) {
	return parse(src, lib).errors.map((e) => `${e.message}`);
}

describe("borrow declared before the loop", () => {
	test("a ref self call inside a for body invalidates a use after the loop", () => {
		// The body may have run before the post-loop code, so the invalidation
		// must persist out of the loop (persist_invalidated). A checker that
		// dropped it with the body's cloned status would accept this program.
		const errs = errors(`
import System
pub func main = () {
	var string s = "hello"
	var view string v = s.slice(0, 3)
	for i of 0..2 {
		s.set(0, 'H')
	}
	Console.write("\\{v.length}")
}`);
		expect(errs.some((m) => m.includes("invalidated"))).toBe(true);
	});

	test("a ref self call inside a while body invalidates a use after the loop", () => {
		const errs = errors(`
import System
pub func main = () {
	var string s = "hello"
	var view string v = s.slice(0, 3)
	var int i = 0
	while i < 2 {
		s.set(0, 'H')
		i += 1
	}
	Console.write("\\{v.length}")
}`);
		expect(errs.some((m) => m.includes("invalidated"))).toBe(true);
	});

	test("an invalidation inside an if inside the body persists past the loop", () => {
		// Branch union composes with loop repetition: the if-branch clone
		// invalidates, check_if_else_node unions it into the body status, and
		// persist_invalidated carries it across the loop boundary.
		const errs = errors(`
import System
pub func main = () {
	var string s = "hello"
	var view string v = s.slice(0, 3)
	for i of 0..2 {
		if i == 1 {
			s.set(0, 'H')
		}
	}
	Console.write("\\{v.length}")
}`);
		expect(errs.some((m) => m.includes("invalidated"))).toBe(true);
	});
});

describe("borrow declared inside the body", () => {
	test("invalidated later in the same body is rejected", () => {
		// Each iteration re-declares the borrow from the current source, but
		// within one iteration the statement order still rules: a use after
		// the invalidating call must fail.
		const errs = errors(`
import System
pub func main = () {
	var string s = "hello"
	for i of 0..2 {
		var view string v = s.slice(0, 3)
		s.set(0, 'H')
		Console.write("\\{v.length}")
	}
}`);
		expect(errs.some((m) => m.includes("invalidated"))).toBe(true);
	});

	test("used before the invalidating call in the same iteration is accepted", () => {
		// The linear per-iteration model: the use precedes the mutation, so
		// every iteration's read is valid. No replay pass needed.
		expect(
			errors(`
import System
pub func main = () {
	var string s = "hello"
	for i of 0..2 {
		var view string v = s.slice(0, 3)
		Console.write("\\{v.length}")
		s.set(0, 'H')
	}
}`),
		).toEqual([]);
	});

	test("re-fetched after the invalidating call in the same iteration is accepted", () => {
		// The documented recovery ("re-fetch it after the mutation") works
		// per-iteration: the fresh slice borrows from the post-mutation owner.
		expect(
			errors(`
import System
pub func main = () {
	var string s = "hello"
	for i of 0..2 {
		s.set(0, 'H')
		var view string v = s.slice(0, 3)
		Console.write("\\{v.length}")
	}
}`),
		).toEqual([]);
	});
});

function codes(source: string): (string | undefined)[] {
	const parsed = parse(`import System\n${source}\n`, lib);
	return [...new Set(parsed.errors.map((e) => e.code))];
}

describe("a borrow read again on the next pass", () => {
	test("a list element", () => {
		expect(
			codes(`
mv struct Ship {
	var int fuel
}

pub func main = () {
	var xs = List<Ship>()
	xs.push(Ship(7))
	if xs.length > 0 {
		ref Ship e = xs.at(0)
		for i of 0..5 {
			Console.write_line("\\{e.fuel}")
			for j of 0..500 {
				xs.push(Ship(i * 1000 + j))
			}
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("a view of a string", () => {
		expect(
			codes(`
pub func main = () {
	var s = "entities that are long enough to live on the heap".copy()
	if s.length > 8 {
		view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			s = "replaced \\{i} with something else of a similar size"
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("a box field", () => {
		expect(
			codes(`
mv struct Data {
	var int value
}

mv struct Holder {
	mv Box<Data> data

	func swap_in = (ref self, int v) {
		self.data = Box<Data>(Data(v))
	}
}

pub func main = () {
	var h = Holder(Box<Data>(Data(1)))
	ref Box<Data> b = h.data
	for i of 0..4 {
		Console.write_line("\\{b.value}")
		h.swap_in(i + 100)
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("while", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		while c {
			Console.write_line(v.to_string())
			s = "replaced \\{s.length} with something"
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("while condition", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		while v.length > 3 {
			s = "replaced \\{s.length} with something"
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("branch", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			if c {
			s = "replaced \\{s.length} with something"
			}
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("continue", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			if i == 2 {
			s = "replaced \\{s.length} with something"
				continue
			}
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("nested", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			for j of 0..2 {
			Console.write_line(v.to_string())
			}
			s = "replaced \\{s.length} with something"
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("retaken then invalid", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			v = s.slice(0, 0)
			s = "replaced \\{s.length} with something"
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("retaken in one branch", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			s = "replaced \\{s.length} with something"
			if c {
			v = s.slice(0, 0)
			}
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("other owner next pass", () => {
		expect(
			codes(`
func f = () {
	var s = "entities".copy()
	var t = "abc".copy()
	var view v = t.slice(0, 0)
	for i of 0..4 {
		s = "new \\{i}"
		Console.write_line(v.to_string())
		v = s.slice(0, 0)
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("view field", () => {
		expect(
			codes(`
struct Line {
	view string text
	var int n
}
func f = () {
	var s = "entities".copy()
	var line = Line(s.slice(0, 0), 1)
	for i of 0..4 {
		Console.write_line(line.text.to_string())
		s = "new \\{i}"
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("through global", () => {
		expect(
			codes(`
var names = List<string>()
func wipe = () {
	names.clear()
}
func f = () {
	if names.length > 0 {
		ref s = names.at(0)
		for i of 0..3 {
			Console.write_line(s)
			wipe()
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("write through ref", () => {
		expect(
			codes(`
mv struct Ship {
	var int fuel
}
func f = () {
	var xs = List<Ship>()
	xs.push(Ship(7))
	if xs.length > 0 {
		ref Ship e = xs.at(0)
		for i of 0..5 {
			e.fuel = i
			xs.push(Ship(i))
		}
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("write through ref straight", () => {
		expect(
			codes(`
mv struct Ship {
	var int fuel
}
func f = () {
	var xs = List<Ship>()
	xs.push(Ship(7))
	if xs.length > 0 {
		ref Ship e = xs.at(0)
		xs.push(Ship(8))
		e.fuel = 3
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});
});

describe("an early exit carries invalidations out of the loop", () => {
	test("after break", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			if i == 2 {
			s = "replaced \\{s.length} with something"
				break
			}
		}
			Console.write_line(v.to_string())
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});

	test("after continue", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			if i == 2 {
			s = "replaced \\{s.length} with something"
				continue
			}
		}
			Console.write_line(v.to_string())
	}
}
`),
		).toEqual(["borrow_invalidated_mutation"]);
	});
});

describe("borrows the next pass doesn't read dead", () => {
	test("retaken at the end", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			s = "replaced \\{s.length} with something"
			v = s.slice(0, 0)
		}
	}
}
`),
		).toEqual([]);
	});

	test("retaken first", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			v = s.slice(0, 0)
			Console.write_line(v.to_string())
			s = "replaced \\{s.length} with something"
		}
	}
}
`),
		).toEqual([]);
	});

	test("ends with break", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			s = "replaced \\{s.length} with something"
			break
		}
	}
}
`),
		).toEqual([]);
	});

	test("break in branch", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			if i == 2 {
			s = "replaced \\{s.length} with something"
				break
			}
		}
	}
}
`),
		).toEqual([]);
	});

	test("never read again", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		Console.write_line(v.to_string())
		for i of 0..4 {
			s = "replaced \\{s.length} with something"
		}
	}
}
`),
		).toEqual([]);
	});

	test("other source", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		var t = "a".copy()
		for i of 0..4 {
			Console.write_line(v.to_string())
			t = "b \\{t.length}"
		}
	}
}
`),
		).toEqual([]);
	});

	test("view field refreshed", () => {
		expect(
			codes(`
struct Line {
	view string text
	var int n
}
func f = () {
	var s = "entities".copy()
	var line = Line(s.slice(0, 0), 1)
	for i of 0..4 {
		Console.write_line(line.text.to_string())
		s = "new \\{i}"
		line.text = s.slice(0, 0)
	}
}
`),
		).toEqual([]);
	});

	test("other field", () => {
		expect(
			codes(`
struct Line {
	view string text
	var int n
}
func f = () {
	var s = "entities".copy()
	var line = Line(s.slice(0, 0), 1)
	for i of 0..4 {
		Console.write_line("\\{line.n}")
		s = "new \\{i}"
	}
}
`),
		).toEqual([]);
	});

	test("ref inside", () => {
		expect(
			codes(`
func f = () {
	var xs = List<string>()
	xs.push("a")
	for i of 0..4 {
		if xs.length > 0 {
			ref e = xs.at(0)
			Console.write_line(e)
			xs.push("b")
		}
	}
}
`),
		).toEqual([]);
	});

	test("return in branch", () => {
		expect(
			codes(`
func f = (bool c) {
	var s = "entities that are long".copy()
	if s.length > 8 {
		var view v = s.slice(0, 8)
		for i of 0..4 {
			Console.write_line(v.to_string())
			if i == 2 {
			s = "replaced \\{s.length} with something"
				return
			}
		}
	}
}
`),
		).toEqual([]);
	});
});
