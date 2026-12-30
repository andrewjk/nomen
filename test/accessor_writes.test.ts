import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

/**
 * Writes through a container's `ref out` accessor (`xs.at(i) = v`,
 * `buf.load(i) += v`): the backends hand the element back by value, so the
 * checker stores through the container's `set` instead (check_assignment_node,
 * accessor_set_assignment), as it already did for an array's `at`. Passing
 * such a call by `ref` would let the callee change a copy, so it is an
 * error, as is a store into a container with no matching `set`.
 */

function errors(source: string): string[] {
	return parse_raw(source, { arch: "c" }).errors.map((e) => e.message);
}

test("a ref argument can't be a container accessor call", () => {
	const messages = errors(`
import System

func bump = (ref int v) {
	v += 1
}

pub func main = () {
	var xs = List<int>()
	xs.push(1)
	var buf = Buffer<int>()
	buf.alloc(1)
	if xs.length == 1 {
		bump(ref xs.at(0))
	}
	bump(ref buf.load(0))
}
`);
	expect(messages).toContain(
		"Cannot pass '.at(...)' to ref parameter 'v': it returns a copy of the element; pass a 'var' holding it, then store it back with '.set(...)'",
	);
	expect(messages).toContain(
		"Cannot pass '.load(...)' to ref parameter 'v': it returns a copy of the element; pass a 'var' holding it, then store it back with '.set(...)'",
	);
});

test("a store into a container with no matching set is an error", () => {
	const messages = errors(`
import System

struct Fixed {
	var int a

	func at = (self, int i, ref out int) {
		return self.a
	}
}

pub func main = () {
	var f = Fixed(1)
	f.at(0) = 5
}
`);
	expect(messages).toContain(
		"Cannot assign to '.at(...)': it returns a copy of the element; store the new value with '.set(...)'",
	);
});

test("a store into a call's result is an error", () => {
	const messages = errors(`
import System

struct Point {
	var n = 1
}

struct Shape {
	var point = Point()

	func spot = (self, out Point) => self.point
	func count = (self, out int) => self.point.n
}

func five = (out int) => 5

pub func main = () {
	var shape = Shape()
	shape.count() = 4
	shape.count() += 4
	shape.spot().n = 5
	five() = 6
}
`);
	const lost = (call: string) =>
		`Cannot assign to the result of '${call}(...)': it is a new value, so the change would be lost`;
	expect(messages).toEqual([lost(".count"), lost(".count"), lost(".spot"), lost("five")]);
});

test("an array's own at stays writable by ref", () => {
	const messages = errors(`
import System

func bump = (ref int v) {
	v += 1
}

pub func main = () {
	var int[] arr = [1, 2]
	bump(ref arr.at(0))
}
`);
	expect(messages.filter((m) => m.includes("returns a copy"))).toEqual([]);
});

const batch = output_batch("accessor_writes");

describe("stores through container accessors", () => {
	batch.test(
		"List, Buffer and Map stores go through set",
		`import System

struct P {
	var int x
}

pub func main = () {
	var xs = List<int>()
	xs.push(1)
	xs.push(2)
	xs.push(3)
	if xs.length == 3 {
		xs.at(1) = 40
	}
	if xs.length == 3 {
		xs.at(2) += 100
	}
	if xs.length == 3 {
		Console.write_line("list \\{xs.at(0)} \\{xs.at(1)} \\{xs.at(2)}")
	}

	var n = Buffer<int>()
	n.alloc(3)
	n.set(0, 7)
	n.set(1, -8)
	n.set(2, 9)
	n.load(1) = 40
	n.load(2) *= 3
	var i = 0
	n.load(i) -= 1
	Console.write_line("buf \\{n.load(0)} \\{n.load(1)} \\{n.load(2)}")

	var ps = Buffer<P>()
	ps.alloc(1)
	ps.load(0) = P(5)
	Console.write_line("struct \\{ps.load(0).x}")

	var f = Buffer<float>()
	f.alloc(2)
	f.load(0) = 1.5
	f.load(1) = f.load(0) * 2.0
	Console.write_line("float \\{f.load(0) + f.load(1)}")

	var m = Map<string, int>()
	m.set("a", 1)
	m.get("a") = 7
	Console.write_line("map \\{m.get_or("a", 0)}")
}
`,
		"accessor_stores",
		"list 1 40 103\nbuf 6 40 27\nstruct 5\nfloat 4.5\nmap 7\n",
		{ raw: true },
	);
});
