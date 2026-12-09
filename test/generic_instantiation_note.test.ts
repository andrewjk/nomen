import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";

const system = get_library(path.resolve(import.meta.dirname, "../core"));

test("an error in a generic body names the call that instantiated it", () => {
	const input = `import System
mv struct Cat {
  var int lives = 9
}
func describe_all<T> = (T a, T b, out string) {
  return a.to_string() + ", " + b.to_string()
}
pub func main = () {
  Console.write_line(describe_all(Cat(), Cat()))
}
`;
	const parsed = parse(input, system);
	expect(parsed.errors.length).toBeGreaterThan(0);
	for (const e of parsed.errors) {
		expect(e.line).toBe(6);
		expect(e.instantiated).toEqual([
			{ at: expect.any(Number), with: "T = Cat", line: 9, column: 22 },
		]);
	}
});

test("nested instantiations chain, innermost first", () => {
	const input = `import System
mv struct Cat {
  var int lives = 9
}
func describe<T> = (T a, out string) {
  return a.to_string()
}
func twice<U> = (U a, out string) {
  return describe(a) + describe(a)
}
pub func main = () {
  Console.write_line(twice(Cat()))
}
`;
	const parsed = parse(input, system);
	expect(parsed.errors.length).toBeGreaterThan(0);
	const chain = parsed.errors[0].instantiated?.map((i) => [i.with, i.line]);
	expect(chain).toEqual([
		["T = Cat", 9],
		["U = Cat", 12],
	]);
});
