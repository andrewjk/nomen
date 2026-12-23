import { describe, expect, test } from "vite-plus/test";

import { eliminate_dead_fp_values_lines } from "../src/build_aarch64/asm_fp_dce";
import {
	set_shared_constants_enabled,
	shared_constants_lines,
} from "../src/build_aarch64/asm_shared_constants";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { flat_lines } from "../src/build_common/asm_lines";
import { interpret } from "./asm_interpreter";

// Copies of one float constant share a register.

const POOL = [
	".data",
	"_float_op_1: .double 0.01",
	"_float_op_2: .double 0.01",
	"_float_op_3: .double 0.02",
	"_float_op_4: .double 0.0",
	"_float_op_5: .double -0.0",
	"setting: .double 0.01",
];

function program(body: string[]): string[] {
	return [
		"f:",
		".globl _f",
		"_f = f",
		"// no_return_value f",
		"stp x29, x30, [sp, #-16]!",
		"str d8, [sp, #-16]!",
		"sub sp, sp, #64",
		"mov x29, sp",
		"mov x9, #0",
		...body,
		"add sp, sp, #64",
		"ldr d8, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
		...POOL,
	];
}

const near = (d: number, k: number): string[] => [`adr x16, _float_op_${k}`, `ldr d${d}, [x16]`];
const far = (d: number, k: number): string[] => [
	`adrp x16, _float_op_${k}@PAGE`,
	`add x16, x16, _float_op_${k}@PAGEOFF`,
	`ldr d${d}, [x16]`,
];

const sweep = (lines: string[]): string[] => flat_lines(eliminate_dead_fp_values_lines(lines));

/** The body after the pass, checked to do what it did before. */
function run(body: string[]): string[] {
	const input = program(body);
	const output = shared_constants_lines(input);
	expect(validate_asm(output.join("\n"))).toEqual([]);
	expect(interpret(output), input.join("\n")).toEqual(interpret(input));
	return output.slice(9, 9 + body.length);
}
/** The body's last line, after the pass. */
const last = (body: string[]): string => run(body).at(-1)!;

