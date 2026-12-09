import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";

const system = get_library(path.resolve(import.meta.dirname, "../core"));

test("interpolating a method reference is a compile error", () => {
	const input = `import System
mv struct Counter {
  var int n = 0
  func count = (self, out int) { return self.n }
}
pub func main = () {
  const c = Counter()
  const sb = StringBuilder()
  Console.write("\\{c.count} \\{sb.length}")
}
`;
	const parsed = parse(input, system);
	const message = "A function value has no string form — call it with '()' to use its result";
	expect(parsed.errors.map((e) => [e.message, e.line])).toEqual([
		[message, 9],
		[message, 9],
	]);
});

test("calling the method inside the interpolation still works", () => {
	const input = `import System
pub func main = () {
  const sb = StringBuilder()
  Console.write("\\{sb.length()}")
}
`;
	expect(parse(input, system).errors).toEqual([]);
});
