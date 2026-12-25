import { describe, expect, test } from "vite-plus/test";

import parse_with_imports from "./parse_with_imports.ts";

// Callers build facts on an `out` contract, and the backends then drop the
// bounds check, so a contract the body doesn't keep reads out of bounds. The
// same goes for an inclusive bound used as an index, and for a sum that wraps.

function errors_of(source: string): string[] {
	const parsed = parse_with_imports(source);
	return parsed.errors.map((e) => e.message.split("\n")[0]);
}

const UNPROVEN = "Return constraint cannot be verified: out";
const BROKEN = "Return constraint not satisfied: out";
const INDEX = "out int: out >= 0 && out < xs.length";

describe("a result constraint is checked at every return", () => {
	test("an unguarded value is rejected, a guarded one passes", () => {
		expect(errors_of(`func pick = (int[] xs, int n, ${INDEX}) {\n\treturn n\n}`)).toEqual([
			UNPROVEN,
		]);
		expect(
			errors_of(`
func pick = (int[] xs: xs.length > 0, int n, ${INDEX}) {
	if n >= 0 && n < xs.length {
		return n
	}
	return 0
}
func use = (int[] xs: xs.length > 0, int n, out int) {
	return xs.at(pick(xs, n))
}
`),
		).toEqual([]);
	});

	test("each return is checked on its own", () => {
		expect(
			errors_of(`
func pick = (int[] xs, int n, ${INDEX}) {
	if n >= 0 && n < xs.length {
		return n
	}
	return 0
}
`),
		).toEqual([UNPROVEN]);
	});

	test("a value that can't fit is not satisfied", () => {
		expect(errors_of(`func f = (out int: out > 0) {\n\treturn -4\n}`)).toEqual([BROKEN]);
		expect(errors_of(`func f = (out int: out > 0) {\n\treturn 4\n}`)).toEqual([]);
	});

	test("an arrow body is a return", () => {
		expect(errors_of(`func pick = (int[] xs, int n, ${INDEX}) => n`)).toEqual([UNPROVEN]);
	});

	test("a local that hides a parameter doesn't stand in for it", () => {
		expect(
			errors_of(`
func pick = (int[] xs, int n, int most, out int: out < most) {
	if n > 0 {
		var ys = [1, 2, 3]
		for most of 5..9 {
			if n < most {
				return n
			}
		}
	}
	return most - 1
}
`),
		).toContain(UNPROVEN);
	});

	test("null has nothing to prove", () => {
		expect(
			errors_of(`
func find = (int[] xs, int n, out int?: out >= 0 && out < xs.length) {
	if n >= 0 && n < xs.length {
		return n
	}
	return null
}
`),
		).toEqual([]);
	});

	test("a contract passes through a call", () => {
		expect(
			errors_of(`
func half = (int[] xs: xs.length > 0, ${INDEX}) {
	return xs.length / 2
}
func again = (int[] xs: xs.length > 0, ${INDEX}) {
	return half(xs)
}
`),
		).toEqual([]);
	});

	test("a loop that returns its index", () => {
		expect(
			errors_of(`
func find = (int[] xs, int v, out int: out >= -1 && out < xs.length) {
	for i of 0..xs.length {
		if xs.at(i) == v {
			return i
		}
	}
	return -1
}
`),
		).toEqual([]);
	});

	test("a result length", () => {
		const twice = (n: number) =>
			errors_of(`
func twice = (int[] xs, out int[]: out.length == xs.length * ${n}) {
	return xs + xs
}
`);
		expect(twice(2)).toEqual([]);
		expect(twice(3)).toEqual([UNPROVEN]);
		const five = (items: string) =>
			errors_of(`func five = (out int[]: out.length == 5) {\n\treturn [${items}]\n}`);
		expect(five("1, 2, 3, 4, 5")).toEqual([]);
		expect(five("1, 2, 3, 4")).toEqual([BROKEN]);
	});

	test("a trait's contract binds the types that implement it", () => {
		const picker = (body: string) =>
			errors_of(`
trait Picker {
	func pick = (self, int[] xs: xs.length > 0, ${INDEX})
}
struct Some: Picker {
	func pick = (self, int[] items: items.length > 0, out int) {
		return ${body}
	}
}
`);
		expect(picker("40")).toEqual([UNPROVEN]);
		expect(picker("items.length / 2")).toEqual([]);
	});
});

describe("a constraint on a field of the result", () => {
	const PAIR = `
mv struct Pair {
	var a = 0
	var b = 0
}
`;
	const find = (body: string, out = "out.a >= 0 && out.a <= xs.length") =>
		errors_of(`${PAIR}
func find = (int[] xs, int n, out Pair: ${out}) {
	var p = Pair()
	${body}
	return p
}
`);

	test("is proved by what was stored in it", () => {
		expect(find("p.a = xs.length / 2")).toEqual([]);
		expect(find("p.a = xs.length / 2\n\tp.b = n")).toEqual([]);
		expect(find("p.a = 3\n\tp.b = n", "out.a == 3")).toEqual([]);
		expect(find("p.a = n")).toEqual([UNPROVEN]);
	});

	test("is lost when the field changes again", () => {
		expect(find("p.a = xs.length / 2\n\tp.a = n")).toEqual([UNPROVEN]);
		expect(find("p.a = xs.length / 2\n\tfor i of 0..5 {\n\t\tp.a = 77\n\t}")).toEqual([UNPROVEN]);
	});

	test("isn't proved by a guard on another field", () => {
		expect(
			errors_of(`${PAIR}
func find = (int[] xs, mv Pair p, out Pair: out.a >= 0 && out.a < xs.length) {
	if p.b >= 0 && p.b < xs.length {
		return p
	}
	panic("none")
}
`),
		).toEqual([UNPROVEN]);
	});
});

