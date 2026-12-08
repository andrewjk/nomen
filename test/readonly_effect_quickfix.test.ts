import { describe, expect, test } from "vite-plus/test";

import parse from "../src/parse";

/**
 * The quick fix on "changes readonly field … without declaring it": the
 * checker works out the effect the body meets and inserts it into the
 * signature's `out` slot. Applying it must leave a program that checks
 * cleanly — the inferred amount satisfies the body check.
 */

const COUNTER = (methods: string, rest = "") => `
struct Counter {
	readonly count = 0
${methods}
}
${rest}
`;

function apply_fix(source: string): { edited: string; errors: string[]; fix?: string } {
	const first = parse(source);
	const diag = first.errors.find((e) => e.message.includes("without declaring it"));
	expect(diag, "expected the undeclared-readonly error").toBeDefined();
	const fix = diag!.quick_fix;
	if (!fix) return { edited: source, errors: first.errors.map((e) => e.message) };
	const edited =
		source.slice(0, fix.insert_offset!) + fix.insert_text + source.slice(fix.insert_offset!);
	return { edited, errors: parse(edited).errors.map((e) => e.message), fix: fix.title };
}

function signature_of(source: string, name: string): string | undefined {
	return source
		.split("\n")
		.find((l) => l.includes(`func ${name} =`))
		?.trim();
}

describe("declare a readonly change quick fix", () => {
	test("a method with no out slot gets one", () => {
		const r = apply_fix(
			COUNTER(`	func bump = (ref self) {
		self.count = self.count + 1
	}`),
		);
		expect(r.fix).toBe("Declare `out: self.count += 1`");
		expect(signature_of(r.edited, "bump")).toBe("func bump = (ref self, out: self.count += 1) {");
		expect(r.errors).toEqual([]);
	});

	test("a store of a literal declares the new value", () => {
		const r = apply_fix(
			COUNTER(`	func reset = (ref self) {
		self.count = 0
	}`),
		);
		expect(signature_of(r.edited, "reset")).toBe("func reset = (ref self, out: self.count = 0) {");
		expect(r.errors).toEqual([]);
	});

	test("a store of a parameter declares it", () => {
		const r = apply_fix(
			COUNTER(`	func load = (ref self, int n) {
		self.count = n
	}`),
		);
		expect(signature_of(r.edited, "load")).toBe(
			"func load = (ref self, int n, out: self.count = n) {",
		);
		expect(r.errors).toEqual([]);
	});

	test("a shrink declares a negative amount", () => {
		const r = apply_fix(
			COUNTER(`	func drop = (ref self) {
		self.count -= 2
	}`),
		);
		expect(signature_of(r.edited, "drop")).toBe("func drop = (ref self, out: self.count -= 2) {");
		expect(r.errors).toEqual([]);
	});

	test("a return type gets a contract", () => {
		const r = apply_fix(
			COUNTER(`	func next = (ref self, out int) {
		self.count += 1
		return self.count
	}`),
		);
		expect(signature_of(r.edited, "next")).toBe(
			"func next = (ref self, out int: self.count += 1) {",
		);
		expect(r.errors).toEqual([]);
	});

	test("an existing contract is extended", () => {
		const r = apply_fix(
			COUNTER(`	func next = (ref self, out int: out >= 0) {
		self.count += 1
		return 1
	}`),
		);
		expect(signature_of(r.edited, "next")).toBe(
			"func next = (ref self, out int: out >= 0 && self.count += 1) {",
		);
		expect(r.errors).toEqual([]);
	});

	test("a caller of a declared writer takes the callee's declaration", () => {
		const r = apply_fix(
			COUNTER(
				`	func reset = (ref self, out: self.count = 0) {
		self.count = 0
	}`,
				`func clear = (ref Counter c) {
	c.reset()
}`,
			),
		);
		expect(signature_of(r.edited, "clear")).toBe(
			"func clear = (ref Counter c, out: c.count = 0) {",
		);
		expect(r.errors).toEqual([]);
	});

	test("a change that can't be pinned down offers no fix", () => {
		const r = apply_fix(
			COUNTER(`	func scramble = (ref self, int n) {
		var k = n * 3
		self.count = k
	}`),
		);
		expect(r.fix).toBeUndefined();
	});
});
