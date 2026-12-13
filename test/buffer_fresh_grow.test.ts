import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Buffer.grow_int / grow_u32 / grow take a fresh slab from calloc (one
// call, already zeroed) instead of realloc(NULL) + memset. The program
// grows each shape from empty (the calloc path) and again from a live
// slab (the realloc + memset path), reads back the zeroed slots, and
// churns BigInt temporaries, whose storage only ever takes the fresh
// path. The harness builds with the audit runtime, so a calloc that the
// counter missed would read as a stale free.
const PROGRAM = `
struct Point {
	var int x
	var int y
}


// Buffer<int>: a fresh grow (calloc) reads back zeroed, a second grow
// (realloc) keeps the old slots and zeroes the new ones.
var ints = Buffer<int>()
ints.grow(3)
var zero_sum = 0
var i = 0
while i < ints.cap; i += 1 {
	zero_sum += ints.load(i)
}
ints.replace(0, 7)
ints.replace(1, 8)
ints.grow(20)
var tail_sum = 0
i = 2
while i < ints.cap; i += 1 {
	tail_sum += ints.load(i)
}
Console.write_line("ints \\{ints.load(0)} \\{ints.load(1)} \\{zero_sum} \\{tail_sum} \\{ints.cap}")

// Buffer<Point>: the T_SIZE grow.
var pts = Buffer<Point>()
pts.grow(2)
const p0 = pts.load(1)
pts.replace(0, Point(3, 4))
pts.grow(9)
const p8 = pts.load(8)
Console.write_line("pts \\{p0.x} \\{p0.y} \\{pts.load(0).x} \\{pts.load(0).y} \\{p8.x} \\{p8.y}")

// List<string>: string slots grow through the T_SIZE path too.
var names = List<string>()
var j = 0
while j < 10; j += 1 {
	names.push("n\\{j}")
}
var total_len = 0
for n of names {
	total_len += n.length
}
Console.write_line("names \\{names.length} \\{total_len}")

// BigInt temporaries: every one takes the fresh-slab path once.
var acc = BigInt(1)
var k = 1
while k <= 30; k += 1 {
	var t = BigInt()
	var f = BigInt()
	var scratch = BigInt()
	f.set_int(k)
	t.mul_to(acc, f, ref scratch)
	acc.copy_from(t)
}
var sum = BigInt()
sum.add_to(acc, acc)
Console.write_line("fact \\{acc.len} \\{sum.len} \\{acc.get(0)}")
`;

test("Buffer fresh grow is zeroed and audit-clean (both backends)", async () => {
	await build_and_check_output(
		PROGRAM,
		"buffer_fresh_grow",
		"ints 7 8 0 0 32\npts 0 0 3 4 0 0\nnames 10 20\nfact 2 2 9682165104862298112\n",
	);
});
