import { describe, expect, test } from "vite-plus/test";

import { field_licm_lines } from "../src/build_aarch64/asm_field_licm";
import { output_batch } from "./output_batch";

/** sum-like kernel: `body` between the index test and the increment. */
const loop = (...body: string[]): string[] => [
	"step:",
	"// param_fields step x0 16 32",
	"mov x15, x0",
	"mov x12, #0",
	"L.top:",
	"ldr x2, [x15, #16]",
	"cmp x12, x2",
	"b.ge L.end",
	"ldr x3, [x15, #32]",
	...body,
	"add x12, x12, #1",
	"b L.top",
	"L.end:",
	"ret",
];

const run = (lines: string[]): string[] => field_licm_lines(lines).filter((l) => l !== "");
const before_loop = (out: string[]): string[] =>
	out.slice(0, out.indexOf("L.top:")).filter((l) => l.startsWith("ldr"));

test("field licm -- header fields load once when the loop stores elements", () => {
	const out = run(loop("ldr d0, [x3, x12, lsl #3]", "str d0, [x3, x12, lsl #3]"));
	expect(before_loop(out)).toEqual(["ldr x16, [x15, #16]", "ldr x17, [x15, #32]"]);
	expect(out.slice(out.indexOf("L.top:")).join("\n")).not.toContain("[x15,");
});

test("field licm -- an element address computed above its store counts", () => {
	const out = run(loop("lsl x1, x12, #3", "add x0, x3, x1", "str x12, [x0]"));
	expect(before_loop(out)).toHaveLength(2);
});

test("field licm -- other stores keep the loads in the loop", () => {
	for (const store of [
		["str x12, [x15, #16]"],
		["str x12, [x3]"],
		["stp x12, x12, [x3]"],
		["str q0, [x3, x12, lsl #3]"],
		["str x12, [x3, x12]"],
		["add x0, x3, x12", "str x12, [x0]"],
		["bl _f"],
	]) {
		expect(before_loop(run(loop(...store)))).toEqual([]);
	}
});

test("field licm -- narrow and frame stores can't write a field", () => {
	for (const store of ["strb w12, [x3, x12]", "str w12, [x3, #4]", "str x12, [x29, #8]"]) {
		expect(before_loop(run(loop(store)))).toHaveLength(2);
	}
});

test("field licm -- only known offsets of a register that keeps its parameter", () => {
	const unknown = loop().map((l) => l.replace("x0 16 32", "x0 16"));
	expect(before_loop(run(unknown))).toEqual(["ldr x16, [x15, #16]"]);
	const other = loop().map((l) => l.replace("param_fields step", "param_fields other"));
	expect(before_loop(run(other))).toEqual([]);
	expect(before_loop(run(loop("add x15, x15, #8")))).toEqual([]);
	const late = loop();
	late.splice(2, 0, "mov x0, x1");
	expect(before_loop(run(late))).toEqual([]);
});

test("field licm -- a call below the loop matters only if it can run again", () => {
	const base = loop();
	const end = base.length - 1;
	const called = [...base.slice(0, end), "bl _f", "mov x15, #0", ...base.slice(end)];
	expect(before_loop(run(called))).toHaveLength(2);
	// Around an outer loop, it runs before the inner one's next start.
	const outer = [...called.slice(0, -1), "cbnz x20, L.outer", "ret"];
	outer.splice(4, 0, "L.outer:");
	expect(before_loop(run(outer))).toEqual([]);
	const above = base.slice();
	above.splice(4, 0, "bl _f");
	expect(before_loop(run(above))).toEqual([]);
});

/** A loop over two arrays: x14 and x9 end up at their elements. */
const arrays = (body: string[], entry: string[] = []): string[] => [
	"step:",
	"// param_fields step x0 0",
	"// param_fields step x1 -8",
	"mov x9, x0",
	"mov x12, #0",
	"add x14, x9, #8",
	"mov x9, x1",
	"add x16, x9, x12, lsl #3",
	...entry,
	"L.top:",
	"ldr x2, [x14, #-8]",
	"cmp x12, x2",
	"b.ge L.end",
	"ldur x3, [x9, #-8]",
	"cmp x12, x3",
	"b.ge L.end",
	...body,
	"add x12, x12, #1",
	"b L.top",
	"L.end:",
	"ret",
];

