import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import parse_with_imports from "./parse_with_imports.ts";

// A no-argument method whose `out` contract says which field it returns
// (`length = (self, out int: out == self.count)`) reads as that field path
// in bounds checking: `ll.length()` is `ll.count`, so a loop or guard over
// the call meets the facts `at`'s contract needs. The name of the method
// doesn't matter, and a method without the contract gets nothing.

function errors_of(src: string): string[] {
	return parse_with_imports(src).errors.map((e) => e.message.split("\n")[0]);
}

const BAG = (contract: string) => `
mv struct Bag {
	mv List<int> items
	func how_many = (self, out int${contract}) {
		return self.items.length
	}
	func at = (self, int i: i >= 0 && i < self.items.length, out int) {
		return self.items.at(i)
	}
}
`;

describe("returned-field contracts", () => {
	test("a range over LinkedList.length() discharges at's bound", () => {
		expect(
			errors_of(`
var ll = LinkedList<int>()
ll.add(1)
for i of 0..ll.length() {
	Console.write(ll.at(i).to_string())
}
`),
		).toEqual([]);
	});

	test("a guard on a user method with the contract discharges at's bound", () => {
		expect(
			errors_of(`${BAG(": out == self.items.length")}
func show = (Bag b) {
	if b.how_many() > 0 {
		Console.write(b.at(0).to_string())
	}
}
`),
		).toEqual([]);
	});

	test("the same method without the contract proves nothing", () => {
		expect(
			errors_of(`${BAG("")}
func show = (Bag b) {
	if b.how_many() > 0 {
		Console.write(b.at(0).to_string())
	}
}
`),
		).toEqual(["Parameter constraint cannot be verified: i"]);
	});

	test("the body must return the declared field", () => {
		expect(
			errors_of(`
struct Pen {
	var count = 0
	var other = 3
	func length = (self, out int: out == self.count) {
		return self.other
	}
}
`),
		).toEqual([
			"This function's 'out' contract says it returns 'self.count' --> return 'self.count'",
		]);
	});
});

for (const arch of ["c", "aarch64"] as const) {
	test(`index loops over length() run (${arch})`, async () => {
		await build_and_check_output(
			`
import System
pub func main = () {
	var ll = LinkedList<int>()
	ll.add(4)
	ll.add(5)
	for i of 0..ll.length() {
		Console.write("\\{ll.at(i)} ")
	}
	var t = Tree<int>()
	t.add(6)
	for i of 0..t.length() {
		Console.write("\\{t.at(i)}")
	}
}
`,
			`returned_field_${arch}`,
			"4 5 6",
			true,
			{ arches: [arch], audit: true },
		);
	});
}

describe("returned_array_ownership", () => {
	// A call that returns `Array<T>` through a plain `out` hands its caller a
	// fresh array, elements included — whatever the method is called. A `ref out` array lends the owner's buffer:
	// the caller frees neither the buffer nor its elements.

	const PRELUDE = `import System

mv struct Rec {
	mv string name
}

func make = (out Array<Rec>) {
	return [Rec("a" + "1"), Rec("b" + "2")]
}

mv struct Holder {
	mv Array<Rec> xs
	func items = (self, out Array<Rec>) {
		return self.xs.copy()
	}
	func items_ref = (self, ref out Array<Rec>) {
		return self.xs
	}
}
`;

	const DASH = `Rec("-")`;

	const cases: [string, string, string][] = [
		[
			"user_function",
			`var xs = make()
	Console.write_line(xs.at_or(1, ${DASH}).name)`,
			"b2\n",
		],
		[
			"user_method",
			`var h = Holder([Rec("c" + "3")])
	var xs = h.items()
	Console.write_line(xs.at_or(0, ${DASH}).name)`,
			"c3\n",
		],
		[
			"ref_out_borrow",
			`var h = Holder([Rec("d" + "4")])
	const ys = h.items_ref()
	Console.write_line(ys.at_or(0, ${DASH}).name)`,
			"d4\n",
		],
		[
			"list_to_array",
			`var l = List<Rec>()
	l.push(Rec("e" + "5"))
	var zs = l.to_array()
	Console.write_line(zs.at_or(0, ${DASH}).name)`,
			"e5\n",
		],
	];

	describe("returned array ownership", () => {
		for (const arch of ["c", "aarch64"] as const) {
			for (const [name, body, expected] of cases) {
				test(`${name} (${arch})`, async () => {
					await build_and_check_output(
						`${PRELUDE}
pub func main = () {
	${body}
}
`,
						`returned_array_ownership_${name}_${arch}`,
						expected,
						true,
						{ arches: [arch], audit: true },
					);
				});
			}
		}
	});
});
