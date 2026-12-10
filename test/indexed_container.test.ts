import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// An INDEXED container is any struct whose `at(self, int i)` contract bounds
// `i` by one of its own fields (src/check/utils/indexed_container.ts). The
// checker reads the shape, not the type's name (docs/HARDCODED_NAMES.md §5):
// `for x of` iterates its elements, and a fresh no-argument construction
// pins the count field at its default.

const TYPES = `
struct Tens {
	var length = 3
	func at = (self, int i: i >= 0 && i < self.length, out int) {
		return i * 10
	}
}

struct Odds {
	var count = 2
	func at = (self, int i: i >= 0 && i < self.count, out int) {
		return i * 2 + 1
	}
}

mv struct Pair<T> {
	var T a
	var T b
	var length = 2
	func at = (self, int i: i >= 0 && i < self.length, out T) {
		if i == 0 {
			return self.a
		}
		return self.b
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

describe("indexed containers by shape", () => {
	test("a fresh construction pins the count field at its default", () => {
		expect(errors_of(`const o = Odds()\n\tConsole.write(o.at(1).to_string())`)).toEqual([]);
		expect(errors_of(`const o = Odds()\n\tConsole.write(o.at(2).to_string())`)).toEqual([
			"Parameter constraint not satisfied: i",
		]);
	});

	test("'ref' iteration names the user's container", () => {
		expect(errors_of(`const t = Tens()\n\tfor ref x of t {\n\t}`)).toEqual([
			"'ref' iteration is not supported for Tens — index explicitly (for i of 0..xs.length) and use .set to write back",
		]);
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
	const t = Tens()
	for x of t {
		Console.write("\\{x} ")
	}
	const p = Pair<string>("x", "y")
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
				`indexed_container_${arch}`,
				"1 3 0 10 20 x y 4",
				true,
				{ arches: [arch], audit: true },
			);
		});
	}
});
