import { describe, expect, test } from "vite-plus/test";

import { parse_program } from "./parse_with_imports";

// The stable-address facts follow declared traits, not the type's name
// (docs/HARDCODED_NAMES.md §5):
//   - `Indexable<T>`: an element borrow is tracked by its slot, and `set(i)`
//     replaces only slot `i`, so a borrow of another slot survives it.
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
