import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// String `==` and `hash` are hand-written per backend, and read text a word
// at a time with ends that overlap: every length, and a changed byte at every
// place. `==` calls memcmp past 64 bytes, and its callers keep values in
// scratch registers across it (asm_call_clobbers.ts).
const HELPERS = `
// The text of length n this test compares and hashes.
func letters = (int n, mv out string) {
	var text = ""
	for i of 0..n {
		const at = i * 7 % 26
		text = text + "abcdefghijklmnopqrstuvwxyz".substring(at, at + 1)
	}
	return text
}

// Values live across ==, whose long-text path calls memcmp.
func matches = (string a, string b, int p, int q, int r, out int) {
	var total = p * 3 + q
	if a == b {
		total = total + r * 100
	}
	if b == a {
		total = total + p * 1000
	}
	return total + q * 10000 + r
}
`;

describe("string equality and hash", () => {
	const batch = output_batch("string_equality_hash");

	batch.test(
		"every length and every changed byte",
		`${HELPERS}
var equal = 0
var wrong = 0
var sum = 0 as uint
for n of 0..140 {
	const text = letters(n)
	const same = letters(n)
	if text == same && text.hash() == same.hash() {
		equal = equal + 1
	}
	sum = (sum ^ text.hash()) * 31
	for at of 0..n {
		const other = text.substring(0, at) + "~" + text.substring(at + 1, n)
		if text == other || text.hash() == other.hash() {
			wrong = wrong + 1
		}
	}
}
Console.write_line("\\{equal} \\{wrong} \\{sum}")
`,
		"string_equality_every_byte",
		"140 0 12535219020441162019\n",
	);

	batch.test(
		"values kept across short and long compares",
		`${HELPERS}
for n of [3, 9, 64, 65, 130] {
	const text = letters(n)
	const same = letters(n)
	const other = letters(n - 1) + "~"
	Console.write_line("\\{matches(text, same, 2, 3, 4)} \\{matches(text, other, 2, 3, 4)}")
}
`,
		"string_equality_kept_values",
		"32413 30013\n".repeat(5),
		{ audit: true, js: true },
	);
});
