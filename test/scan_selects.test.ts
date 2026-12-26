import { expect, test } from "vite-plus/test";

import { branch_cinc_lines } from "../src/build_aarch64/asm_branch_cinc";
import { previous_element_lines } from "../src/build_aarch64/asm_previous_element";
import { push_loops_lines } from "../src/build_aarch64/asm_push_loops";
import { sign_fixups_lines } from "../src/build_aarch64/asm_sign_fixups";
import { output_batch } from "./output_batch";

const batch = output_batch("scan_selects");

const run = (pass: (lines: string[]) => string[], body: string[]): string[] =>
	pass(["f:", ...body, "ret"])
		.slice(1, -1)
		.filter((l) => l !== "");

const M64 = (1n << 64n) - 1n;
const CONDITIONS: Record<string, (a: bigint, b: bigint) => boolean> = {
	eq: (a, b) => a === b,
	ne: (a, b) => a !== b,
	lt: (a, b) => BigInt.asIntN(64, a) < BigInt.asIntN(64, b),
	ge: (a, b) => BigInt.asIntN(64, a) >= BigInt.asIntN(64, b),
	gt: (a, b) => BigInt.asIntN(64, a) > BigInt.asIntN(64, b),
	le: (a, b) => BigInt.asIntN(64, a) <= BigInt.asIntN(64, b),
};

