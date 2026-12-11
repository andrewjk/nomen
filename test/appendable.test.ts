import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";

// The in-place push lowering (list_in_place_push.test.ts) follows the
// `Appendable<T>` conformance of the receiver, not a method named `push`
// (docs/HARDCODED_NAMES.md §5). The trait's primitives hand out a raw slot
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
