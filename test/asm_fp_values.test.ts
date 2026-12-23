import { describe, expect, test } from "vite-plus/test";

import { eliminate_dead_fp_values_lines } from "../src/build_aarch64/asm_fp_dce";
import { fp_values_lines, set_fp_values_enabled } from "../src/build_aarch64/asm_fp_values";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { fp_results } from "../src/build_aarch64/param_fields";

// Floats in a loop body stay in registers instead of going through frame
// slots, general registers and copies.

const EXIT = ["add x9, x9, #1", "cmp x9, #3", "b.lt L"];

/** A void function whose one loop holds `body`. */
function program(body: string[], after: string[] = [], fact = "// no_return_value f"): string[] {
	return [
		"f:",
		".globl _f",
		"_f = f",
		fact,
		"stp x29, x30, [sp, #-16]!",
		"str d8, [sp, #-16]!",
		"sub sp, sp, #64",
		"mov x29, sp",
		"mov x9, #0",
		"L:",
		...body,
		...EXIT,
		...after,
		"add sp, sp, #64",
		"ldr d8, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
}

function run(body: string[], after?: string[], fact?: string): string[] {
	const out = fp_values_lines(program(body, after, fact));
	expect(validate_asm(out.join("\n"))).toEqual([]);
	return out.slice(out.indexOf("L:") + 1, out.indexOf(EXIT[0]));
}

const SUM = ["fmov d1, d8", "fadd d0, d1, d0", "fmov d8, d0"];

describe("asm_fp_values", () => {
	test("a running total stays in its register", () => {
		expect(run(["ldr d0, [x1, x9, lsl #3]", ...SUM], ["str d8, [x1]"])).toEqual([
			"ldr d0, [x1, x9, lsl #3]",
			"fadd d8, d8, d0",
		]);
	});

	test("a reload of a frame word uses the stored value", () => {
		const out = run(
			[
				"ldr d1, [x29, #16]",
				"fadd d0, d1, d2",
				"str d0, [x29, #16]",
				"fmov d0, #1.0",
				"ldr d1, [x29, #16]",
				"fadd d0, d1, d0",
				"str d0, [x29, #16]",
			],
			["ldr d0, [x29, #16]", "str d0, [x1]"],
		);
		expect(out.filter((l) => l.startsWith("ldr"))).toEqual([]);
		expect(out.filter((l) => l.startsWith("str"))).toHaveLength(1);
	});

	test("a store through a pointer forgets the frame", () => {
		const body = [
			"str d0, [x29, #16]",
			"str d3, [x2]",
			"ldr d1, [x29, #16]",
			"fmov d4, d1",
			"str d4, [x1]",
		];
		expect(run(body)).toContain("ldr d1, [x29, #16]");
	});

	test("a load through a pointer keeps the store before it", () => {
		const out = run(["str d0, [x29, #16]", "ldr d3, [x2]", "fmov d1, d3", "str d1, [x29, #16]"]);
		expect(out.filter((l) => l.startsWith("str"))).toHaveLength(2);
	});

	test("a call or a vector operand ends the region", () => {
		for (const stop of ["bl g", "fadd v0.2d, v0.2d, v1.2d"]) {
			const out = run(["str d0, [x29, #16]", stop, "ldr d1, [x29, #16]", "str d1, [x1]"]);
			expect(out).toContain("ldr d1, [x29, #16]");
		}
	});

	// One element read, updated and stored in every iteration.
	const UPDATE = ["ldr d1, [x29, #16]", "fadd d0, d1, d2", "str d0, [x29, #16]", "fmov d3, d0"];
	const READ_AFTER = ["ldr d0, [x29, #16]", "str d0, [x1]", "str d3, [x1, #8]"];
	const loads = (lines: string[]): string[] => lines.filter((l) => /^ldr d\d+, \[x29/.test(l));

	test("an element stays in its register for the next iteration", () => {
		const out = fp_values_lines(program(UPDATE, READ_AFTER));
		const head = out.indexOf("L:");
		const body = out.slice(head + 1, out.indexOf(EXIT[0]));
		expect(loads(body)).toEqual([]);
		// Its memory stays right, and the first iteration loads it.
		expect(body.filter((l) => l.startsWith("str"))).toHaveLength(1);
		expect(out[head - 1]).toMatch(/^ldr d\d+, \[x29, #16\]$/);
	});

	test("an unused label before the counter doesn't end the loop's body", () => {
		const out = fp_values_lines(program([...UPDATE, ".while_update_1:"], READ_AFTER));
		expect(loads(out.slice(out.indexOf("L:"), out.indexOf(EXIT[0])))).toEqual([]);
	});

	test("an element is loaded each time when the loop can change it elsewhere", () => {
		const through_pointer = [...UPDATE, "str d3, [x2]"];
		const second_entry = ["cbz x1, L", ...UPDATE];
		const inner_branch = [...UPDATE, "cbz x1, M", "str xzr, [x29, #16]", "M:"];
		for (const body of [through_pointer, second_entry, inner_branch]) {
			const out = fp_values_lines(program(body, READ_AFTER));
			expect(loads(out.slice(out.indexOf("L:"), out.indexOf(EXIT[0])))).toHaveLength(1);
		}
	});

	test("a carried element stays out of a register the loop's exit reads", () => {
		// d16 leaves the loop holding d5, by a move after the last store.
		const body = [
			"ldr d14, [x29, #8]",
			"fadd d0, d27, d14",
			"ldr d27, [x29, #24]",
			"fsub d14, d19, d17",
			"str d5, [x29, #40]",
			"str d27, [x29, #8]",
			"fmul d27, d30, d23",
			"ldr d16, [x29, #40]",
			"fmov d6, d3",
		];
		const input = program(body, ["str d0, [x1]", "str d16, [x1, #8]"]);
		expect(interpret(fp_values_lines(input))).toEqual(interpret(input));
	});

	test("straight-line code outside a loop is left alone", () => {
		const lines = program([], ["fmov d1, d2", "fadd d1, d1, d1", "str d1, [x1]"]);
		expect(fp_values_lines(lines)).toBe(lines);
	});

	test("the kill switch leaves the loop alone", () => {
		const lines = program(["ldr d0, [x1]", ...SUM]);
		set_fp_values_enabled(false);
		try {
			expect(fp_values_lines(lines)).toBe(lines);
		} finally {
			set_fp_values_enabled(true);
		}
	});

	test("random loops leave the same registers and memory", () => {
		let seed = 12345;
		const pick = (n: number): number => {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			return (seed >>> 8) % n;
		};
		let rewritten = 0;
		let carried = 0;
		for (let round = 0; round < 1500; round++) {
			// Few registers make many copies; many make the pass run out.
			const wide = round % 3 === 0;
			const d = (): string => `d${wide ? pick(32) : pick(5) + (pick(6) === 0 ? 6 : 0)}`;
			const x = (): string => `x${3 + pick(3)}`;
			const slot = (): string => `[x29, #${8 * pick(wide ? 8 : 4)}]`;
			const make: (() => string)[] = [
				() => `fmov ${d()}, ${d()}`,
				() => `fmov ${x()}, ${d()}`,
				() => `fmov ${d()}, ${x()}`,
				() => `fadd ${d()}, ${d()}, ${d()}`,
				() => `fmul ${d()}, ${d()}, ${d()}`,
				() => `fsub ${d()}, ${d()}, ${d()}`,
				() => `ldr ${d()}, ${slot()}`,
				() => `ldr ${d()}, ${slot()}`,
				() => `str ${d()}, ${slot()}`,
				() => `str ${d()}, ${slot()}`,
				() => `ldr ${x()}, ${slot()}`,
				() => `str ${x()}, ${slot()}`,
				() => `ldr ${d()}, [x2, #${8 * pick(4)}]`,
				() => `str ${d()}, [x2, #${8 * pick(4)}]`,
				() => `str ${d()}, [sp, #-16]!`,
				() => `add ${x()}, ${x()}, #1`,
			];
			// A store through x2 may hit the frame, so nothing is carried past one.
			if (round % 4 < 2) make.splice(13, 1);
			const body: string[] = [];
			let pushed = 0;
			for (let k = 0, n = wide ? 90 : 5 + pick(25); k < n; k++) {
				const line = make[pick(make.length)]();
				if (line.includes("[sp")) pushed++;
				body.push(line);
			}
			// Elements read and written back in every iteration.
			for (let k = round % 4 < 2 ? 1 + pick(6) : 0; k > 0; k--) {
				const [r, word] = [d(), slot()];
				const at = pick(body.length + 1);
				body.splice(at, 0, `ldr ${r}, ${word}`, `fadd ${r}, ${r}, ${d()}`, `str ${r}, ${word}`);
			}
			while (pushed-- > 0) body.push(`ldr ${d()}, [sp], #16`);
			// Every word and most registers are read after the loop.
			const after = [0, 1, 2, 3, 8, 16].map((r, i) => `str d${r}, [x1, #${8 * i}]`);
			after.push("str x3, [x1, #64]", "str x4, [x1, #72]", "str x5, [x1, #80]");
			for (let k = 0; k < 8; k++)
				after.push(`ldr d1, [x29, #${8 * k}]`, `str d1, [x1, #${96 + 8 * k}]`);
			// In half of them x2 points into the frame.
			if (round % 2 === 0) body.unshift("add x2, x29, #8");
			const input = program(body, after);
			const output = fp_values_lines(input);
			if (output !== input) rewritten++;
			if (output[output.indexOf("L:") - 1].startsWith("ldr")) carried++;
			expect(interpret(output), input.join("\n")).toEqual(interpret(input));
		}
		expect(rewritten).toBeGreaterThan(1000);
		expect(carried).toBeGreaterThan(200);
	});
});

describe("results a function doesn't return", () => {
	test("the facts say how many FP results a caller reads", () => {
		const head = (fact: string): string[] => ["f:", fact, "ret"];
		expect(fp_results(head("// no_return_value f"))).toBe(0);
		expect(fp_results(head("// result_in_memory f"))).toBe(0);
		expect(fp_results(head("// one_word_return f"))).toBe(1);
		expect(fp_results(head(""))).toBe(null);
		expect(fp_results(head("// no_return_value g"))).toBe(null);
	});

	test("a float left in d0 is dead only when nothing is returned", () => {
		const f = (fact: string): string => {
			const lines = ["f:", fact, "fadd d0, d1, d2", "ret"];
			return eliminate_dead_fp_values_lines(lines).join("\n");
		};
		expect(f("// no_return_value f")).not.toContain("fadd");
		expect(f("// one_word_return f")).toContain("fadd");
	});
});

/** Runs the program over 64-bit words; memory it leaves outside its own
 *  frame is the result. */
function interpret(lines: string[]): [number, string][] {
	const bits = new BigUint64Array(1);
	const float = new Float64Array(bits.buffer);
	const to_float = (b: bigint): number => ((bits[0] = b), float[0]);
	const to_bits = (f: number): bigint => (
		(float[0] = f),
		Number.isNaN(f) ? 0x7ff8n << 48n : bits[0]
	);
	const TOP = 4096;
	const d = Array.from({ length: 32 }, (_, i) => to_bits(1 + i / 7));
	const x = Array.from({ length: 32 }, (_, i) => BigInt(1000 + i));
	const memory = new Map<number, bigint>();
	const read = (a: number): bigint => memory.get(a) ?? to_bits(1 + a / 1024);
	x[31] = BigInt(TOP);
	x[1] = 8192n;
	x[2] = 16384n;
	const reg = (r: string): bigint =>
		r[0] === "d" ? d[+r.slice(1)] : x[r === "sp" ? 31 : +r.slice(1)];
	const set = (r: string, v: bigint): void => {
		if (r[0] === "d") d[+r.slice(1)] = v;
		else x[r === "sp" ? 31 : +r.slice(1)] = BigInt.asUintN(64, v);
	};
	let less = false;
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "ret") break;
		if (t === "" || t.startsWith("//") || t.startsWith(".") || t.endsWith(":") || t.includes(" = "))
			continue;
		if (t === "b.lt L") {
			if (less) i = lines.indexOf("L:");
			continue;
		}
		const op = t.slice(0, t.indexOf(" "));
		const args = t.slice(op.length + 1).split(/,\s*(?![^[]*\])/);
		const value = (a: string): bigint => (a[0] === "#" ? BigInt(a.slice(1)) : reg(a));
		if (/^(?:ldr|str|ldp|stp)$/.test(op)) {
			const at = args.findIndex((a) => a[0] === "[");
			const [base, offset] = args[at].replace(/[[\]!]/g, "").split(/,\s*/);
			const k = offset ? Number(offset.slice(1)) : 0;
			let address = Number(reg(base)) + k;
			if (args[at].endsWith("!")) set(base, BigInt(address));
			if (args[at + 1]) {
				address = Number(reg(base));
				set(base, BigInt(address + Number(args[at + 1].slice(1))));
			}
			args.slice(0, at).forEach((r, n) => {
				if (op[0] === "l") set(r, read(address + 8 * n));
				else memory.set(address + 8 * n, reg(r));
			});
		} else if (op === "cmp") less = value(args[0]) < value(args[1]);
		else if (op === "mov") set(args[0], value(args[1]));
		else if (op === "fmov") {
			set(args[0], args[1][0] === "#" ? to_bits(Number(args[1].slice(1))) : reg(args[1]));
		} else if (op === "add") set(args[0], value(args[1]) + value(args[2]));
		else if (op === "sub") set(args[0], value(args[1]) - value(args[2]));
		else {
			const [a, b] = [to_float(reg(args[1])), to_float(reg(args[2]))];
			if (!/^f(?:add|sub|mul)$/.test(op)) throw new Error(`interpret: ${t}`);
			set(args[0], to_bits(op === "fadd" ? a + b : op === "fsub" ? a - b : a * b));
		}
	}
	return [...memory]
		.filter(([a]) => a >= TOP)
		.sort((p, q) => p[0] - q[0])
		.map(([a, v]): [number, string] => [a, v.toString(16)]);
}
