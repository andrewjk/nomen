import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import test_error from "./test_error";

// Spellings from other languages get one error naming the Nomen form, with
// no cascade of unrelated errors after it (src/parse/utils/foreign_idioms.ts).
describe("foreign idiom errors", () => {
	test("`fn` names the `func` form", () => {
		const input = `
fn add(x: int) -> int {
  return x
}
const y = 1
`;
		const expected = [
			test_error(
				input,
				"'fn' isn't Nomen — declare a function as 'func add = (int x, out int) { ... }'",
				2,
				1,
			),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`let x =` names `const`", () => {
		const input = `
let y = 5
var z = y + 1
`;
		const expected = [
			test_error(
				input,
				"'let' yields a branch value — declare a binding with 'const' (or 'var' if it changes)",
				2,
				1,
			),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`let mut x =` names `var`", () => {
		const input = `
let mut y = 5
y += 1
`;
		const expected = [
			test_error(input, "'let mut' isn't Nomen — declare a binding that changes with 'var'", 2, 1),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`? :` in an expression names the `if` expression", () => {
		const input = `
const ok = true
const n = ok ? 1 : 2
`;
		const expected = [
			test_error(input, "'? :' isn't Nomen — write 'if cond -> a else -> b'", 3, 14),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`? :` as a statement names the `if` expression", () => {
		const input = `
func f = (bool ok) {
  ok ? f(true) : f(false)
}
`;
		const expected = [
			test_error(input, "'? :' isn't Nomen — write 'if cond -> a else -> b'", 3, 6),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`++` and `--` name the compound assignment", () => {
		const input = `
var i = 0
i++
i--
`;
		const expected = [
			test_error(input, "'++' isn't Nomen — write 'x += 1'", 3, 2),
			test_error(input, "'--' isn't Nomen — write 'x -= 1'", 4, 2),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`:=` names `const`", () => {
		const input = `
x := 5
`;
		const expected = [
			test_error(
				input,
				"':=' isn't Nomen — declare with 'const x = …' (or 'var' if it changes)",
				2,
				3,
			),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("C-style `for` names the range loop", () => {
		const input = `
for (var i = 0; i < 3; i += 1) {
}
const y = 1
`;
		const expected = [
			test_error(
				input,
				"C-style 'for (…; …; …)' isn't Nomen — write 'for i of 0..n' (or a 'while' loop)",
				2,
				5,
			),
		];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`nil` names `null`", () => {
		const input = `
var int? x = nil
`;
		const expected = [test_error(input, "Unknown value: nil — Nomen spells it 'null'", 2, 14)];
		expect(parse(input).errors).toEqual(expected);
	});

	test("`fn` as a name and `let` as a branch value still parse", () => {
		const input = `
const fn = 1
const y = if fn > 0 {
  let fn
} else {
  let 2
}
`;
		expect(parse(input).errors).toEqual([]);
	});
});
