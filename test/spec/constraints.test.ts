import { describe, expect, test } from "vite-plus/test";

import { compile_main, compile_module } from "./_helpers.ts";

describe("spec: constraints - parameters", () => {
	test("literal satisfies constraint", () => {
		const input = `
func restricted = (int x: x > 5) {
    Console.write("\\{x}")
}
restricted(10)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("literal violates constraint is an error", () => {
		const input = `
func restricted = (int x: x > 5) {
    Console.write("\\{x}")
}
restricted(2)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
	});

	test("constraint referencing array length", () => {
		const input = `
func safe_index = (string[] source, int i: i >= 0 && i < source.length, out string) {
    return source.at(i)
}
const items = ["a", "b", "c"]
safe_index(items, 1)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("constraint referencing array length violation", () => {
		const input = `
func safe_index = (string[] source, int i: i >= 0 && i < source.length, out string) {
    return source.at(i)
}
const items = ["a", "b", "c"]
safe_index(items, 5)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
	});

	test("const passed to constrained param", () => {
		const input = `
func above_zero = (int x: x > 0) {}
const threshold = 10
above_zero(threshold)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("an unproven runtime argument cannot be verified", () => {
		const input = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func run = (int n) {
    above_zero(n)
}

run(4)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
	});

	test("a guard proves the constraint", () => {
		const input = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func run = (int n) {
    above_zero(n)        // Error: Parameter constraint cannot be verified

    if n > 0 {
        above_zero(n)    // OK — the guard proves it
    }
}

run(4)
`;
		const errors = compile_main(input);
		expect(errors.length).toBe(1);
	});
});

