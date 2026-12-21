import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("buffer_struct_copy");

// Buffer.load and Buffer.store copy a 24- to 48-byte element as word
// pairs on aarch64 (no memcpy call); wider elements keep the call.
describe("buffer struct element copies", () => {
	batch.test(
		"elements of 16 to 56 bytes round-trip through a List",
		`
struct W2 {
	var int a
	var int b
}

struct W3 {
	var int a
	var int b
	var int c
}

struct W4 {
	var int a
	var int b
	var int c
	var int d
}

struct W5 {
	var int a
	var int b
	var int c
	var int d
	var int e
}

struct W6 {
	var int a
	var int b
	var int c
	var int d
	var int e
	var int f
}

var l2 = List<W2>()
var l3 = List<W3>()
var l4 = List<W4>()
var l5 = List<W5>()
var l6 = List<W6>()
for i of 0..5 {
	l2.push(W2(i, i + 1))
	l3.push(W3(i, i + 1, i + 2))
	l4.push(W4(i, i + 1, i + 2, i + 3))
	l5.push(W5(i, i + 1, i + 2, i + 3, i + 4))
	l6.push(W6(i, i + 1, i + 2, i + 3, i + 4, i + 5))
}
if l2.length == 5 && l3.length == 5 && l4.length == 5 && l5.length == 5 && l6.length == 5 {
	l2.set(1, W2(70, 71))
	l3.set(2, W3(80, 81, 82))
	l4.set(3, W4(90, 91, 92, 93))
	l5.set(4, W5(10, 11, 12, 13, 14))
	l6.set(0, W6(20, 21, 22, 23, 24, 25))
}
var sum = 0
for i of 0..l6.length {
	if i >= l2.length || i >= l3.length || i >= l4.length || i >= l5.length {
		break
	}
	const w2 = l2.at(i)
	const w3 = l3.at(i)
	const w4 = l4.at(i)
	const w5 = l5.at(i)
	const w6 = l6.at(i)
	sum = sum * 7 + w2.a + w2.b * 3 + w3.c * 5 + w4.d * 11 + w5.e * 13 + w6.f * 17 + w6.a
	Console.write("\\{w3.a},\\{w3.b},\\{w3.c} \\{w4.a},\\{w4.d} \\{w5.a},\\{w5.e} \\{w6.a},\\{w6.f}\\n")
}
Console.write("\\{sum}\\n")
`,
		"buffer_struct_copy_widths",
		`0,1,2 0,3 0,4 20,25
1,2,3 1,4 1,5 1,6
80,81,82 2,5 2,6 2,7
3,4,5 90,93 3,7 3,8
4,5,6 4,7 10,14 4,9
1521264
`,
	);
});
