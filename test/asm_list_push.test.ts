import { afterEach, expect, test } from "vite-plus/test";

import {
	list_push_lines,
	push_shape,
	set_list_push_enabled,
} from "../src/build_aarch64/asm_list_push";
import { output_batch } from "./output_batch";

afterEach(() => set_list_push_enabled(true));

const PUSH = `
.p2align 2
_push:
ldr x9, [x0, #8]
ldr x10, [x0, #32]
cmp x9, x10
b.ge Lslow
ldr x11, [x0, #24]
add x11, x11, x9, lsl #3
str x1, [x11]
add x9, x9, #1
str x9, [x0, #8]
ret
Lslow:
b _push_slow
`
	.trim()
	.split("\n");

function fill(body: string, callee = PUSH): string[] {
	return `
.p2align 2
_fill:
stp x29, x30, [sp, #-16]!
stp x19, x20, [sp, #-16]!
stp x21, x22, [sp, #-16]!
sub sp, sp, #96
mov x29, sp
mov x19, x0
mov x20, x1
mov x21, x2
mov x22, #0
L.top:
${body.trim()}
add x22, x22, #1
cmp x22, x21
b.lt L.top
add sp, sp, #96
ldp x21, x22, [sp], #16
ldp x19, x20, [sp], #16
ldp x29, x30, [sp], #16
ret`
		.trim()
		.split("\n")
		.concat(callee);
}

const grows = (lines: string[]): number => lines.filter((l) => l.startsWith("b.ge Lgrow_")).length;

test("list push -- a push is known by its code", () => {
	const at = PUSH.indexOf("_push:");
	expect(push_shape(PUSH, at)).toEqual({
		length: 8,
		capacity: 32,
		buffer: 24,
		shift: 3,
		result: "self",
	});
	const without = (line: string, to: string[] = []): string[] =>
		PUSH.flatMap((l) => (l === line ? to : [l]));
	// The length isn't written, or grows by two.
	expect(push_shape(without("str x9, [x0, #8]"), at)).toBe(null);
	expect(push_shape(without("add x9, x9, #1", ["add x9, x9, #2"]), at)).toBe(null);
	// No room test, another store, a value other than the argument.
	expect(push_shape(without("b.ge Lslow"), at)).toBe(null);
	expect(push_shape(without("ret", ["str x1, [x0, #40]", "ret"]), at)).toBe(null);
	expect(push_shape(without("str x1, [x11]", ["str x10, [x11]"]), at)).toBe(null);
	// A store wider than what the argument was cut to.
	const cut = ["str w1, [x29, #0]", "ldrsw x1, [x29, #0]", "str x1, [x11]"];
	expect(push_shape(without("str x1, [x11]", cut), at)).toBe(null);
});

