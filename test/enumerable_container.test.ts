import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// A user `Enumerable<T>` conformer (src/check/utils/enumerable.ts): its
// `at(self, int i)` contract bounds `i` by one of its own fields, so
// `for x of` iterates its elements and a fresh no-argument construction pins
// the count field at its default. Declared conformance is the trigger, not
// the members: `Plain` has the same members and
// gets neither.

const TYPES = `
mv struct Tens: Enumerable<int> {
	mv List<int> items = List<int>()
	pub func add = (ref self, int x) {
		self.items.push(x * 10)
	}
	func at = (self, int i: i >= 0 && i < self.items.length, ref out int) {
		return self.items.at(i)
	}
}

struct Odds: Enumerable<int> {
	var int[2] items = [1, 3]
	var count = 2
	func at = (self, int i: i >= 0 && i < self.count, ref out int) {
		return self.items.at_or_panic(i)
	}
}

mv struct Pair<T>: Enumerable<T> {
	mv List<T> items
	func at = (self, int i: i >= 0 && i < self.items.length, ref out T) {
		return self.items.at(i)
	}
}

struct Plain {
	var int[2] items = [1, 3]
	var count = 2
	func at = (self, int i: i >= 0 && i < self.count, ref out int) {
		return self.items.at_or_panic(i)
	}
}
`;

function errors_of(body: string): string[] {
	return parse_with_imports(`${TYPES}
pub func main = () {
	${body}
}
`).errors.map((e) => e.message.split("\n")[0]);
}

describe("user Enumerable containers", () => {
	test("a fresh construction pins the count field at its default", () => {
		expect(errors_of(`const o = Odds()\n\tConsole.write(o.at(1).to_string())`)).toEqual([]);
		expect(errors_of(`const o = Odds()\n\tConsole.write(o.at(2).to_string())`)).toEqual([
			"Parameter constraint not satisfied: i",
		]);
	});

	test("'ref' iteration names the user's container", () => {
		expect(errors_of(`var t = Tens()\n\tfor ref x of t {\n\t}`)).toEqual([
			"'ref' iteration isn't available for Tens: its elements can't be borrowed in place — index explicitly (for i of 0..xs.length) and use .set to write back",
		]);
	});

	test("a struct with the members but no conformance doesn't iterate", () => {
		expect(errors_of(`const p = Plain()\n\tfor x of p {\n\t}`)).toEqual([
			"For loop list must be an array or Enumerable, not Plain",
		]);
	});

	test("a conformer must bound at's index by one of its fields", () => {
		const errors = parse_with_imports(`
struct Unbounded: Enumerable<int> {
	var int[2] items = [1, 3]
	func at = (self, int i, ref out int) {
		return self.items[i]
	}
}
`).errors.map((e) => e.message.split("\n")[0]);
		expect(errors).toContain(
			"Type 'Unbounded' conforms to 'Enumerable' but its 'at' doesn't bound the index by one of its int fields --> declare it as 'at = (self, int i: i >= 0 && i < self.count, ref out T)'",
		);
	});

	for (const arch of ["c", "aarch64"] as const) {
		test(`for x of iterates user containers (${arch})`, async () => {
			await build_and_check_output(
				`import System
${TYPES}
pub func main = () {
	for o of Odds() {
		Console.write("\\{o} ")
	}
	var t = Tens()
	t.add(1)
	t.add(2)
	for x of t {
		Console.write("\\{x} ")
	}
	var names = List<string>()
	names.push("x")
	names.push("y")
	const p = Pair<string>(mv names)
	for s of p {
		Console.write("\\{s} ")
	}
	var l = List<int>()
	l.push(4)
	for v of l {
		Console.write("\\{v}")
	}
}
`,
				`enumerable_container_${arch}`,
				"1 3 10 20 x y 4",
				true,
				{ arches: [arch], audit: true },
			);
		});
	}
});
