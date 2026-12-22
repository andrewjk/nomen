import { describe, expect, test } from "vite-plus/test";

import { vector_slot_promote_lines } from "../src/build_aarch64/asm_vector_slot_promote";
import { output_batch } from "./output_batch";

/** A framed function whose loop reloads the q slot at x29+32 each time
 *  round and stores it back, with `after` past the loop. */
const fn = (body: string[], after: string[] = ["ldr q0, [x29, #32]"]): string[] => [
	".p2align 2",
	"f:",
	"stp x29, x30, [sp, #-16]!",
	"sub sp, sp, #64",
	"mov x29, sp",
	"mov x17, #0",
	"L.top:",
	"add x9, x29, #32",
	"ldr q1, [x9, #0]",
	"fadd v1.2d, v1.2d, v2.2d",
	...body,
	"str q1, [x9, #0]",
	"add x17, x17, #1",
	"cmp x17, #10",
	"b.lt L.top",
	...after,
	"add sp, sp, #64",
	"ldp x29, x30, [sp], #16",
	"ret",
];

describe("vector slot promotion", () => {
	test("the reload reads a carrier loaded before the loop", () => {
		const out = vector_slot_promote_lines(fn([]));
		const top = out.indexOf("L.top:");
		expect(out[top - 1]).toBe("ldur q16, [x29, #32]");
		expect(out).toContain("mov v1.16b, v16.16b");
		expect(out).not.toContain("ldr q1, [x9, #0]");
		// The store stays, and the carrier follows it.
		const st = out.indexOf("str q1, [x9, #0]");
		expect(out[st + 1]).toBe("mov v16.16b, v1.16b");
	});

	test("a loop it can't see through keeps its loads", () => {
		const same = (body: string[], after?: string[]): void => {
			const lines = fn(body, after);
			expect(vector_slot_promote_lines(lines)).toEqual(lines);
		};
		// A call clobbers the vector registers.
		same(["bl _g"]);
		// A store through an unknown pointer may hit the slot.
		same(["str q1, [x3, #0]"]);
		// A narrower store to the slot.
		same(["str d1, [x9, #8]"]);
		// Every carrier is in use in the function, and read after the loop.
		same(
			Array.from({ length: 24 }, (_, k) => `fmov d${8 + k}, d2`),
			Array.from({ length: 24 }, (_, k) => `fadd v0.2d, v${8 + k}.2d, v0.2d`),
		);
	});

	test("a register the loop uses only between the slot's load and store carries it", () => {
		const busy = Array.from({ length: 24 }, (_, k) => `fmov d${8 + k}, d2`);
		const out = vector_slot_promote_lines(fn(busy));
		expect(out[out.indexOf("L.top:") - 1]).toBe("ldur q16, [x29, #32]");
		expect(out).toContain("mov v1.16b, v16.16b");
		const st = out.indexOf("str q1, [x9, #0]");
		expect(out[st + 1]).toBe("mov v16.16b, v1.16b");
		// Not when a branch between its use and the store can skip the store.
		const skip = fn([...busy, "cbz x17, L.top"]);
		expect(vector_slot_promote_lines(skip)).toEqual(skip);
	});

	test("a slot zeroed just before the loop starts its carrier at zero", () => {
		const zeroed = (between: string[]): string[] => {
			const lines = fn([]);
			lines.splice(lines.indexOf("mov x17, #0"), 0, "stp xzr, xzr, [x29, #32]", ...between);
			return lines;
		};
		const out = vector_slot_promote_lines(zeroed(["cmp x0, #0", "b.eq L.out"]));
		expect(out[out.indexOf("L.top:") - 1]).toBe("movi v16.2d, #0");
		// Not across a label (another way in), or a store over half of it.
		expect(vector_slot_promote_lines(zeroed(["L.in:"]))).toContain("ldur q16, [x29, #32]");
		expect(vector_slot_promote_lines(zeroed(["str x3, [x29, #40]"]))).toContain(
			"ldur q16, [x29, #32]",
		);
	});

	test("a loop-invariant broadcast is made once, before the loop", () => {
		const splat = ["fmov d18, d3", "dup v18.2d, v18.d[0]"];
		const body = [...splat, "fadd v1.2d, v1.2d, v18.2d", ...splat, "fmul v1.2d, v1.2d, v18.2d"];
		const out = vector_slot_promote_lines(fn(body));
		expect(out.filter((l) => l === "dup v18.2d, v18.d[0]")).toHaveLength(1);
		const top = out.indexOf("L.top:");
		expect(out.slice(top - 3, top)).toContain("dup v18.2d, v18.d[0]");
		// Not when the scalar changes in the loop.
		const moving = vector_slot_promote_lines(fn([...body, "fadd d3, d3, d2"]));
		expect(moving.filter((l) => l === "dup v18.2d, v18.d[0]")).toHaveLength(2);
	});

	test("a register read after the loop isn't a carrier", () => {
		const after = ["fadd v16.2d, v16.2d, v2.2d"];
		const out = vector_slot_promote_lines(fn([], after));
		expect(out).toContain("ldur q17, [x29, #32]");
		// One written first after the loop is.
		const free = vector_slot_promote_lines(fn([], ["ldr q16, [x29, #32]"]));
		expect(free).toContain("ldur q16, [x29, #32]");
	});
});

