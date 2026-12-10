import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// A call's result length comes from its `out.length == …` contract,
// evaluated over the operands' literal lengths — not from the method's name
// (docs/HARDCODED_NAMES.md §3). `copy` and `add` (`+`) are library
// instances; any method with such a contract gets the same inference.

const TWICE = `
struct Twice {
	func of = (self, int[] xs, out int[]: out.length == xs.length * 2) {
		const ys = xs.copy()
		return ys + ys
	}
}

func doubled = (int[] xs, out int[]: out.length == xs.length * 2) {
	const ys = xs.copy()
	return ys + ys
}

func five = (out int[]: out.length == 5) {
	return Array<int>.with(7, 5)
}
`;

function errors_of(body: string): string[] {
	const parsed = parse_with_imports(`${TWICE}
pub func main = () {
	var a = [1, 2, 3]
	${body}
}
`);
	return parsed.errors.map((e) => e.message.split("\n")[0]);
}

describe("result length from the return contract", () => {
	test("copy keeps the receiver's length", () => {
		expect(errors_of(`Console.write(a.copy().at(2).to_string())`)).toEqual([]);
		expect(errors_of(`var b = a.copy()\n\tConsole.write(b.at(3).to_string())`)).toEqual([
			"Parameter constraint not satisfied: index",
		]);
	});

	test("+ sums the operands' lengths", () => {
		expect(errors_of(`var c = a + [4, 5]\n\tConsole.write(c.at(4).to_string())`)).toEqual([]);
		expect(errors_of(`var c = a + [4, 5]\n\tConsole.write(c.at(5).to_string())`)).toEqual([
			"Parameter constraint not satisfied: index",
		]);
	});

	test("a user method's arithmetic contract is evaluated too", () => {
		expect(errors_of(`var c = Twice().of(a)\n\tConsole.write(c.at(5).to_string())`)).toEqual([]);
		expect(errors_of(`var c = Twice().of(a)\n\tConsole.write(c.at(6).to_string())`)).toEqual([
			"Parameter constraint not satisfied: index",
		]);
	});

	test("a free function's contract gives its result a length", () => {
		expect(errors_of(`var c = doubled(a)\n\tConsole.write(c.at(5).to_string())`)).toEqual([]);
		expect(errors_of(`var c = doubled(a)\n\tConsole.write(c.at(6).to_string())`)).toEqual([
			"Parameter constraint not satisfied: index",
		]);
		expect(errors_of(`Console.write(five().at(4).to_string())`)).toEqual([]);
		expect(errors_of(`Console.write(five().at(5).to_string())`)).toEqual([
			"Parameter constraint not satisfied: index",
		]);
	});

	for (const arch of ["c", "aarch64"]) {
		test(`a free function's sized result runs (${arch})`, async () => {
			await build_and_check_output(
				`import System
${TWICE}
pub func main = () {
	var a = [1, 2, 3]
	var c = doubled(a)
	Console.write("\\{c.at(5)} \\{c.length} \\{five().at(4)} \\{Twice().of(a).at(4)}")
}
`,
				`return_length_contract_${arch}`,
				"3 6 7 2",
				true,
				{ arches: [arch], audit: true },
			);
		});
	}
});
