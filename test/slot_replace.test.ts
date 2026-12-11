import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Assigning a whole struct through a slot borrow (`ref v = xs.at(i)`, a Map
// value borrow, a `for ref` item, a `with` binding) replaces the value IN the
// slot: the displaced value is destroyed and the binding keeps naming the
// slot. (It used to re-point the binding, leaking the new value and leaving
// the slot's value destroyed.)
describe("replacing a value through a slot borrow", () => {
	test("list elements, map values and for-ref items", async () => {
		const input = `
import System

mv struct Tag {
	mv name = ""
	var n = 0
	pub func #init = (ref self, string name, int n) {
		self.name = name.copy()
		self.n = n
	}
}

pub func main = () {
	var xs = List<List<int>>()
	xs.push(List<int>())
	xs.push(List<int>())
	if xs.length > 1 {
		ref v = xs.at(1)
		v.push(1)
		v = List<int>()
		v.push(7)
		v.push(8)
		Console.write_line("v \\{v.length}")
	}
	var tags = List<Tag>()
	tags.push(Tag("a", 1))
	if tags.length > 0 {
		ref t = tags.at(0)
		t = Tag("bb", 2)
		Console.write_line("t \\{t.name} \\{t.n}")
	}
	for ref x of xs {
		Console.write_line("x \\{x.length}")
	}
	for ref t of tags {
		Console.write_line("tag \\{t.name}")
	}
	for x of xs {
		x = List<int>()
	}
	var m = Map<string, List<int>>()
	m.set("a", List<int>())
	ref val = m.get_or_panic("a")
	val.push(1)
	val = List<int>()
	val.push(2)
	val.push(3)
	ref w = m.get_or_panic("a")
	Console.write_line("m \\{w.length}")
	for ref x of xs {
		x.push(1)
		x = List<int>()
		x.push(4)
	}
	for ref x of xs {
		Console.write_line("y \\{x.length}")
	}
}
`;
		await build_and_check_output(
			input,
			"slot_replace_elements",
			"v 2\nt bb 2\nx 0\nx 2\ntag bb\nm 2\ny 1\ny 1\n",
			true,
			{ audit: true, js: true },
		);
	});

	test("a with binding, from a fresh value, a copy of itself, or a move", async () => {
		const input = `
import System

pub func main = () {
	const jobs = Locked(List<int>())
	with(jobs) (ref q) {
		q.push(1)
		q = List<int>()
		q.push(5)
		q.push(6)
		q = q.copy()
		q.push(7)
		Console.write_line("a \\{q.length}")
		var fresh = List<int>()
		fresh.push(9)
		fresh.push(9)
		q = mv fresh
	}
	with(jobs) (ref q) {
		Console.write_line("b \\{q.length}")
	}
}
`;
		await build_and_check_output(input, "slot_replace_with", "a 3\nb 2\n", true, {
			audit: true,
			js: true,
		});
	});
});
