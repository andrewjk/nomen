import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_module } from "./spec/_helpers";

// A string captured by a lambda inside a lambda: each environment has its own
// copy, so the outer lambda can run again and make another inner one.
describe("a string captured through two lambdas", () => {
	const batch = output_batch("nested_lambda_captures");

	const CALL = `func call = (func () f) {
	f()
}
func twice = (func () f) {
	f()
	f()
}
`;
	batch.test(
		"read by the inner lambda",
		`${CALL}
func test = () {
	const s = "abc".to_string()
	twice(() => twice(() => Console.write("\\{s} ")))
}
test()
`,
		"nested_lambda_string",
		"abc abc abc abc ",
	);
	batch.test(
		"three deep, with a number",
		`${CALL}
func test = () {
	const s = "abc".to_string()
	const n = 4
	twice(() => call(() => call(() => Console.write("\\{s}\\{n} "))))
}
test()
`,
		"nested_lambda_three",
		"abc4 abc4 ",
	);
	batch.test(
		"from an owned parameter",
		`${CALL}
func test = (mv string s) {
	twice(() => call(() => Console.write("\\{s} ")))
}
test("own".to_string())
`,
		"nested_lambda_param",
		"own own ",
	);
});

const messages = (source: string) => compile_module(source).map((e) => e.message);

test("an owning struct can't be moved through a lambda that may run again", () => {
	expect(
		messages(`
mv struct Bag {
	mv xs = List<int>()
}
func call = (func () f) {
	f()
}
pub func main = () {
	const bag = Bag()
	call(() => call(() => Console.write("\\{bag.xs.length}")))
}
`),
	).toEqual([
		"Cannot capture 'bag' in a closure: it would be moved out of the lambda around this one, which may run more than once --> pass it to the inner lambda as a parameter",
	]);
});

test("a borrowed string parameter is called a borrowed parameter", () => {
	expect(
		messages(`
func call = (func () f) {
	f()
}
func show = (string name) {
	call(() => Console.write(name))
}
`),
	).toEqual([
		"Cannot capture 'name' in a closure: it is a borrowed parameter --> capture a copy ('const s = name.copy()'), or take it as 'mv'",
	]);
});