test("field licm -- array lengths load once, whichever way they are addressed", () => {
	const moved = (body: string[], entry: string[] = []): boolean => {
		const out = run(arrays(body, entry));
		const loop_text = out.slice(out.indexOf("L.top:")).join("\n");
		return !loop_text.includes("#-8]");
	};
	expect(moved(["str d0, [x14, x12, lsl #3]"])).toBe(true);
	// A pointer walking over the elements, and one that isn't known to.
	expect(moved(["str d0, [x16], #8"])).toBe(true);
	expect(moved(["str d0, [x16], #8"], ["mov x16, x9"])).toBe(false);
	expect(moved(["str x12, [x5]"])).toBe(false);
	// Written after the entry, once: a copy, and the parameter's own register.
	expect(run(arrays(["add x14, x14, #8"])).join("\n")).toContain("ldr x2, [x14, #-8]");
	const late = ["step:", "// param_fields step x1 16", "mov x12, #0", "cbz x12, L.in", "L.in:"];
	const body = ["mov x1, x3", "L.top:", "ldr x2, [x1, #16]", "add x12, x12, #1"];
	const lines = [...late, ...body, "cmp x12, x2", "b.lt L.top", "ret"];
	expect(run(lines)).toEqual(lines);
	expect(run(lines.filter((l) => l !== "mov x1, x3"))).not.toContain("ldr x2, [x1, #16]");
});

test("field licm -- a loop entered from outside stays as it is", () => {
	const lines = loop("L.mid:");
	lines.splice(4, 0, "cbz x1, L.mid");
	expect(before_loop(run(lines))).toEqual([]);
});

test("field licm -- a float literal loads once, read where it was used", () => {
	const out = run(
		loop("adr x4, _float_op_1", "ldr d1, [x4]", "fmul d1, d0, d1", "str d1, [x3, x12, lsl #3]"),
	);
	const top = out.indexOf("L.top:");
	expect(out.slice(0, top)).toContain("ldr d31, [x14]");
	expect(out.slice(top)).toContain("fmul d1, d0, d31");
	expect(out.slice(top).join("\n")).not.toContain("_float_op_1");
});

describe("field licm output", () => {
	const batch = output_batch("asm_field_licm");

	// Every store in these loops could be mistaken for one that leaves the
	// list headers alone, or the other way round.
	batch.test(
		"loops that change the fields they read",
		`
mv struct Pair {
	mv a = List<int>()
	mv b = List<int>()
	var int limit = 0
}
func shrink = (ref Pair p, out int) {
	var i = 0
	var n = 0
	while i < p.limit && i < p.a.length {
		p.a.set(i, p.a.at(i) + 1)
		if p.a.at(i) > 3 {
			p.limit = p.limit - 1
		}
		n += 1
		i += 1
	}
	return n
}
func grow = (ref Pair p, int most, out int) {
	var i = 0
	while i < p.b.length && p.b.length < most {
		p.b.push(p.b.at(i) * 2)
		i += 1
	}
	return p.b.length
}
func bump = (ref List<int> row, ref List<int> totals, int by) {
	for j of 0..row.length {
		row.set(j, row.at(j) + by)
		if j < totals.length {
			totals.set(j, totals.at(j) + row.at(j))
		}
	}
}
func fill = (ref List<int> to, List<int> from, out int) {
	var n = 0
	for i of 0..to.length {
		if i < from.length {
			to.set(i, from.at(i))
			n += to.at(i)
		}
	}
	return n
}
var p = Pair()
for i of 0..6 {
	p.a.push(i)
}
p.limit = 6
Console.write_line("\\{shrink(ref p)} \\{p.limit} \\{p.a.at_or(3, -1)}")
p.b.push(1)
p.b.push(3)
Console.write_line("\\{grow(ref p, 9)} \\{p.b.at_or(8, -1)}")
var totals = List<int>()
totals.push(0)
totals.push(0)
for i of 0..3 {
	bump(ref p.b, ref totals, i)
}
Console.write_line("\\{totals.at_or(0, -1)} \\{totals.at_or(1, -1)} \\{p.b.at_or(2, -1)}")
Console.write_line("\\{fill(ref p.a, p.b)} \\{p.a.at_or(5, -1)}")
`,
		"field_licm_changes",
		"5 4 4\n9 16\n7 13 5\n46 15\n",
	);

	batch.test(
		"float lists with literals in the loop",
		`
mv struct Wave {
	mv y = List<float>()
	mv v = List<float>()
}
func step = (ref Wave w, float dt) {
	var i = 0
	while i < w.y.length && i < w.v.length {
		w.v.set(i, w.v.at(i) * 0.75 - w.y.at(i) * 1.3)
		w.y.set(i, w.y.at(i) + w.v.at(i) * dt)
		if w.y.at(i) < -0.2 {
			w.y.set(i, 0.1)
		}
		i += 1
	}
}
var w = Wave()
for i of 0..5 {
	w.y.push((i as float) * 0.3)
	w.v.push(0.7)
}
for _ of 0..40 {
	step(ref w, 0.25)
}
var sum = 0.0
for i of 0..w.y.length {
	if i >= w.v.length {
		break
	}
	sum += w.y.at(i) * 100.0 + w.v.at(i)
}
Console.write_line("\\{(sum * 1000.0) as int}")
`,
		"field_licm_floats",
		"-512\n",
	);
});