const OPERAND_RE = /^(?:x\d+|xzr|#-?\w+)$/;

/** Runs integer code over x0–x17 and a string of bytes at x1; gives x0. */
function interpret(lines: string[], x0: bigint, x2: bigint, text: string): bigint {
	const x = Array.from({ length: 32 }, (_, i) => BigInt(7919 * i));
	[x[0], x[1], x[2]] = [x0 & M64, 1000n, x2 & M64];
	const stack: bigint[] = [];
	let compared: [bigint, bigint] = [0n, 0n];
	const value = (o: string): bigint =>
		o === "xzr" ? 0n : o[0] === "#" ? BigInt(o.slice(1)) & M64 : x[Number(o.slice(1))];
	const holds = (c: string): boolean => CONDITIONS[c](...compared);
	const go = (label: string): number => lines.indexOf(`${label}:`);
	for (let i = 0, steps = 0; i < lines.length; i++) {
		if (++steps > 20000) throw new Error("it never ends");
		const t = lines[i];
		if (t === "" || t.endsWith(":")) continue;
		if (t === "ret") return BigInt.asIntN(64, x[0]);
		const [, op, rest] = /^(\S+) (.*)$/.exec(t)!;
		const o = rest.split(", ");
		if (t.startsWith("str ")) stack.push(value(o[0]));
		else if (rest.endsWith("[sp], #16")) x[Number(o[0].slice(1))] = stack.pop()!;
		else if (op === "b") i = go(o[0]);
		else if (op.startsWith("b.")) i = holds(op.slice(2)) ? go(o[0]) : i;
		else if (op === "cbz" || op === "cbnz")
			i = (value(o[0]) === 0n) === (op === "cbz") ? go(o[1]) : i;
		else if (op === "tbz" || op === "tbnz") {
			const set = ((value(o[0]) >> BigInt(o[1].slice(1))) & 1n) === 1n;
			if (set === (op === "tbnz")) i = go(o[2]);
		} else if (op === "cmp") compared = [value(o[0]), value(o[1])];
		else {
			const d = Number(o[0].slice(1));
			const a = o[1] === undefined ? 0n : OPERAND_RE.test(o[1]) ? value(o[1]) : 0n;
			const shift = /^lsr #(\d+)$/.exec(o[3] ?? "");
			const b = OPERAND_RE.test(o[2] ?? "") ? value(o[2]) >> BigInt(shift?.[1] ?? 0) : 0n;
			const signed = BigInt.asIntN(64, a);
			const results: Record<string, () => bigint> = {
				mov: () => a,
				add: () => a + b,
				sub: () => a - b,
				and: () => a & b,
				lsl: () => a << b,
				lsr: () => a >> b,
				asr: () => signed >> b,
				cset: () => (holds(o[1]) ? 1n : 0n),
				cinc: () => (holds(o[2]) ? a + 1n : a),
				cneg: () => (holds(o[2]) ? -a : a),
				csel: () => (holds(o[3]) ? a : b),
				csinc: () => (holds(o[3]) ? a : b + 1n),
				ldrb: () => {
					const m = /\[(x\d+), (x\d+)\]/.exec(rest)!;
					const at = Number(value(m[1]) + value(m[2])) - 1000;
					if (!(at >= 0 && at < text.length)) throw new Error(`it read byte ${at}`);
					return BigInt(text.charCodeAt(at));
				},
			};
			x[d] = results[op]() & M64;
		}
	}
	throw new Error("it ran off the end");
}

const NUMBERS = [0n, 1n, 2n, 3n, 9n, 64n, 1000003n, (1n << 63n) - 1n];
const TEXTS = ["7", " ", "0123 456  99a", "5050 aa  7263548501 "];

/** The pass changes `body`, but not what it computes. Gives what it made. */
function same(pass: (lines: string[]) => string[], body: string[]): string[] {
	const out = run(pass, body);
	expect(out).not.toEqual(body);
	for (const text of TEXTS) {
		for (const n of [...NUMBERS, ...NUMBERS.map((v) => -v)]) {
			const before = interpret([...body, "ret"], n, BigInt(text.length), text);
			expect(interpret([...out, "ret"], n, BigInt(text.length), text), `${n} ${text}`).toBe(before);
		}
	}
	return out;
}

const signs = (body: string[]): string[] => run(sign_fixups_lines, body);
const halve = (d: string, n: string): string[] => [
	`asr x9, ${n}, #63`,
	`add x9, ${n}, x9, lsr #63`,
	`asr ${d}, x9, #1`,
];
const odd = (d: string, n: string): string[] => [
	`asr x9, ${n}, #63`,
	`add x9, ${n}, x9, lsr #63`,
	"and x9, x9, #0xfffffffffffffffe",
	`sub ${d}, ${n}, x9`,
];

test("halving in a loop that tests for more than zero is a shift", () => {
	const out = same(sign_fixups_lines, [
		"mov x4, x0",
		"mov x5, #0",
		"cmp x0, #0",
		"b.le L2",
		"L1:",
		...odd("x6", "x4"),
		"add x5, x5, x6",
		...halve("x4", "x4"),
		"cmp x4, #0",
		"b.gt L1",
		"L2:",
		"mov x0, x5",
	]);
	expect(out).toContain("and x6, x4, #1");
	expect(out).toContain("lsr x4, x4, #1");
});

test("a value that may be negative keeps its rounding", () => {
	expect(same(sign_fixups_lines, halve("x0", "x0"))).toEqual([
		"add x9, x0, x0, lsr #63",
		"asr x0, x9, #1",
	]);
	expect(same(sign_fixups_lines, [...odd("x3", "x0"), "mov x0, x3"])).toEqual([
		"and x3, x0, #1",
		"cmp x0, #0",
		"cneg x3, x3, lt",
		"mov x0, x3",
	]);
	// Eighths have no short form, and the flags are in use here.
	const eighth = ["asr x9, x0, #63", "add x9, x0, x9, lsr #61", "asr x0, x9, #3"];
	expect(signs(eighth)).toEqual(eighth);
	const flags = ["cmp x0, #5", ...odd("x3", "x0"), "cset x0, lt", "add x0, x0, x3"];
	expect(signs(flags)).toEqual(flags);
});

test("a remainder only tested against zero needs no sign", () => {
	const out = same(sign_fixups_lines, [
		"asr x9, x0, #63",
		"add x9, x0, x9, lsr #61",
		"and x9, x9, #0xfffffffffffffff8",
		"sub x3, x0, x9",
		"cbz x3, L1",
		"mov x0, #5",
		"L1:",
	]);
	expect(out.slice(0, 2)).toEqual(["and x3, x0, #7", "cbz x3, L1"]);
});

test("a sign is known only where every way in proves it", () => {
	const joined = [
		"cmp x0, #0",
		"b.gt L1",
		"cbz x2, L1",
		"mov x0, #0",
		"L1:",
		"asr x9, x0, #63",
		"add x9, x0, x9, lsr #62",
		"asr x0, x9, #2",
	];
	expect(signs(joined)).toEqual(joined);
	const known = joined.map((l) => (l === "cbz x2, L1" ? "mov x5, #0" : l));
	expect(same(sign_fixups_lines, known)).toContain("lsr x0, x0, #2");
});

test("an even number halves exactly", () => {
	const out = same(sign_fixups_lines, ["tbnz x0, #0, L1", ...halve("x0", "x0"), "L1:"]);
	expect(out).toContain("asr x0, x0, #1");
});

const scan = (body: string[]): string[] => [
	"mov x3, x0",
	"mov x4, x0",
	"mov x5, #0",
	"L1:",
	"ldrb w6, [x1, x5]",
	...body,
	"add x5, x5, #1",
	"cmp x5, x2",
	"b.lt L1",
	"sub x0, x3, x4",
];
const branches = (lines: string[]): number => lines.filter((l) => /^(b|cb|tb)/.test(l)).length;

test("sides that change different registers become two selects", () => {
	const out = same(
		branch_cinc_lines,
		scan([
			"cmp x3, x4",
			"b.ge L2",
			"sub x7, x6, #48",
			"add x3, x3, x7",
			"b L3",
			"L2:",
			"sub x7, x6, #48",
			"add x4, x4, x7",
			"L3:",
		]),
	);
	expect(branches(out)).toBe(1);
	expect(out.filter((l) => l === "sub x7, x6, #48")).toHaveLength(1);
});

test("an if inside a side that tests data goes too", () => {
	const out = same(
		branch_cinc_lines,
		scan([
			"cmp x6, #53",
			"b.ge L2",
			"cmp x3, #0",
			"b.le L3",
			"sub x3, x3, #1",
			"b L3",
			"L2:",
			"cmp x3, #8",
			"b.ge L3",
			"add x3, x3, #1",
			"L3:",
		]),
	);
	expect(branches(out)).toBe(1);
});

test("a rare case, a load and a long side keep their branch", () => {
	const kept = (lines: string[]): void => expect(run(branch_cinc_lines, lines)).toEqual(lines);
	kept(["cmp x0, #9", "b.le L1", "lsl x3, x3, #1", "sub x3, x3, x0", "L1:", "mov x0, x3"]);
	kept(["cmp x0, x2", "b.ge L1", "ldrb w3, [x1, x0]", "L1:", "mov x0, x3"]);
	const long = Array.from({ length: 9 }, (_, i) => `add x3, x3, #${i + 2}`);
	kept(["cmp x0, x2", "b.ge L1", ...long, "L1:", "mov x0, x3"]);
});

const words = (start: string): string[] => [
	"mov x3, #0",
	`mov x5, ${start}`,
	"L1:",
	"ldrb w6, [x1, x5]",
	"cmp x6, #32",
	"b.eq L4",
	"cbnz x5, L2",
	"mov x7, #1",
	"b L3",
	"L2:",
	"sub x7, x5, #1",
	"ldrb w7, [x1, x7]",
	"cmp x7, #32",
	"cset x7, eq",
	"L3:",
	"cbz x7, L4",
	"add x3, x3, #1",
	"L4:",
	"add x5, x5, #1",
	"cmp x5, x2",
	"b.lt L1",
	"mov x0, x3",
];

test("the element before stays in a register", () => {
	const out = same(previous_element_lines, words("#0"));
	expect(out.filter((l) => l.startsWith("ldrb"))).toHaveLength(1);
	expect(branches(same(branch_cinc_lines, out))).toBe(1);
});

test("the element before is read where the first pass needs it or it may change", () => {
	const kept = (lines: string[]): void => expect(run(previous_element_lines, lines)).toEqual(lines);
	kept(words("#1"));
	kept(words("x0"));
	kept(words("#0").map((l) => (l === "cbnz x5, L2" ? "cbnz x4, L2" : l)));
	kept(words("#0").flatMap((l) => (l === "L4:" ? [l, "strb w7, [x9]"] : [l])));
	kept(words("#0").map((l) => (l === "add x5, x5, #1" ? "add x5, x5, #2" : l)));
});

const pushed = (inside: string[]): string[] => [
	"lsl x3, x0, #5",
	"str x3, [sp, #-16]!",
	"mov x3, x2",
	"L1:",
	...inside,
	"sub x3, x3, #1",
	"cbnz x3, L1",
	"ldr x4, [sp], #16",
	"add x0, x4, x3",
];

test("a value pushed across a loop stays in a register", () => {
	const out = same(push_loops_lines, pushed(["add x5, x5, #1"]));
	expect(out.some((l) => l.includes("sp"))).toBe(false);
});

test("a call or another use of the stack keeps the push", () => {
	for (const inside of ["bl g", "ldr x6, [sp]", "sub sp, sp, #16"]) {
		expect(run(push_loops_lines, pushed([inside]))).toEqual(pushed([inside]));
	}
	// A way in from outside the push.
	const jumped = ["cbz x2, L1", ...pushed([])];
	expect(run(push_loops_lines, jumped)).toEqual(jumped);
});

batch.test(
	"scans that select, halve and look back",
	`import System

func words = (string s, out int) {
	var n = 0
	var i = 0
	while i < s.length; i += 1 {
		if s.char_code_at(i) != 32 && (i == 0 || s.char_code_at(i - 1) == 32) {
			n += 1
		}
	}
	return n
}

func balance = (string s, out int) {
	var a = 0
	var b = 0
	var i = 0
	while i < s.length; i += 1 {
		if a < b {
			a += s.char_code_at(i) - 48
		} else {
			b += s.char_code_at(i) - 48
		}
	}
	return a * 1000 + b
}

func park = (string s, out int) {
	var n = 0
	var i = 0
	while i < s.length; i += 1 {
		if s.char_code_at(i) < 53 {
			if n > 0 {
				n -= 1
			}
		} else {
			if n < 3 {
				n += 1
			}
		}
	}
	return n
}

func luhn = (string s, out int) {
	var total = 0
	var i = 0
	while i < s.length; i += 1 {
		var d = s.char_code_at(i) - 48
		if (s.length - i) % 2 == 0 {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		total += d
	}
	return total % 10
}

func ones = (int n, out int) {
	var x = n
	var count = 0
	while x > 0; x /= 2 {
		count += x % 2
	}
	return count
}

func trailing = (int n, out int) {
	var x = n
	var count = 0
	while x % 2 == 0 && count < 70; x /= 2 {
		count += 1
	}
	return count
}

func mirror = (int n, out int) {
	var x = n
	var out_bits = 0
	var i = 0
	while i < 6; i += 1 {
		out_bits = out_bits * 2 + x % 2
		x /= 2
	}
	return out_bits
}

pub func main = () {
	Console.write_line("\\{words("")} \\{words("a")} \\{words(" ab  c d ")} \\{words("ab c")}")
	Console.write_line("\\{balance("9182736450")} \\{park("99990")} \\{park("0099919")}")
	Console.write_line("\\{luhn("79927398713")} \\{luhn("1234567")}")
	var total = 1
	for n of [0, 1, 6, -6, 255, -7, 1024, -4096] {
		total = total * 31 + ones(n)
		Console.write("\\{ones(n)}:\\{trailing(n)}:\\{mirror(n)} ")
	}
	Console.write_line("\\{total}")
}
`,
	"scan_selects_values",
	"0 1 3 2\n20025 2 3\n0 1\n0:70:0 1:0:32 2:1:24 0:1:-24 8:0:63 0:0:-56 1:10:0 0:12:0 853836037783\n",
	{ raw: true, js: true },
);
