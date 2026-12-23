import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { fp_pairs_lines, set_fp_pairs_enabled } from "../src/build_aarch64/asm_fp_pairs";
import { set_shared_constants_enabled } from "../src/build_aarch64/asm_shared_constants";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import { interpret } from "./asm_interpreter";
import { output_batch } from "./output_batch";

const batch = output_batch("asm_fp_pairs");

// Matching scalar float work in a loop goes two lanes at a time.

const FRAME = 512;
const EXIT = ["add x9, x9, #1", "cmp x9, #3", "b.lt L"];

/** A void function whose one loop holds `body`. */
function program(body: string[], after: string[] = []): string[] {
	return [
		"f:",
		".globl _f",
		"_f = f",
		"// no_return_value f",
		"stp x29, x30, [sp, #-16]!",
		"str d8, [sp, #-16]!",
		`sub sp, sp, #${FRAME}`,
		"mov x29, sp",
		"mov x9, #0",
		"L:",
		...body,
		...EXIT,
		...after,
		`add sp, sp, #${FRAME}`,
		"ldr d8, [sp], #16",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
}

const word = (k: number): string => `[x29, #${8 * k}]`;
/** Copies the frame's first words, and the registers, where they are seen. */
function read_all(words: number, regs: number[] = []): string[] {
	const out = regs.map((r, k) => `str d${r}, [x1, #${1024 + 8 * k}]`);
	for (let k = 0; k < words; k++) out.push(`ldr d1, ${word(k)}`, `str d1, [x1, #${8 * k}]`);
	return out;
}

/** The pass's output, checked to do what the input does. */
function run(input: string[]): string[] {
	const output = fp_pairs_lines(input);
	expect(validate_asm(output.join("\n"))).toEqual([]);
	expect(interpret(output), input.join("\n")).toEqual(interpret(input));
	return output;
}
const loop_of = (lines: string[]): string[] =>
	lines.slice(lines.indexOf("L:") + 1, lines.indexOf(EXIT[0]));

// Two points, in separate x and y arrays, pull on each other:
// words 0-1 x, 2-3 y, 4-5 vx, 6-7 vy.
const PULL = [
	`ldr d16, ${word(0)}`,
	`ldr d17, ${word(1)}`,
	"fsub d18, d16, d17",
	`ldr d16, ${word(2)}`,
	`ldr d17, ${word(3)}`,
	"fsub d19, d16, d17",
	"fmul d20, d18, d18",
	"fmul d21, d19, d19",
	"fadd d20, d20, d21",
	`ldr d22, ${word(4)}`,
	"fmul d23, d18, d20",
	"fsub d22, d22, d23",
	`str d22, ${word(4)}`,
	`ldr d22, ${word(6)}`,
	"fmul d23, d19, d20",
	"fsub d22, d22, d23",
	`str d22, ${word(6)}`,
];

describe("asm_fp_pairs", () => {
	test("x and y in separate arrays go together, and the frame stays out of the loop", () => {
		const body = loop_of(run(program(PULL, read_all(8))));
		expect(body.map((l) => l.split(" ")[0])).toEqual(["fsub", "fmul", "faddp", "fmul", "fsub"]);
		expect(body.filter((l) => l.includes(".2d"))).toHaveLength(5);
	});

	test("a store through a pointer, a call or a branch leaves the loop alone", () => {
		for (const extra of [
			["str d20, [x2]"],
			["ldr d24, [x2]"],
			["bl g"],
			["cbz x3, M", "add x3, x3, #1", "M:"],
			[`str x3, ${word(5)}`],
			["fcmp d20, d18"],
		]) {
			const input = program([...PULL.slice(0, 9), ...extra, ...PULL.slice(9)], read_all(8));
			expect(fp_pairs_lines(input)).toBe(input);
		}
	});

	test("a second way into the loop leaves it alone", () => {
		const input = program(PULL, read_all(8));
		input.splice(input.indexOf("L:"), 0, "cbz x3, L");
		expect(fp_pairs_lines(input)).toBe(input);
	});

	test("overlapping words leave the loop alone", () => {
		const input = program([...PULL, "ldr d24, [x29, #12]", "str d24, [x29, #64]"], read_all(9));
		expect(fp_pairs_lines(input)).toBe(input);
	});

	test("a register live past the loop keeps its value", () => {
		const input = program(PULL, read_all(8, [16, 17, 18, 19, 20, 21, 22, 23, 24, 25]));
		expect(fp_pairs_lines(input)).not.toBe(input);
		run(input);
	});

	test("a word that only passes a value along isn't stored", () => {
		const pass = [`str d20, ${word(10)}`, `ldr d20, ${word(10)}`];
		const body = [...PULL.slice(0, 9), ...pass, ...PULL.slice(9)];
		const stores = (after: string[]): number =>
			run(program(body, after)).filter((l) => l.endsWith(word(10))).length;
		expect(stores(read_all(8))).toBe(0);
		// Read after the loop, or reachable through its address, it is.
		expect(stores([...read_all(8), `ldr d1, ${word(10)}`, "str d1, [x1, #512]"])).toBe(2);
		expect(stores([...read_all(8), "add x4, x29, #80", "str x4, [x1, #512]"])).toBe(1);
	});

	test("values that need each other aren't paired", () => {
		// The second square is of the first one.
		const chain = ["fmul d20, d18, d18", "fmul d21, d20, d20", "fadd d20, d20, d21"];
		const input = program([...PULL.slice(0, 6), ...chain, ...PULL.slice(9)], read_all(8));
		run(input);
	});

	test("callee-saved registers the loop doesn't write stay untouched", () => {
		// Three pulls, with the other scratch registers in use past the loop:
		// all of them, then fewer and fewer.
		const shift = (l: string, by: number): string =>
			l.replace(/#(\d+)/, (_, k) => `#${Number(k) + 64 * by}`);
		const body = [0, 1, 2].flatMap((by) => PULL.map((l) => shift(l, by)));
		const used = [0, 2, 3, 4, 5, 6, 7, 24, 25, 26, 27, 28, 29, 30, 31];
		let changed = 0;
		for (let n = 0; n <= used.length; n++) {
			const input = program(body, read_all(24, used.slice(n)));
			const out = run(input);
			if (out !== input) changed++;
			expect(out.join("\n")).not.toMatch(/\b[dv](?:9|1[0-5])\b/);
		}
		expect(changed).toBeGreaterThan(0);
		expect(changed).toBeLessThan(used.length);
	});

	test("the kill switch leaves the loop alone", () => {
		const input = program(PULL, read_all(8));
		set_fp_pairs_enabled(false);
		try {
			expect(fp_pairs_lines(input)).toBe(input);
		} finally {
			set_fp_pairs_enabled(true);
		}
	});

	test("random loops over points leave the same registers and memory", () => {
		let seed = 12345;
		const pick = (n: number): number => {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			return (seed >>> 8) % n;
		};
		const WORDS = 24;
		let paired = 0;
		const shuffles = new Set<string>();
		const ROUNDS = 1500;
		for (let round = 0; round < ROUNDS; round++) {
			const body: string[] = [];
			// Values live in registers or words; names are chosen at random, so
			// points overlap, swap their halves and overwrite each other.
			const regs = 8 + pick(24);
			const d = (): string => `d${31 - pick(regs)}`;
			const words = 6 + pick(WORDS - 6);
			const slot = (): string => word(pick(words));
			const op = (): string => ["fadd", "fsub", "fmul"][pick(3)];
			const noise = (): string => {
				const make = [
					() => `${op()} ${d()}, ${d()}, ${d()}`,
					() => `fdiv ${d()}, ${d()}, ${d()}`,
					() => `fsqrt ${d()}, ${d()}`,
					() => `fneg ${d()}, ${d()}`,
					() => `fmov ${d()}, ${d()}`,
					() => `fmov ${d()}, #0.5`,
					() => `ldr ${d()}, ${slot()}`,
					() => `str ${d()}, ${slot()}`,
					() => "add x3, x3, #1",
				];
				return make[pick(make.length)]();
			};
			const points: [string, string][] = [];
			const point = (): [string, string] =>
				points.length > 0 && pick(3) > 0 ? points[pick(points.length)] : [d(), d()];
			for (let k = 2 + pick(12); k > 0; k--) {
				const [p, q, r] = [point(), point(), [d(), d()] as [string, string]];
				if (r[0] === r[1]) continue;
				const both = (f: (lane: number) => string[]): void => {
					// The two halves one after the other, or step by step.
					const [a, b] = [f(0), f(1)];
					if (pick(2) === 0) body.push(...a, ...b);
					else a.forEach((l, n) => body.push(l, b[n]));
				};
				const [o, s, w1, w2] = [op(), d(), slot(), slot()];
				const cross = pick(8) === 0 ? 1 : 0;
				switch (pick(6)) {
					case 0:
						both((l) => [`${o} ${r[l]}, ${p[l]}, ${q[l ^ cross]}`]);
						break;
					case 1:
						both((l) => [`fmul ${r[l]}, ${p[l]}, ${s}`]);
						break;
					case 2:
						both((l) => [`ldr ${r[l]}, ${l ? w1 : w2}`]);
						break;
					case 3:
						both((l) => [`str ${p[l]}, ${l ? w1 : w2}`]);
						continue;
					case 4:
						both((l) => [
							`ldr ${r[l]}, ${l ? w1 : w2}`,
							`${o} ${r[l]}, ${r[l]}, ${p[l]}`,
							`str ${r[l]}, ${l ? w1 : w2}`,
						]);
						break;
					default:
						both((l) => [`fmul ${r[l]}, ${p[l]}, ${p[l]}`]);
						body.push(`fadd ${d()}, ${r[0]}, ${r[1]}`);
				}
				points.push(r);
				if (pick(4) === 0) body.push(noise());
			}
			// In half of them, what is live past the loop leaves few registers.
			const seen = Array.from({ length: pick(round % 2 ? 8 : 80) }, () => 31 - pick(32));
			const input = program(body, [...read_all(words, seen), "str x3, [x1, #2048]"]);
			const output = run(input);
			if (output === input) continue;
			paired++;
			const text = output.join("\n");
			for (const m of text.matchAll(/\b(?:zip1|zip2|ext|dup|faddp|mov v|mov d)/g))
				shuffles.add(m[0]);
			// Only registers the prologue saves.
			const saved = (s: string): Set<string> =>
				new Set([...s.matchAll(/^(?!str)\w+ [dv](8|9|1[0-5])\b/gm)].map((m) => m[1]));
			const before = saved(input.join("\n"));
			for (const r of saved(text)) expect(before).toContain(r);
		}
		expect(paired).toBeGreaterThan(ROUNDS / 10);
		expect([...shuffles].sort()).toEqual(["dup", "ext", "faddp", "mov d", "mov v", "zip1", "zip2"]);
	});
});

// Bodies in separate arrays, summed inside another loop.
const BODIES = `
import System

pub func main = (Init init) {
	var float[3] x = [0.0, 1.5, -2.0]
	var float[3] y = [0.5, -1.0, 3.0]
	var float[3] vx = [0.0, 0.25, 0.0]
	var float[3] vy = [0.125, 0.0, -0.25]
	var float[3] mass = [4.0, 1.0, 2.0]
	var round = 0
	while round < 2; round += 1 {
		var last = 0.0
		var step = 0
		while step < 50; step += 1 {
			var i = 0
			while i < 3; i += 1 {
				var j = i + 1
				while j < 3; j += 1 {
					const dx = x.at(i) - x.at(j)
					const dy = y.at(i) - y.at(j)
					const dsq = dx * dx + dy * dy
					const mag = 0.01 / (dsq * Math.sqrt(dsq) + 0.5)
					vx.set(i, vx.at(i) - dx * mass.at(j) * mag)
					vy.set(i, vy.at(i) - dy * mass.at(j) * mag)
					vx.set(j, vx.at(j) + dx * mass.at(i) * mag)
					vy.set(j, vy.at(j) + dy * mass.at(i) * mag)
					last = dsq
				}
			}
			i = 0
			while i < 3; i += 1 {
				x.set(i, x.at(i) + 0.01 * vx.at(i))
				y.set(i, y.at(i) + 0.01 * vy.at(i))
			}
		}
		Console.write("\\{last:.12} \\{x.at(0):.12} \\{y.at(1):.12} \\{vx.at(2):.12} \\{vy.at(0):.12}\\n")
	}
}
`;

// One more body: the loop only fits when its constants share registers.
const FOUR_BODIES = BODIES.replaceAll("float[3]", "float[4]")
	.replaceAll("< 3;", "< 4;")
	.replaceAll(/= \[(.*)\]/g, "= [$1, 2.5]");

describe("separate arrays, end to end", () => {
	const compile = (source: string): string => {
		const parsed = parse(source, get_library(path.resolve("core")), undefined, {
			arch: "aarch64",
		});
		expect(parsed.errors).toEqual([]);
		const text = build(parsed.root, { arch: "aarch64", optimize: true }).code;
		return text.slice(text.indexOf("_main:"));
	};

	test("the loop is paired", () => {
		expect(compile(BODIES)).toMatch(/faddp d\d+, v\d+\.2d/);
		set_fp_pairs_enabled(false);
		try {
			expect(compile(BODIES)).not.toMatch(/faddp/);
		} finally {
			set_fp_pairs_enabled(true);
		}
	});

	test("a bigger loop is paired once its constants share registers", () => {
		expect(compile(FOUR_BODIES)).toMatch(/faddp d\d+, v\d+\.2d/);
		set_shared_constants_enabled(false);
		try {
			expect(compile(FOUR_BODIES)).not.toMatch(/faddp/);
		} finally {
			set_shared_constants_enabled(true);
		}
	});

	batch.test(
		"both backends give the same bodies",
		BODIES,
		"fp_pairs_bodies",
		"26.453993694499 0.002660893856 -0.919110039483 0.142072735259 0.130876582711\n" +
			"21.420728548462 0.007376622480 -0.677548491103 0.318051584187 0.142706293782\n",
		{ raw: true },
	);

	batch.test(
		"both backends give the same four bodies",
		FOUR_BODIES,
		"fp_pairs_four",
		"32.525548362745 0.020577620732 -0.900987570774 0.190992235394 0.181583048697\n" +
			"49.452792470096 0.064571012222 -0.616390019669 0.400817523998 0.218081540720\n",
		{
			raw: true,
		},
	);
});
