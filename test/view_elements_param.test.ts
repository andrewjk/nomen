import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

const opts = { audit: true, js: true };

// `view string[]` / `view Array<string>` spell a view of string ELEMENTS
// (what `words.slice(a, b)` yields); plain `view string` stays a view of one
// string's chars.
describe("view parameters of string elements", () => {
	test("view string[] and view Array<string>", async () => {
		const input = `import System
func count = (view string[] words, out int) {
	var t = 0
	for w of words {
		t = t + w.length
	}
	return t + words.length
}
func first = (view Array<string> words, out string) {
	var r = ""
	for w of words {
		r = w.copy()
	}
	return r
}
pub func main = () {
	const words = ["a", "bb", "ccc"]
	var Array<string> heap = Array<string>("x" + "yz", "w")
	Console.write_line("\\{count(words.slice(0, 2))} \\{first(words.slice(1, 3))} \\{count(heap.slice(0, 2))}")
}
`;
		await build_and_check_output(input, "view_elements_param", "5 ccc 6", true, opts);
	});

	test("a view of chars is not a view string[]", () => {
		const parsed = parse_with_imports(`func f = (view string[] v, out int) {
	return v.length
}
const s = "abc"
const n = f(s.slice(0, 2))`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Type mismatch in param: a view of a string's chars (expected a view of string elements)",
		]);
	});

	test("a string is not a view string[]", () => {
		const parsed = parse_with_imports(`func f = (view string[] v, out int) {
	return v.length
}
const n = f("abc")`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Type mismatch in param: a string (expected a view of string elements)",
		]);
	});

	test("a view has no fixed length", () => {
		const parsed = parse_with_imports(`func f = (view string[3] v, out int) {
	return v.length
}`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"a view cannot have a fixed length or be nullable — spell 'view string[]'",
		]);
	});

	test("view int[] is view int, and view int[][] views rows", async () => {
		const input = `import System
func g = (view int[] v, out int) {
	var t = 0
	for x of v {
		t = t + x
	}
	return t
}
func h = (view int v, out int) {
	return g(v)
}
func k = (view int[][] rows, out int) {
	var t = 0
	for r of rows {
		t = t + r.length
	}
	return t
}
pub func main = () {
	const ints = [1, 2, 3]
	const grid = [[1, 2], [3], [4, 5, 6]]
	Console.write_line("\\{g(ints.slice(0, 2))} \\{h(ints.slice(1, 3))} \\{k(grid.slice(0, 2))}")
}
`;
		await build_and_check_output(input, "view_elements_param_ints", "3 5 3", true, opts);
	});
});
