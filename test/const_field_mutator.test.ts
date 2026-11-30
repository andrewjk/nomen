import { describe, expect, test } from "vite-plus/test";

import { parse_raw } from "./parse_with_imports";

// A `ref self` method called on a `const` variable is "Update to const",
// whether the receiver is the variable itself (`q.bump()`) or a field path
// the variable owns (`q.m.set(...)`). A `Box` owns its pointee, so a const
// box is const all the way down, exactly as field assignment through it is.

function errors(body: string): string[] {
	const parsed = parse_raw(`import System

mv struct Counter {
	var int count = 0
	mv Map<string, int> m
	pub func bump = (ref self) {
		self.count += 1
	}
}

mv struct W {
	mv Counter c
	mv Box<Counter> b
}

pub func main = () {
${body}
}
`);
	return parsed.errors.map((e) => e.message);
}

const counter = "Counter(mv Map<string, int>())";

describe("mutating calls on a const", () => {
	test("a direct call is rejected", () => {
		expect(
			errors(`	const q = ${counter}\n	q.bump()\n	Console.write_line("\\{q.count}")`),
		).toEqual(["Update to const: q"]);
	});

	test("a call through a field is rejected", () => {
		expect(
			errors(`	const q = ${counter}\n	q.m.set("a", 1)\n	Console.write_line("\\{q.count}")`),
		).toEqual(["Update to const: q"]);
	});

	test("a call through nested value fields is rejected", () => {
		expect(
			errors(
				`	const w = W(${counter}, Box<Counter>(${counter}))\n	w.c.m.set("a", 1)\n	Console.write_line("\\{w.c.count}")`,
			),
		).toEqual(["Update to const: w"]);
	});

	test("a call through a Box is rejected, like assignment through it", () => {
		expect(
			errors(
				`	const b = Box<Counter>(${counter})\n	b.bump()\n	b.m.set("a", 1)\n	b.count = 3\n	Console.write_line("\\{b.count}")`,
			),
		).toEqual(["Update to const: b", "Update to const: b", "Assignment to const: b"]);
	});

	test("a call through a Box field is rejected", () => {
		expect(
			errors(
				`	const w = W(${counter}, Box<Counter>(${counter}))\n	w.b.bump()\n	Console.write_line("\\{w.b.count}")`,
			),
		).toEqual(["Update to const: w"]);
	});

	test("a var Box may be mutated", () => {
		expect(
			errors(
				`	var b = Box<Counter>(${counter})\n	b.bump()\n	b.m.set("a", 1)\n	b.count = 3\n	Console.write_line("\\{b.count}")`,
			),
		).toEqual([]);
	});

	test("a var may be mutated through a field", () => {
		expect(
			errors(`	var q = ${counter}\n	q.m.set("a", 1)\n	Console.write_line("\\{q.count}")`),
		).toEqual([]);
	});
});