describe("asm_shared_constants", () => {
	test("an unrolled loop's copies become one register", () => {
		const input = program([
			"fmov d18, #0.5",
			"fmov d19, #0.5",
			...near(20, 1),
			...far(21, 2),
			"L:",
			"fadd d1, d1, d18",
			"fadd d2, d2, d19",
			"fmul d1, d1, d20",
			"fmul d2, d2, d21",
			"add x9, x9, #1",
			"cmp x9, #3",
			"b.lt L",
			"str d1, [x1]",
			"str d2, [x1, #8]",
		]);
		const output = sweep(shared_constants_lines(input));
		expect(interpret(output)).toEqual(interpret(input));
		const text = output.join("\n");
		expect(text).toContain("fadd d2, d2, d18");
		expect(text).toContain("fmul d2, d2, d20");
		expect(text).not.toMatch(/\bd(?:19|21)\b/);
	});

	test("the register written least is the one kept", () => {
		const body = ["fmov d0, #0.5", "fmov d18, #0.5", "fadd d0, d1, d0", "str d0, [x1]"];
		expect(run(body)).toContain("fadd d0, d1, d18");
	});

	test("different constants stay apart", () => {
		expect(last([...near(18, 1), ...near(19, 3), "str d19, [x1]"])).toBe("str d19, [x1]");
		// Equal as numbers, but not the same bits.
		expect(last([...near(18, 4), ...near(19, 5), "str d19, [x1]"])).toBe("str d19, [x1]");
		expect(last(["fmov d18, xzr", ...near(19, 4), "str d19, [x1]"])).toBe("str d18, [x1]");
	});

	test("a variable's memory isn't a constant", () => {
		const load = (d: number): string[] => ["adr x16, setting", `ldr d${d}, [x16]`];
		expect(last([...load(18), ...load(19), "str d19, [x1]"])).toBe("str d19, [x1]");
		// Nor is a pool address that something moved.
		const moved = [...near(18, 1), "adr x16, _float_op_1", "add x16, x16, #16", "ldr d19, [x16]"];
		expect(last([...moved, "str d19, [x1]"])).toBe("str d19, [x1]");
	});

	test("the address has to be the one that was formed", () => {
		const other = [...near(18, 1), "adrp x17, _float_op_2@PAGE", ...far(19, 2).slice(1)];
		other[other.length - 1] = "ldr d19, [x17]";
		const input = program([...other, "str d19, [x1]"]);
		expect(shared_constants_lines(input)).toBe(input);
	});

	test("a product by two is a sum", () => {
		const two = ["fmov d18, #2.0"];
		expect(run([...two, "fmul d1, d18, d3", "str d1, [x1]"])).toContain("fadd d1, d3, d3");
		expect(run([...two, "fmul d1, d3, d18", "str d1, [x1]"])).toContain("fadd d1, d3, d3");
		const lanes = run([...two, "fmul v1.2d, v3.2d, v18.d[0]", "str d1, [x1]"]);
		expect(lanes).toContain("fadd v1.2d, v3.2d, v3.2d");
		for (const other of [
			["fmov d18, #-2.0", "fmul d1, d3, d18"],
			["fmov d18, #2.0", "fdiv d1, d3, d18"],
			["fmov d18, #2.0", "fadd d18, d18, d3", "fmul d1, d3, d18"],
			["fmov d18, #2.0", "fmul v1.2d, v3.2d, v18.2d"],
		]) {
			expect(run([...other, "str d1, [x1]"]).at(-2)).toBe(other.at(-1));
		}
	});

	test("a register overwritten or spoiled by a call isn't used", () => {
		const copies = ["fmov d18, #0.5", "fmov d8, #0.5"];
		for (const between of [
			"bl g",
			"fadd d18, d1, d1",
			"ldr d18, [x1]",
			"fadd v18.2d, v1.2d, v1.2d",
		])
			expect(last([...copies, between, "str d8, [x1]"])).toBe("str d8, [x1]");
		expect(last([...copies, "str d8, [x1]"])).toBe("str d18, [x1]");
	});

	test("every path has to agree", () => {
		const either = (other: string): string[] => [
			"fmov d19, #0.5",
			"fmov d18, #0.5",
			"cbz x9, M",
			other,
			"M:",
			"str d18, [x1]",
		];
		expect(last(either("fmov d19, #0.25"))).toBe("str d18, [x1]");
		expect(last(either("fmov d20, #0.25"))).toBe("str d19, [x1]");
		// Changed at the bottom of a loop, it is wrong at the top.
		const loop = ["fmov d19, #0.5", "fmov d18, #0.5", "L:", "str d18, [x1]", "fmov d19, #0.25"];
		expect(run([...loop, "add x9, x9, #1", "cmp x9, #3", "b.lt L"])[3]).toBe("str d18, [x1]");
	});

	test("a lane read is shared, a whole vector isn't", () => {
		const copies = ["fmov d18, #0.5", "fmov d19, #0.5"];
		const by_lane = [...copies, "fmul v1.2d, v2.2d, v19.d[0]", "str d1, [x1]"];
		expect(run(by_lane)).toContain("fmul v1.2d, v2.2d, v18.d[0]");
		const whole = [...copies, "fmul v1.2d, v2.2d, v19.2d", "str d1, [x1]"];
		expect(run(whole)).toEqual(whole);
	});

	test("code jumped into from past a return is left alone", () => {
		const body = ["fmov d18, #0.5", "fmov d19, #0.5", "cbz x3, M", "M:", "str d19, [x1]"];
		const input = program(body);
		expect(shared_constants_lines(input)).not.toBe(input);
		const second = ["N:", "fmov d18, #0.25", "fmov d19, #0.5", "b M", "ret"];
		input.splice(input.indexOf("ret") + 1, 0, ...second);
		expect(shared_constants_lines(input)).toBe(input);
	});

	test("the pool's values count, not its labels", () => {
		const input = program([...near(18, 1), ...near(19, 2), "str d19, [x1]"]);
		expect(shared_constants_lines(input)).toContain("str d18, [x1]");
		const other = input.map((l) =>
			l.replace("_float_op_2: .double 0.01", "_float_op_2: .double 3.0"),
		);
		expect(shared_constants_lines(other)).toBe(other);
	});

	test("the kill switch leaves the copies alone", () => {
		const input = program(["fmov d18, #0.5", "fmov d19, #0.5", "str d19, [x1]"]);
		set_shared_constants_enabled(false);
		try {
			expect(shared_constants_lines(input)).toBe(input);
		} finally {
			set_shared_constants_enabled(true);
		}
	});

	test("random programs leave the same registers and memory", () => {
		let seed = 12345;
		const pick = (n: number): number => {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			return (seed >>> 8) % n;
		};
		const ROUNDS = 3000;
		let changed = 0;
		let swept = 0;
		for (let round = 0; round < ROUNDS; round++) {
			const regs = [0, 1, 8, 9, 16, 17, 18, 19].slice(0, 3 + pick(6));
			const vectors = round % 2 === 0;
			const n = (): number => regs[pick(regs.length)];
			const d = (): string => `d${n()}`;
			const make: (() => string[])[] = [
				() => [`fmov ${d()}, #0.5`],
				() => [`fmov ${d()}, #0.5`],
				() => [`fmov ${d()}, #0.0`],
				() => [`fmov ${d()}, #2.0`],
				() => [`fmul ${d()}, ${d()}, ${d()}`],
				() => [`fmov ${d()}, xzr`],
				() => near(n(), 1 + pick(5)),
				() => far(n(), 1 + pick(5)),
				() => [`fmov ${d()}, ${d()}`],
				() => [`fadd ${d()}, ${d()}, ${d()}`],
				() => [`fdiv ${d()}, ${d()}, ${d()}`],
				() => (vectors ? [`fmul v${n()}.2d, v${n()}.2d, v${n()}.d[0]`] : []),
				() => (vectors ? [`fsub v${n()}.2d, v${n()}.2d, v${n()}.2d`] : []),
				() => (vectors ? [`mov ${d()}, v${n()}.d[1]`] : []),
				() => [`str ${d()}, [x1, #${8 * pick(8)}]`],
				() => [`str ${d()}, [x1, #${8 * pick(8)}]`],
				() => [`ldr ${d()}, [x1, #${8 * pick(8)}]`],
				() => (pick(3) === 0 ? ["bl g"] : []),
			];
			const block = (): string[] =>
				Array.from({ length: 1 + pick(7) }, () => make[pick(make.length)]()).flat();
			const body = [
				...block(),
				...(pick(2) ? ["cbz x9, A", ...block(), "b B", "A:", ...block(), "B:"] : []),
				"L:",
				...block(),
				...(pick(2) ? ["cbnz x9, C", ...block(), "C:", ...block()] : []),
				"add x9, x9, #1",
				"cmp x9, #3",
				"b.lt L",
				...block(),
				...regs.map((r, k) => `str d${r}, [x1, #${512 + 8 * k}]`),
			];
			const input = program(body);
			const output = shared_constants_lines(input);
			if (output !== input) changed++;
			expect(interpret(output), input.join("\n")).toEqual(interpret(input));
			// The sweep takes a scalar's upper half as never read.
			if (/\.2d|\.d\[1\]/.test(body.join())) continue;
			swept++;
			expect(interpret(sweep(output)), input.join("\n")).toEqual(interpret(input));
		}
		expect(changed).toBeGreaterThan(ROUNDS / 3);
		expect(swept).toBeGreaterThan(ROUNDS / 20);
	});
});
