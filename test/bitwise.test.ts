import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("bitwise");

describe("bitwise build", () => {
	batch.test(
		"bitwise AND",
		`
const int a = 12
const int b = 10
const int c = a & b
Console.write("\\{c}")
`,
		"bitwise_and",
		"8",
	);

	batch.test(
		"bitwise OR",
		`
const int a = 12
const int b = 10
const int c = a | b
Console.write("\\{c}")
`,
		"bitwise_or",
		"14",
	);

	batch.test(
		"bitwise XOR",
		`
const int a = 12
const int b = 10
const int c = a ^ b
Console.write("\\{c}")
`,
		"bitwise_xor",
		"6",
	);

	batch.test(
		"left shift",
		`
const int a = 3
const int b = a << 2
Console.write("\\{b}")
`,
		"bitwise_lsl",
		"12",
	);

	batch.test(
		"right shift",
		`
const int a = 16
const int b = a >> 2
Console.write("\\{b}")
`,
		"bitwise_asr",
		"4",
	);

	batch.test(
		"bitwise with comparison and AND",
		`
const int a = 15
const int b = 6
const int c = a & b
Console.write("\\{c}")
`,
		"bitwise_and_2",
		"6",
	);

	batch.test(
		"bitwise combined with arithmetic",
		`
const int a = 5
const int b = 3
const int c = (a | b) + 1
Console.write("\\{c}")
`,
		"bitwise_combined",
		"8",
	);
});
