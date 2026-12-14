import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("cast");

// BUILD
describe("cast build", () => {
	batch.test(
		"int8 to int widening",
		`
var int8 x = 5
var int y = x as int
Console.write("\\{y}")
`,
		"cast_int8_int",
		"5",
	);

	batch.test(
		"uint8 to int widening",
		`
var uint8 x = 200
var int y = x as int
Console.write("\\{y}")
`,
		"cast_uint8_int",
		"200",
	);

	batch.test(
		"int to int8 truncation",
		`
var int x = 258
var int8 y = x as int8
Console.write("\\{y}")
`,
		"cast_int_int8",
		"2",
	);

	batch.test(
		"int to uint8 truncation",
		`
var int x = 300
var uint8 y = x as uint8
Console.write("\\{y}")
`,
		"cast_int_uint8",
		"44",
	);

	batch.test(
		"int16 to int widening",
		`
var int16 x = 1000
var int y = x as int
Console.write("\\{y}")
`,
		"cast_int16_int",
		"1000",
	);

	batch.test(
		"same type cast is no-op",
		`
var int x = 42
var int y = x as int
Console.write("\\{y}")
`,
		"cast_same_type",
		"42",
	);

	batch.test(
		"cast in expression",
		`
var int8 x = 10
var int y = (x as int) + 5
Console.write("\\{y}")
`,
		"cast_in_expr",
		"15",
	);

	batch.test(
		"cast with declaration value",
		`
var int8 x = 100
const y = x as int
Console.write("\\{y}")
`,
		"cast_decl_value",
		"100",
	);

	batch.test(
		"uint to int cast",
		`
var uint x = 42
var int y = x as int
Console.write("\\{y}")
`,
		"cast_uint_int",
		"42",
	);

	batch.test(
		"int8 negative widening",
		`
var int8 x = -1
var int y = x as int
Console.write("\\{y}")
`,
		"cast_int8_neg",
		"-1",
	);

	batch.test(
		"cast in function",
		`
func convert = (int8 val, out int) {
	return val as int
}
var int8 x = 7
const y = convert(x)
Console.write("\\{y}")
`,
		"cast_in_func",
		"7",
	);

	batch.test(
		"chained cast",
		`
var int8 x = 5
var int y = x as int
var int z2 = y as int
Console.write("\\{z2}")
`,
		"cast_chained",
		"5",
	);
});

// ERRORS
describe("cast errors", () => {
	test("cannot cast string to int", () => {
		const input = `
func test = (out int) {
	const x = "hello"
	const y = x as int
	return 0
}
`;
		const expected = [test_error(input, "Cannot cast from string to int", 4, 12)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("cannot cast int to string", () => {
		const input = `
func test = (out int) {
	const x = 5
	const y = x as string
	return 0
}
`;
		const expected = [test_error(input, "Cannot cast from int to string", 4, 12)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("cannot cast bool to string", () => {
		const input = `
func test = (out int) {
	const x = true
	const y = x as string
	return 0
}
`;
		const expected = [test_error(input, "Cannot cast from bool to string", 4, 12)];
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});