describe("spec: constraints - fields", () => {
	test("field constraints propagated to init", () => {
		const input = `
struct Bounded {
    var int x: x > 0
    var int y: y < 100
}
const b = Bounded(5, 50)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("field constraint violation is an error", () => {
		const input = `
struct Bounded {
    var int x: x > 0
    var int y: y < 100
}
const b2 = Bounded(-1, 50)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
	});

	test("default value checked at definition", () => {
		const input = `
struct Config {
    var int retries: retries >= 0 = 3
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("default value violating constraint is an error", () => {
		const input = `
struct Config {
    var int timeout: timeout > 0 = 0
}
`;
		const errors = compile_module(input);
		expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
	});
});

describe("spec: constraints - flow facts", () => {
	test("an early-return zero guard proves != 0 for a user constraint", () => {
		const input = `
func divide = (int a, int b: b != 0, out int) => a / b

func f = (int a, int n, out int) {
    if n == 0 {
        return 0
    }
    return divide(a, n)
}

f(10, 2)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("an early-return zero guard discharges the divisor contract", () => {
		const input = `
func f = (int a, int n, out int) {
    if n == 0 {
        return 0
    }
    return a / n
}

f(10, 2)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("an early-return != guard pins the fall-through to zero", () => {
		const input = `
func need_zero = (int m: m == 0, out int) => m

func f = (int n, out int) {
    if n != 0 {
        return 99
    }
    return need_zero(n)
}

f(0)
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("a non-exiting zero guard proves nothing", () => {
		const input = `
func f = (int a, int n, out int) {
    if n == 0 {
        Console.write("zero")
    }
    return a / n
}

f(10, 2)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
	});

	test("reassignment between guard and use drops the fact", () => {
		const input = `
func f = (int a, int n, out int) {
    var m = n
    if m == 0 {
        return 0
    }
    m = a
    return a / m
}

f(10, 2)
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("cannot be verified"))).toBe(true);
	});

	test("a length snapshot carries its >= 0 fact through a guard", () => {
		const input = `
func last = (string[] a, string[] b, out string) {
    var n = a.length
    if n < b.length {
        return b.at(n)   // OK — n >= 0 (length fact), n < b.length (guard)
    }
    return ""
}

last(["a", "b"], ["c", "d", "e"])
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("compound && guards record every conjunct", () => {
		const input = `
func get = (string[] b, int i, out string) {
    if i >= 0 && i < b.length {
        return b.at(i)
    }
    return ""
}

get(["a"], 0)
`;
		expect(compile_main(input)).toEqual([]);
	});
});

describe("spec: constraints - residual flow facts", () => {
	test("guards narrow both arms, loops and the code after", () => {
		const input = `
func above_zero = (int x: x > 0) {
    Console.write("\\{x}")
}

func find = (int id, out int?) {
    if id == 1 {
        return 10
    }
    return null
}

func run = (int n) {
    const a = find(n)
    const b = find(n + 1)
    if a == null || b == null || n <= 0 {
        return
    }
    // a, b non-null and n > 0 — every disjunct is false here
    above_zero(n)
    Console.write("\\{a + b}")

    if n > 10 {
        Console.write("big")
    } else {
        Console.write("small")   // n <= 10 here
    }

    var i = n
    while !(i <= 0) {
        above_zero(i)            // i > 0 in the loop body
        i = i - 1
    }
}

pub func main = () {
    run(1)
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("spec: constraints - variables", () => {
	test("variable constraint checked on init and reassign", () => {
		const input = `
func process = () {
    var int x: x > 5 = 10
    x = 20
}
process()
`;
		expect(compile_main(input)).toEqual([]);
	});

	test("variable constraint violation on reassign is an error", () => {
		const input = `
func process = () {
    var int x: x > 5 = 10
    x = 2
}
process()
`;
		const errors = compile_main(input);
		expect(errors.some((e) => e.message.includes("not satisfied"))).toBe(true);
	});
});

describe("spec: constraints - length effects", () => {
	test("a declared growth shifts the caller's length guard", () => {
		const input = `
mv struct Bag {
    mv items = List<int>()

    pub func add_two = (ref self, int a, int b, out: self.items.length += 2) {
        self.items.push(a)
        self.items.push(b)
    }
}

func run = () {
    var bag = Bag()
    if bag.items.length > 0 {
        bag.add_two(1, 2)
        Console.write("\\{bag.items.at(2)}")   // OK — the length is > 2 now
    }
}

pub func main = () {
    run()
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("a body that misses its declared effect is an error", () => {
		const input = `
mv struct Bag {
    mv items = List<int>()

    pub func add = (ref self, int a, out: self.items.length += 2) {
        self.items.push(a)
        if a > 0 {
            self.items.push(a)
        }
    }   // Error: Length effect not met — only grows by 1 on some path
}

pub func main = () {
    var bag = Bag()
    bag.add(1)
}
`;
		const errors = compile_module(input);
		expect(errors.some((e) => e.message.includes("Length effect not met"))).toBe(true);
	});

	test("a returned-field contract lets a guard on the call prove the field", () => {
		const input = `
mv struct Shelf {
    mv items = List<int>()

    pub func size = (self, out int: out == self.items.length) {
        return self.items.length
    }

    pub func get = (self, int i: i >= 0 && i < self.items.length, out int) {
        return self.items.at(i)
    }
}

func show = (Shelf s) {
    if s.size() > 0 {
        Console.write("\\{s.get(0)}")   // OK — size() is items.length
    }
}

pub func main = () {
    show(Shelf())
}
`;
		expect(compile_module(input)).toEqual([]);
	});

	test("a readonly field keeps its facts across a method that declares no change to it", () => {
		const input = `
mv struct Pool {
    readonly size = 0

    pub func touch = (ref self) {
    }

    pub func reset = (ref self, out: self.size = 0) {
        self.size = 0
    }

    pub func get = (self, int i: i >= 0 && i < self.size, out int) {
        return i
    }
}

func run = () {
    var p = Pool()
    if p.size > 0 {
        p.touch()
        Console.write("\\{p.get(0)}")   // OK — touch declares no change to size
        p.reset()
        Console.write("\\{p.get(0)}")   // Error: Parameter constraint not satisfied
    }
}

pub func main = () {
    run()
}
`;
		const errors = compile_module(input);
		expect(errors.length).toBe(1);
		expect(errors[0].message).toContain("not satisfied");
		expect(errors[0].line).toBe(24);
	});
});
