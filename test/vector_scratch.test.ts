import { expect, test } from "vite-plus/test";

import { is_directive } from "../src/build_aarch64/asm_classify";
import { propagate_vector_copies_lines } from "../src/build_aarch64/asm_vector_copies";
import { output_batch } from "./output_batch";

// A vector loop's scratch registers overlap the ones a function keeps its
// floats in (neon_emit.ts, claim_scratch), and the ones its caller does
// (build_function_node.ts, vector_saves).

const batch = output_batch("vector_scratch");

batch.test(
	"a caller's floats survive a call to a vectorized function",
	`
func kernel = (float[8] cr, float ci, out int) {
	var float[8] zr = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] zi = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] tr = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var float[8] ti = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var block = 0
	while block < 10; block += 1 {
		var j = 0
		while j < 5; j += 1 {
			var l = 0
			while l < 8; l += 1 {
				const zi1 = (zr.at(l) + zr.at(l)) * zi.at(l) + ci
				const zr1 = tr.at(l) - ti.at(l) + cr.at(l)
				zi.set(l, zi1)
				zr.set(l, zr1)
				tr.set(l, zr1 * zr1)
				ti.set(l, zi1 * zi1)
			}
		}
	}
	var n = 0
	var l = 0
	while l < 8; l += 1 {
		if tr.at(l) + ti.at(l) <= 4.0 {
			n += 1
		}
	}
	return n
}

func run = (float a, float b, int times, out float) {
	var float[8] cr = [0.1, 0.2, 0.3, -0.1, -0.2, -0.3, 0.0, 0.05]
	var first = 1.0
	var second = 2.0
	var third = 3.0
	for i of 0..times {
		first = first + second * a
		second = second + third * b
		third = third + first
		const n = kernel(cr, 0.1)
		if n > 100 {
			first = 0.0
		}
		first = first + third
		second = second + first
	}
	return first + second * 2.0 + third * 4.0
}

Console.write_line("\\{run(3.0, 7.0, 3)}")
`,
	"vector_scratch_caller",
	"18535.0\n",
);

batch.test(
	"a function's floats survive its own vector loops",
	`
func fill = (ref Array<float> out_values, Array<float> xs, float k, int times, out float) {
	var first = 1.0
	var second = 2.0
	var third = 3.0
	for i of 0..times {
		first = first + second * k
		second = second + third * k
		third = third + first
		for j of 0..xs.length {
			if j < out_values.length {
				out_values.set(j, (xs.at(j) + k) * (xs.at(j) - k) * k + xs.at(j))
			}
		}
		first = first + third
		second = second + first
	}
	return first + second * 2.0 + third * 4.0
}

func fixed = (float[8] cr, float k, int times, out float) {
	var float[8] zr = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
	var first = 1.0
	var second = 2.0
	var third = 3.0
	for i of 0..times {
		first = first + second * k
		second = second + third * k
		third = third + first
		var l = 0
		while l < 8; l += 1 {
			zr.set(l, (zr.at(l) + cr.at(l)) * k + (zr.at(l) - k) * 0.5)
		}
		first = first + third
		second = second + first
	}
	return first + second * 2.0 + third * 4.0 + zr.at(0) + zr.at(7)
}

const k = float.parse("1.5")
var xs = Array<float>.with(1.25, 37)
var ys = Array<float>.with(0.0, 37)
Console.write_line("\\{fill(ref ys, xs, k, 4)} \\{ys.at(0)} \\{ys.at(36)}")
var float[8] cr = [0.1, 0.2, 0.3, -0.1, -0.2, -0.3, 0.0, 0.05]
Console.write_line("\\{fixed(cr, k, 4)}")
`,
	"vector_scratch_own",
	"20355.125 0.21875 0.21875\n20336.0\n",
);

test("a loop label is not a directive", () => {
	expect(is_directive(".p2align 2")).toBe(true);
	expect(is_directive(".for_2_rot:")).toBe(false);
	expect(is_directive("Lloop:")).toBe(false);
});

test("a vector copy isn't merged across a loop label", () => {
	// v13 is the loop's temporary as well as the copy's target: writing v21's
	// first value straight into it would lose v21's later ones.
	const lines = [
		"f:",
		"movi v21.2d, #0",
		".for_2:",
		"mov v13.16b, v21.16b",
		"fadd v15.2d, v13.2d, v12.2d",
		"fadd v21.2d, v15.2d, v12.2d",
		"mov v13.16b, v17.16b",
		"fadd v17.2d, v13.2d, v15.2d",
		"b.lt .for_2",
		"ret",
	];
	const out = propagate_vector_copies_lines(lines);
	expect(out.slice(0, 3)).toEqual(lines.slice(0, 3));
	expect(out[3]).toBe("fadd v15.2d, v21.2d, v12.2d");
});