describe("an inclusive result bound isn't an index", () => {
	const HALF = `
func half = (int[] xs, out int: out >= 0 && out <= xs.length) {
	return xs.length / 2
}
`;
	test("at() rejects it, directly or through a variable", () => {
		for (const body of [
			"return xs.at(half(xs))",
			"const m = half(xs)\n\treturn xs.at(m)",
			"var m = 0\n\tm = half(xs)\n\treturn xs.at(m)",
		]) {
			expect(errors_of(`${HALF}\nfunc use = (int[] xs, out int) {\n\t${body}\n}`)).toHaveLength(1);
		}
	});

	test("uses that need only <= still work", () => {
		expect(
			errors_of(`${HALF}
func most = (int[] xs, int n: n >= 0 && n <= xs.length) {
	Console.write("\\{n}")
}
func use = (int[] xs, out int) {
	most(xs, half(xs))
	const m = half(xs)
	most(xs, m)
	if m < xs.length {
		return xs.at(m)
	}
	var total = 0
	for i of 0..m {
		total += xs.at(i)
	}
	return total
}
`),
		).toEqual([]);
	});

	test("nor is an inclusive lower bound a strict one", () => {
		const use = (op: string) =>
			errors_of(`
func low = (out int: out ${op} 0) {
	return 1
}
func above = (int n: n > 0) {
	Console.write("\\{n}")
}
func use = () {
	const n = low()
	above(n)
}
`);
		expect(use(">")).toEqual([]);
		expect(use(">=")).toHaveLength(1);
	});

	test("nor in a guard, whichever way round it is written", () => {
		const use = (constraint: string, guard: string) =>
			errors_of(`
func want = (int n: ${constraint}) {
	Console.write("\\{n}")
}
func use = (int n) {
	if ${guard} {
		want(n)
	}
}
`);
		for (const constraint of ["n > 0", "0 < n"]) {
			expect(use(constraint, "n > 0")).toEqual([]);
			expect(use(constraint, "n >= 1")).toEqual([]);
			expect(use(constraint, "n >= 0")).toHaveLength(1);
		}
		for (const constraint of ["n < 9", "9 > n"]) {
			expect(use(constraint, "n < 9")).toEqual([]);
			expect(use(constraint, "n <= 9")).toHaveLength(1);
		}
	});
});

describe("a sum that may wrap proves nothing", () => {
	const at = (guard: string, index: string, params = "int i, int j") =>
		errors_of(`
func f = (int[] xs, ${params}, out int) {
	if ${guard} {
		return xs.at(${index})
	}
	return 0
}
`);

	test("two unbounded parts", () => {
		expect(at("i >= 0 && j >= 0 && i + j < xs.length", "i + j")).toEqual([
			"Parameter constraint cannot be verified: index",
		]);
	});

	test("bounding one part by what the other leaves", () => {
		expect(at("i >= 0 && j >= 0 && i < xs.length - j", "i + j")).toEqual([]);
	});

	test("the error says how to fix it", () => {
		const parsed = parse_with_imports(`
func f = (int[] xs, int i, int j, out int) {
	if i >= 0 && j >= 0 && i + j < xs.length {
		return xs.at(i + j)
	}
	return 0
}
`);
		expect(parsed.errors[0].message).toContain("i < n - j");
	});

	test("guarding the sum itself", () => {
		expect(
			errors_of(`
func f = (int[] xs, int i, int j, out int) {
	const k = i + j
	if k >= 0 && k < xs.length {
		return xs.at(k)
	}
	return 0
}
`),
		).toEqual([]);
	});

	test("a literal step past an unbounded value", () => {
		expect(at("i >= 0 && i + 1 < xs.length", "i + 1", "int i")).toHaveLength(1);
		expect(at("i >= 0 && i < xs.length - 1", "i + 1", "int i")).toEqual([]);
		expect(at("i >= 0 && i < xs.length && i + 1 < xs.length", "i + 1", "int i")).toEqual([]);
	});

	test("counters keep their floor", () => {
		expect(
			errors_of(`
func f = (int[] xs, out int) {
	var total = 0
	var i = 0
	while i + 1 < xs.length {
		total += xs.at(i) + xs.at(i + 1)
		i += 2
	}
	return total
}
`),
		).toEqual([]);
	});

	test("a step of unknown size can carry a variable round", () => {
		expect(
			errors_of(`
func f = (int[] xs, int step: step > 0, out int) {
	var total = 0
	var i = 0
	while i < xs.length {
		total += xs.at(i)
		i += step
	}
	return total
}
`),
		).toHaveLength(1);
	});
});
