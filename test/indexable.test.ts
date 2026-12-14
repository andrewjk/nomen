import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";
import build_and_check_output from "./build_and_check_output.ts";
import { parse_program } from "./parse_with_imports.ts";

// The stable-address facts follow declared traits, not the type's name:
//   - `Indexable<T>`: an element borrow is tracked by its slot, and `set(i)`
//     or `set_or_panic(i)` replaces only slot `i`, so a borrow of another
//     slot survives it.
//   - `StableIndexable`: a method whose `out` contract grows the count
//     (`out: self.items.length += 1`) moves no element, so borrows survive.
// The same types without the conformance get neither.

function check(types: string, body: string) {
	return parse_program(`
import System

mv struct Ship {
	var uint64 fuel

	func #destroy = (ref self) {
		Console.write("D")
	}
}

${types}

pub func main = () {
${body}
}
`);
}

function invalidated(parsed: { errors: { message: string }[] }): boolean {
	return parsed.errors.some((e) => e.message.includes("invalidated"));
}

const fleet = (conformance: string) => `
mv struct Fleet${conformance} {
	mv List<Ship> items
	func at = (self, int i: i >= 0 && i < self.items.length, ref out Ship) {
		return self.items.at(i)
	}
	func set = (ref self, int i: i >= 0 && i < self.items.length, mv Ship value) {
		self.items.set(i, mv value)
	}
	func set_or_panic = (ref self, int i, mv Ship value) {
		self.items.set_or_panic(i, mv value)
	}
}
`;

const FLEET_BODY = `
	var ships = List<Ship>()
	ships.push(mv Ship(10))
	ships.push(mv Ship(20))
	var f = Fleet(mv ships)
	const first = f.at(0)
	f.set(SLOT, mv Ship(99))
	Console.write("\\{first.fuel}")`;

describe("Indexable: set replaces only its slot", () => {
	test("a sibling-slot set keeps the borrow", () => {
		const parsed = check(fleet(": Indexable<Ship>"), FLEET_BODY.replace("SLOT", "1"));
		expect(parsed.errors).toEqual([]);
	});

	test("a same-slot set still invalidates it", () => {
		const parsed = check(fleet(": Indexable<Ship>"), FLEET_BODY.replace("SLOT", "0"));
		expect(invalidated(parsed)).toBe(true);
	});

	test("a sibling-slot set_or_panic keeps the borrow too", () => {
		const body = FLEET_BODY.replace("SLOT", "1").replace("f.set(", "f.set_or_panic(");
		expect(check(fleet(": Indexable<Ship>"), body).errors).toEqual([]);
	});

	test("a conformer must write set_or_panic", () => {
		const without = fleet(": Indexable<Ship>").replace(/\tfunc set_or_panic[^]*?\n\t}\n/, "");
		const parsed = check(without, FLEET_BODY.replace("SLOT", "1"));
		expect(parsed.errors.map((e) => e.message)).toContain(
			"Type 'Fleet' does not conform to trait 'Indexable': missing required method 'set_or_panic'",
		);
	});

	test("without the conformance any set invalidates", () => {
		const parsed = check(fleet(""), FLEET_BODY.replace("SLOT", "1"));
		expect(invalidated(parsed)).toBe(true);
	});
});

const log = (conformance: string) => `
mv struct Log${conformance} {
	mv StableList<Ship> items
	func at = (self, int i: i >= 0 && i < self.items.length, ref out Ship) {
		return self.items.at(i)
	}
	func add = (ref self, mv Ship value, out: self.items.length += 1) {
		self.items.push(mv value)
	}
	func clear = (ref self, out: self.items.length = 0) {
		self.items.truncate(0)
	}
}
`;

const LOG_BODY = `
	var ships = StableList<Ship>()
	ships.push(mv Ship(10))
	var l = Log(mv ships)
	const first = l.at(0)
	l.CALL
	Console.write("\\{first.fuel}")`;

describe("StableIndexable: growing keeps element borrows", () => {
	test("a growth method keeps the borrow", () => {
		const parsed = check(log(": StableIndexable"), LOG_BODY.replace("CALL", "add(mv Ship(3))"));
		expect(parsed.errors).toEqual([]);
	});

	test("a method that doesn't grow the count still invalidates", () => {
		const parsed = check(log(": StableIndexable"), LOG_BODY.replace("CALL", "clear()"));
		expect(invalidated(parsed)).toBe(true);
	});

	test("without the marker growth invalidates", () => {
		const parsed = check(log(""), LOG_BODY.replace("CALL", "add(mv Ship(3))"));
		expect(invalidated(parsed)).toBe(true);
	});
});

for (const arch of ["c", "aarch64"] as const) {
	test(`StableList.set_or_panic replaces one slot (${arch})`, async () => {
		await build_and_check_output(
			`
import System
pub func main = () {
	var xs = StableList<string>()
	xs.push("a".copy())
	xs.push("b".copy())
	xs.set_or_panic(1, "c".copy())
	Console.write(xs.at_or_panic(0) + xs.at_or_panic(1))
}
`,
			`stablelist_set_or_panic_${arch}`,
			"ac",
			true,
			{ arches: [arch], audit: true },
		);
	});
}

describe("appendable", () => {
	// The in-place push lowering (list_in_place_push.test.ts) follows the
	// `Appendable<T>` conformance of the receiver, not a method named `push`.
	// The trait's primitives hand out a raw slot
	// address, so it is internal to System: user code can't conform to it.

	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	test("user code can't conform to the internal Appendable trait", () => {
		const input = `import System
mv struct Bag: Appendable<int> {
	mv List<int> items
}
pub func main = () {
}
`;
		expect(parse(input, system).errors.map((e) => e.message)).toEqual([
			"Can't access internal type: Appendable",
		]);
	});

	test("a public trait stays usable in a conformance clause", () => {
		const input = `import System
struct Odd: Sendable {
	var int n = 1
}
pub func main = () {
}
`;
		expect(parse(input, system).errors).toEqual([]);
	});
});
