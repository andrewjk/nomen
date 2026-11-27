import { describe, expect, test } from "vite-plus/test";

import { compile_module } from "./spec/_helpers.ts";

// Residual flow-fact narrowing: the else arm, the code after an if whose
// other arm always exits, `||` guards on nullables, `!` negations, grouped
// conditions and `while` conjuncts.

const PRELUDE = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}
`;

function check(body: string) {
	return compile_module(`${PRELUDE}\n${body}\n\npub func main = () {\n    run(3)\n}\n`);
}

function messages(body: string): string[] {
	return check(body).map((e) => e.message);
}

describe("residual flow-fact narrowing", () => {
	test("the else arm sees the negated condition", () => {
		expect(
			messages(`func run = (int n) {
    if n <= 0 {
        Console.write("no")
    } else {
        above_zero(n)
    }
}`),
		).toEqual([]);
	});

	test("an exiting if arm with an else proves the negation after", () => {
		expect(
			messages(`func run = (int n) {
    if n <= 0 {
        return
    } else {
        Console.write("x")
    }
    above_zero(n)
}`),
		).toEqual([]);
	});

	test("an exiting else arm proves the condition after", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if a != null && n > 0 {
        Console.write("y")
    } else {
        return
    }
    Console.write("\\{a + 1}")
    above_zero(n)
}`),
		).toEqual([]);
	});

	test("an || null guard narrows every disjunct", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    const b = find(n + 1)
    if a == null || b == null {
        return
    }
    Console.write("\\{a + b}")
}`),
		).toEqual([]);
	});

	test("the else of an || null check narrows", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if a == null || n <= 0 {
        Console.write("none")
    } else {
        Console.write("\\{a + 1}")
        above_zero(n)
    }
}`),
		).toEqual([]);
	});

	test("negated and grouped guards narrow", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if !(a != null) {
        return
    }
    Console.write("\\{a + 1}")
    if !(n > 0) {
        return
    }
    above_zero(n)
}`),
		).toEqual([]);
	});

	test("while conjuncts narrow nullables and bounds in the body", () => {
		expect(
			messages(`func run = (int n) {
    var a = find(n)
    while a != null && n > 0 {
        Console.write("\\{a + 1}")
        above_zero(n)
        a = find(a + 1)
    }
    var i = n
    while !(i <= 0) {
        above_zero(i)
        i = i - 1
    }
}`),
		).toEqual([]);
	});

	test("the right operand of || sees the left false", () => {
		expect(
			messages(`func run = (int n) {
    const a = find(n)
    if a == null || a > 3 {
        return
    }
    Console.write("\\{a + 1}")
}`),
		).toEqual([]);
	});
});

describe("residual flow-fact narrowing stays sound", () => {
	test("a fall-through if/else proves nothing after", () => {
		const errors = messages(`func run = (int n) {
    if n > 0 {
        Console.write("a")
    } else {
        Console.write("b")
    }
    above_zero(n)
}`);
		expect(errors.some((m) => m.includes("cannot be verified"))).toBe(true);
	});

	test("a true || proves no disjunct", () => {
		const errors = messages(`func run = (int n) {
    if n > 0 || n < -5 {
        above_zero(n)
    }
}`);
		expect(errors.some((m) => m.includes("cannot be verified"))).toBe(true);
	});

	test("the else of && proves no conjunct", () => {
		const errors = messages(`func run = (int n) {
    const a = find(n)
    if a != null && n > 0 {
        Console.write("y")
    } else {
        Console.write("\\{a + 1}")
    }
}`);
		expect(errors.some((m) => m.includes("may be null"))).toBe(true);
	});

	test("a false != null leaves the binding null", () => {
		const errors = messages(`func run = (int n) {
    const a = find(n)
    if a != null || n > 0 {
        return
    }
    Console.write("\\{a + 1}")
}`);
		expect(errors.some((m) => m.includes("may be null"))).toBe(true);
	});
});