test("list push -- the call moves out of the loop", () => {
	const input = fill("mov x0, x19\nmov x1, x22\nbl _push");
	const out = list_push_lines(input);
	expect(grows(out)).toBe(1);
	const top = out.indexOf("L.top:");
	const loop = out.slice(top, out.indexOf("b.lt L.top"));
	expect(loop.some((l) => l.startsWith("bl "))).toBe(false);
	// The length is stored on every push.
	expect(loop.some((l) => /^str x\d+, \[x0, #8\]$/.test(l))).toBe(true);
	// The call reads the list's words again.
	const grow = out.slice(out.findIndex((l) => /^Lgrow_\d+:$/.test(l)));
	expect(grow[1]).toBe("bl _push");
	expect(grow.filter((l) => /^ldr x\d+, \[x19, #\d+\]$/.test(l)).length).toBe(3);
	set_list_push_enabled(false);
	expect(list_push_lines(input)).toBe(input);
});

test("list push -- stays when something else could write the list", () => {
	const push = "mov x0, x19\nmov x1, x22\nbl _push\n";
	// Another call, a store through a pointer, a list that moves.
	expect(grows(list_push_lines(fill(`${push}bl _other`)))).toBe(0);
	expect(grows(list_push_lines(fill(`${push}str xzr, [x20, #8]`)))).toBe(0);
	expect(grows(list_push_lines(fill("add x0, x19, x22, lsl #3\nmov x1, x22\nbl _push")))).toBe(0);
	// Two pointers may be the same list.
	expect(grows(list_push_lines(fill(`${push}mov x0, x20\nmov x1, x22\nbl _push`)))).toBe(0);
	// A frame list whose length the loop sets.
	const frame = "add x0, x29, #16\nmov x1, x22\nbl _push";
	expect(grows(list_push_lines(fill(frame)))).toBe(1);
	expect(grows(list_push_lines(fill(`${frame}\nstr xzr, [x29, #24]`)))).toBe(0);
});

test("list push -- what the caller reads from x0 is still there", () => {
	const returning = (line: string): string[] =>
		PUSH.flatMap((l) => (l === "ret" ? [line, l] : [l]));
	const body = "mov x0, x19\nmov x1, x22\nbl _push\nadd x20, x20, x0";
	const length = list_push_lines(fill(body, returning("mov x0, x9")));
	expect(grows(length)).toBe(1);
	const at = length.findIndex((l) => /^Lpushed_\d+:$/.test(l));
	expect(length[at - 1]).toMatch(/^mov x0, x\d+$/);
	// Anything else the callee returns can't be told here.
	expect(grows(list_push_lines(fill(body, returning("mov x0, x10"))))).toBe(0);
});

const batch = output_batch("asm_list_push");
batch.test(
	"pushes in loops keep their lists right as they grow",
	`
mv struct Table {
	mv rows = List<int>()
	mv cells = List<int>()
}
func table = (int n, mv out Table) {
	var t = Table()
	for r of 0..n {
		t.rows.push(t.cells.length)
		for c of 0..r {
			if (r + c) % 3 != 1 {
				t.cells.push(r * 10 + c)
			}
		}
	}
	return t
}
func split = (ref List<int> low { items }, ref List<int> high { items }, int n) {
	for i of 0..n {
		if i % 3 == 0 {
			low.push(i)
		}
		if i % 3 != 0 {
			high.push(i - 100)
		}
	}
}
func running = (int n, out int) {
	var list = List<int>()
	var acc = 1
	for i of 0..n {
		list.push(acc)
		acc = acc + list.at(list.length - 1) + list.length
		if acc > 4000 {
			break
		}
	}
	return acc * 100 + list.length
}
func narrow = (int n, out int) {
	var bytes = List<uint8>()
	var halves = List<float>()
	for i of 0..n {
		const uint8 b = (i * 7) as uint8
		const h = (i as float) * 0.5
		bytes.push(b)
		halves.push(h)
	}
	var sum = 0
	for i of 0..bytes.length {
		sum += bytes.at(i) as int
	}
	for i of 0..halves.length {
		sum += (halves.at(i) * 2.0) as int
	}
	return sum
}
for n of 0..10 {
	const t = table(n)
	var sum = 0
	for i of 0..t.cells.length {
		sum = sum * 3 + t.cells.at(i)
	}
	for i of 0..t.rows.length {
		sum = sum * 3 + t.rows.at(i)
	}
	var low = List<int>()
	var high = List<int>()
	split(ref low, ref high, n)
	split(ref high, ref low, n)
	var mix = 0
	for i of 0..low.length {
		mix = mix * 5 + low.at(i)
	}
	for i of 0..high.length {
		mix = mix * 5 + high.at(i)
	}
	Console.write_line("\\{sum} \\{mix} \\{running(n)} \\{narrow(n)}")
}
`,
	"asm_list_push_grow",
	"0 0 100 0\n0 0 301 0\n0 -2970 802 8\n2187 -77090 1903 24\n68933 -338572 4204 48\n1901242 -8470272 8905 80\n463473450 -211713122 18406 120\n112629358504 -179659354 37507 168\n27368952865748 -4489324104 75808 224\n59855900494145451 -112220069604 152509 288\n",
);