test("past v16–v31, a callee-saved register carries, saved by the function", () => {
	// Every v16–v31 is taken in the loop.
	const busy = Array.from({ length: 16 }, (_, k) => `fmov d${16 + k}, d2`);
	const out = vector_slot_promote_lines(fn(busy));
	expect(out).toContain("ldur q8, [x29, #32]");
	expect(out[out.indexOf("stp x29, x30, [sp, #-16]!") + 1]).toBe("str d8, [sp, #-16]!");
	expect(out[out.indexOf("ldp x29, x30, [sp], #16") - 1]).toBe("ldr d8, [sp], #16");
	// Not when something reads past the frame, where the push would land
	// (and v16–v31 are read after the loop, so none carries in a gap).
	const reads = Array.from({ length: 16 }, (_, k) => `fadd v0.2d, v${16 + k}.2d, v0.2d`);
	const lines = fn([...busy, "ldr x3, [x29, #64]"], reads);
	expect(vector_slot_promote_lines(lines)).toEqual(lines);
});

describe("vector slot promotion output", () => {
	const batch = output_batch("asm_vector_slot_promote");

	batch.test(
		"arrays carried round a block loop",
		`
func steps = (float[4] c, out int) {
	var float[4] z = [0.0, 0.0, 0.0, 0.0]
	var float[4] d = [0.0, 0.0, 0.0, 0.0]
	var block = 0
	while block < 6; block += 1 {
		var l = 0
		while l < 4; l += 1 {
			const z1 = d.at(l) + c.at(l)
			z.set(l, z1)
			d.set(l, z1 * z1 * 0.5)
		}
		if z.at(0) > 1000.0 {
			return block
		}
	}
	var n = 0
	var l = 0
	while l < 4; l += 1 {
		if z.at(l) < 2.0 {
			n += 1
		}
	}
	return n
}

var float[4] c = [0.25, 0.5, 1.5, 0.125]
Console.write_line("\\{steps(c)}")
var float[4] big = [9.0, 0.5, 1.5, 0.125]
Console.write_line("\\{steps(big)}")
`,
		"vector_slot_carry",
		"3\n2\n",
	);

	// mandelbrot's shape: twelve slots (more than the free carriers, so
	// some ride in registers the lane loop also uses), zeroed before the
	// loop, and a splatted \`ci\` in each unrolled step.
	batch.test(
		"a lane kernel with more slots than free registers",
		`
func kern = (float[8] cr, float ci, out int) {
	var float[8] zr = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] zi = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] d = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var block = 0
	while block < 6; block += 1 {
		var j = 0
		while j < 3; j += 1 {
			var l = 0
			while l < 8; l += 1 {
				const zi1 = (zr.at(l) + zr.at(l)) * zi.at(l) + ci
				const zr1 = d.at(l) + cr.at(l)
				zi.set(l, zi1)
				zr.set(l, zr1)
				d.set(l, zr1 * zr1 - zi1 * zi1)
			}
		}
		var min_s = 1000000.0
		var l = 0
		while l < 8; l += 1 {
			const s = zr.at(l) * zr.at(l) + zi.at(l) * zi.at(l)
			if s < min_s {
				min_s = s
			}
		}
		if min_s > 4.0 {
			return block + 100
		}
	}
	var accu = 0
	var l = 0
	while l < 8; l += 1 {
		if zr.at(l) * zr.at(l) + zi.at(l) * zi.at(l) <= 4.0 {
			accu = accu + (1 << l)
		}
	}
	return accu
}

var float[8] cr = [-1.5, -1.0, -0.5, 0.0, 0.25, 0.3, 0.5, -0.75]
Console.write_line("\\{kern(cr, 0.0)} \\{kern(cr, 0.5)} \\{kern(cr, -0.9)}")
var float[8] far = [3.0, 3.0, 3.0, 3.0, 3.0, 3.0, 3.0, 3.0]
Console.write_line("\\{kern(far, 2.0)}")
`,
		"vector_slot_kernel",
		"159 60 102\n100\n",
	);
});
