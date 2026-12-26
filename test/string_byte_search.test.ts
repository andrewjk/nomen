import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// One-byte searches read text eight bytes at a time, end with a word that
// overlaps bytes already searched, and leave far matches to memchr: every
// length, a separator at every place, from every start, against a plain loop.
// '-' is ',' ^ 1, the byte a carry between bytes would report by mistake.
const PROGRAM = `
func plain_find = (string text, char byte, int from, out int) {
	for i of from..text.length {
		if text.at_or(i, 'x') == byte {
			return i
		}
	}
	return -1
}

func check = (string text, string byte, out int) {
	var wrong = 0
	var expected = 1
	const c = byte.at_or(0, 'x')
	for from of 0..text.length + 1 {
		const found = plain_find(text, c, from)
		if text.index_of_from(byte, from) != found {
			wrong += 1
		}
		if from < text.length && text.at_or(from, 'x') == c {
			expected += 1
		}
	}
	const parts = text.split(byte).to_list()
	if parts.length != expected {
		wrong += 1
	}
	var joined = ""
	for i of 0..parts.length {
		if i > 0 {
			joined = joined + byte
		}
		joined = joined + parts.at(i)
	}
	if joined != text {
		wrong += 1
	}
	return wrong
}

var wrong = 0
var sum = 0
for n of 0..75 {
	// '-' is ',' ^ 1 and the high bytes have their top bit set.
	var text = ""
	for i of 0..n {
		text = text + "-+ém-".substring(i % 6, i % 6 + 1)
	}
	wrong += check(text, ",")
	for at of 0..n {
		const one = text.substring(0, at) + "," + text.substring(at + 1, n)
		wrong += check(one, ",")
		const two = one.substring(0, at / 2) + "," + one.substring(at / 2 + 1, n)
		wrong += check(two, ",")
		wrong += check(two, "-")
		sum += two.split(",").to_list().length
	}
}
Console.write_line("\\{wrong} \\{sum}")
`;

describe("one-byte search and split", () => {
	const batch = output_batch("string_byte_search");

	batch.test(
		"index_of_from and split agree with a plain loop",
		PROGRAM,
		"string_byte_search",
		"0 8251\n",
	);
});
