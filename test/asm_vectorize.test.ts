import { afterEach, expect, test } from "vite-plus/test";

import build from "../src/build";
import { MNEMONICS } from "../src/build_aarch64/asm_ir";
import { set_vectorize_enabled, vectorize_lines } from "../src/build_aarch64/asm_vectorize";
import { validate_asm } from "../src/build_aarch64/lift_asm";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

afterEach(() => set_vectorize_enabled(true));

/** A rotated loop over x6 below x9, with lists at x16 and x17. */
function loop(body: string[], after: string[] = []): string[] {
	return [
		".p2align 2",
		"step:",
		"// one_word_return step",
		"mov x6, #0",
		"ldr x16, [x0]",
		"ldr x17, [x1]",
		"ldr x9, [x2]",
		"L.top:",
		...body,
		"L.step:",
		"add x6, x6, #1",
		"cmp x6, x9",
		"b.lt L.top",
		...after,
		"mov x0, #0",
		"ret",
	];
}

const pairs = (lines: string[]): string[] => {
	const at = lines.findIndex((l) => /^Lpairs_\d+:$/.test(l));
	return at < 0
		? []
		: lines.slice(at + 1, lines.findIndex((l) => l.startsWith("b.ne Lpairs_")) + 1);
};
const load = "ldr d0, [x16, x6, lsl #3]";
const store = "str d0, [x16, x6, lsl #3]";
const scale = [load, "fmul d0, d0, d9", store];

test("vectorize -- a loop's elements go two at a time", () => {
	const input = loop(scale);
	const out = vectorize_lines(input);
	expect(pairs(out).some((l) => /^fmul v\d+\.2d, v\d+\.2d, v\d+\.2d$/.test(l))).toBe(true);
	// The scalar loop stays, whole, for what's left.
	expect(out.slice(out.indexOf("L.top:"))).toEqual(input.slice(input.indexOf("L.top:")));
	set_vectorize_enabled(false);
	expect(vectorize_lines(input)).toBe(input);
});

test("vectorize -- an if becomes a mask", () => {
	const out = pairs(
		vectorize_lines(loop([load, "fcmp d0, d9", "b.le L.skip", "fmov d0, d9", "L.skip:", store])),
	);
	expect(out.some((l) => l.startsWith("fcmgt"))).toBe(true);
	expect(out.some((l) => /^(?:bit|bif|bsl) /.test(l))).toBe(true);
	expect(out.filter((l) => l.startsWith("b"))).toHaveLength(2);
});

test("vectorize -- two buffers are tested for overlap where one is stored", () => {
	const copy = ["ldr d0, [x17, x6, lsl #3]", store];
	const out = vectorize_lines(loop(copy));
	expect(pairs(out).length).toBeGreaterThan(0);
	expect(out.filter((l) => l.startsWith("b.ls Lscalar_"))).toHaveLength(1);
	expect(vectorize_lines(loop(scale)).filter((l) => l.startsWith("b.ls Lscalar_"))).toHaveLength(0);
});

test("vectorize -- a pointer that steps with the index is moved on with it", () => {
	const walk = ["ldr d0, [x16], #8", "fmul d0, d0, d9", "str d0, [x17, x6, lsl #3]"];
	const out = vectorize_lines(loop(walk));
	const base = /^sub (x\d+), x16, x6, lsl #3$/;
	const start = out.map((l) => base.exec(l)?.[1]).find(Boolean);
	expect(start).toBeDefined();
	expect(pairs(out).some((l) => l.startsWith("ldr q") && l.includes(`[${start}, `))).toBe(true);
	expect(out.some((l) => l.startsWith(`add x16, ${start}, `))).toBe(true);
	// Stepping twice, or on some iterations only.
	expect(pairs(vectorize_lines(loop([...walk, "ldr d1, [x16], #8"])))).toEqual([]);
	const some = [load, "fcmp d0, d9", "b.le L.skip", "ldr d0, [x17], #8", "L.skip:", store];
	expect(pairs(vectorize_lines(loop(some)))).toEqual([]);
});

test("vectorize -- refuses what two lanes would get wrong", () => {
	const refused = (body: string[], after: string[] = []): void =>
		expect(pairs(vectorize_lines(loop(body, after)))).toEqual([]);
	// A running sum, and the neighbour the last iteration wrote.
	refused([load, "fadd d8, d8, d0", store]);
	refused(["sub x3, x6, #1", "ldr d0, [x16, x3, lsl #3]", store]);
	// A call, another kind of memory, a store at a fixed place.
	refused([...scale, "bl _other"]);
	refused([load, "str d0, [x17]"]);
	refused(["ldr w3, [x16, x6, lsl #2]", ...scale]);
	// A buffer only some iterations reach.
	const some = ["fcmp d0, d9", "b.le L.skip", "ldr d0, [x17, x6, lsl #3]", "L.skip:"];
	refused([load, ...some, store]);
	// A register some iterations write, read after the loop.
	const last = ["fcmp d0, d9", "b.le L.skip", "fmov d5, d0", "L.skip:"];
	refused([load, ...last, store], ["str d5, [x17]"]);
	// Leaving early.
	refused([load, "fcmp d0, d9", "b.gt L.out", store], ["L.out:"]);
});

const batch = output_batch("asm_vectorize");
const IFS = `
mv struct Cloud {
	mv x = List<float>()
	mv v = List<float>()
}
func bounce = (ref Cloud c { x, v }, float dt) {
	var i = 0
	while i < c.x.length && i < c.v.length; i += 1 {
		c.x.set(i, c.x.at(i) + c.v.at(i) * dt)
		if c.x.at(i) < 0.0 || c.x.at(i) > 1.0 {
			c.v.set(i, 0.0 - c.v.at(i))
		}
	}
}
func ordered = (ref List<float> a { items }, ref List<float> b { items }) {
	var i = 0
	while i < a.length && i < b.length; i += 1 {
		var code = 0.0
		if a.at(i) < b.at(i) {
			code = 1.0
		}
		if a.at(i) <= b.at(i) {
			code = code + 2.0
		}
		if a.at(i) == b.at(i) {
			code = code + 4.0
		}
		if a.at(i) != b.at(i) {
			code = code + 8.0
		}
		if !(a.at(i) > b.at(i)) {
			code = code + 16.0
		}
		a.set(i, code)
		b.set(i, b.at(i))
	}
}
func masks = (ref List<int> a { items }, List<int> b, int k) {
	var i = 0
	while i < a.length && i < b.length; i += 1 {
		if b.at(i) > k && a.at(i) != 3 {
			a.set(i, a.at(i) - b.at(i))
		} else {
			a.set(i, a.at(i) ^ k)
		}
	}
}
func scaled = (ref Array<float> a, float[] b, float k) {
	var i = 0
	while i < a.length && i < b.length; i += 1 {
		a.set(i, a.at(i) * k + b.at(i))
	}
}
func shifted = (ref List<int> a { items }) {
	var i = 0
	while i + 1 < a.length; i += 1 {
		a.set(i, a.at(i + 1) - a.at(i))
	}
}
var zero = 0.0
for i of 0..3 {
	zero = zero * 2.0
}
const nan = zero / zero
for n of 0..19 {
	var u = Array.with(0.5, n)
	const float[] w = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0]
	scaled(ref u, w, 3.0)
	var sum = 0.0
	for i of 0..u.length {
		sum = sum * 1.5 + u.at(i)
	}
	Console.write("\\{sum} ")
}
Console.write_line("")
for n of 7..20 {
	var c = Cloud()
	var a = List<float>()
	var b = List<float>()
	var p = List<int>()
	var q = List<int>()
	for i of 0..n {
		c.x.push((i as float) / 16.0)
		c.v.push((i as float) - 8.0)
		p.push(i % 5)
		q.push(i * 3 - 20)
	}
	for i of 0..n {
		b.push(1.0)
		if i % 4 == 1 {
			a.push(nan)
		} else {
			a.push((i % 3) as float)
		}
	}
	bounce(ref c, 0.125)
	ordered(ref a, ref b)
	masks(ref p, q, 2)
	shifted(ref p)
	var sum = 0.0
	for i of 0..c.x.length {
		sum = sum * 1.5 + c.x.at(i)
	}
	for i of 0..c.v.length {
		sum = sum * 1.5 + c.v.at(i)
	}
	var codes = 0.0
	for i of 0..a.length {
		codes = codes * 3.0 + a.at(i)
	}
	var hash = 0
	for i of 0..p.length {
		hash = hash * 7 + p.at(i)
	}
	Console.write_line("\\{sum} \\{codes} \\{hash}")
}
`;

batch.test(
	"vector loops with ifs match one element at a time",
	IFS,
	"asm_vectorize_ifs",
	"0.0 2.5 7.25 15.375 28.5625 49.34375 81.515625 130.7734375 205.66015625 318.990234375 489.9853515625 747.47802734375 1121.717041015625 1683.0755615234375 2525.1133422851562 3788.1700134277344 5682.755020141602 8524.632530212402 12787.448795318604 \n-185.3734893798828 27189.0 71158\n-562.3547554016113 81589.0 498064\n-1473.7366762161255 244775.0 3486456\n-3616.7530415058136 734349.0 24405154\n-8572.99433118105 2203069.0 170836040\n-19925.359788492322 6609215.0 1195852324\n-45747.00218157843 19827672.0 8370966324\n-104244.43215845991 59483040.0 58596764472\n-236433.13312695106 178449128.0 410177351146\n-534669.6330345946 535347411.0 2871241458074\n-1206856.8130912655 1606042255.0 20098690206652\n-2720916.932872982 4818126789.0 140690831446710\n-6129870.846999402 14454380394.0 984835820127384\n",
);

// Output tests build without `optimize`, which leaves most of these loops'
// variables in slots, where nothing vectorises.
test("vectorize -- a release build of those loops has no errors", () => {
	const at = IFS.indexOf("var zero");
	const source = `import System\n${IFS.slice(0, at)}\nfunc main = () {\n${IFS.slice(at)}}\n`;
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	expect(result.code.match(/^\s*Lpairs_\d+:/gm)?.length).toBeGreaterThanOrEqual(4);
	expect(result.code).toMatch(/\bfcmgt v/);
	expect(result.code).toMatch(/\bcm\w\w v/);
});

test("vectorize -- the assembler check knows every instruction it emits", () => {
	const three =
		"fadd fsub fmul fdiv fmax fmin fmaxnm fminnm fabd fmla fmls add sub fcmeq fcmgt fcmge cmeq cmgt cmge cmhi cmhs";
	const lines = [
		...three.split(" ").map((op) => `${op} v0.2d, v1.2d, v2.2d`),
		..."and orr eor bic bit bif bsl".split(" ").map((op) => `${op} v0.16b, v1.16b, v2.16b`),
		..."fneg fabs fsqrt frintm frintp frintz frintn frinta scvtf fcvtzs neg"
			.split(" ")
			.map((op) => `${op} v0.2d, v1.2d`),
		..."shl ushr sshr".split(" ").map((op) => `${op} v0.2d, v1.2d, #3`),
		"not v0.16b, v1.16b",
		"mov v0.16b, v1.16b",
		"mov d0, v1.d[1]",
		"dup v0.2d, v1.d[0]",
		"dup v0.2d, x1",
		"movi v0.2d, #0",
		"fmov v0.2d, #1.0",
		"fmov x0, d1",
		"addp d0, v1.2d",
		"ldr q0, [x1, x2]",
		"ldr q0, [x1, #16]",
		"str q0, [x1, x2]",
	];
	for (const l of lines) expect(MNEMONICS, l).toHaveProperty(l.split(" ")[0]);
	expect(validate_asm([".globl _f", "_f:", ...lines, "ret"].join("\n"))).toEqual([]);
});

const threes = (out: string[]): string[] => pairs(out).filter((l) => /^(?:add|sub|cmgt) v/.test(l));
const read = "ldr x0, [x16, x6, lsl #3]";

test("vectorize -- integer totals run four pairs at a time", () => {
	const sum = vectorize_lines(loop([read, "add x12, x12, x0"], ["str x12, [x0]"]));
	const into = threes(sum).map((l) => /^add (v\d+)\.2d, \1\.2d, v\d+\.2d$/.exec(l)?.[1]);
	expect(new Set(into).size).toBe(4);
	expect(into).not.toContain(undefined);
	const most = vectorize_lines(
		loop([read, "cmp x0, x12", "csel x12, x0, x12, gt"], ["str x12, [x0]"]),
	);
	expect(threes(most).filter((l) => l.startsWith("cmgt"))).toHaveLength(4);
	// One under a condition takes the mask away.
	const count = vectorize_lines(
		loop([read, "cmp x0, #500", "cinc x12, x12, gt"], ["str x12, [x0]"]),
	);
	expect(threes(count).filter((l) => l.startsWith("sub"))).toHaveLength(4);
});

test("vectorize -- a register that is more than a total refuses the loop", () => {
	for (const body of [
		// Stored as it goes.
		[read, "add x12, x12, x0", "str x12, [x17, x6, lsl #3]"],
		// Doubled each time.
		[read, "add x12, x12, x12", "add x12, x12, x0"],
		// Read by another total.
		[read, "add x12, x12, x0", "add x13, x13, x12"],
		// Two kinds of folding.
		[read, "add x12, x12, x0", "eor x12, x12, x0"],
		// Decides whether to add.
		[read, "cmp x12, #9", "b.gt L.skip", "add x12, x12, x0", "L.skip:"],
	]) {
		const input = loop(body, ["str x12, [x0]", "str x13, [x0]"]);
		expect(vectorize_lines(input)).toBe(input);
	}
});

const TOTALS = `
func totals = (List<int> a, int k) {
	var sum = k
	var most = k
	var least = k
	var bits = 0
	for x of a {
		sum += x
		if x > most {
			most = x
		}
		if x < least {
			least = x
		}
		bits = bits ^ x
	}
	Console.write("\\{sum} \\{most} \\{least} \\{bits} ")
}
func counts = (Array<int> a, Array<int> b, int k) {
	var both = 0
	var net = 0
	var i = 0
	while i < a.length && i < b.length; i += 1 {
		const x = a.at(i)
		const y = b.at(i)
		if x > k && y != 3 {
			both += 1
		}
		if x > k {
			net += y
		} else {
			net -= x
		}
	}
	Console.write("\\{both} \\{net} ")
}
func shift_sum = (ref Array<int> a, int k) {
	var s = 0
	for i of 0..a.length {
		s += a.at(i)
		a.set(i, a.at(i) + k)
	}
	Console.write_line("\\{s} \\{a.at_or(0, 0)}")
}
for n of 0..40 {
	if n < 3 || n > 13 && n < 19 || n > 30 && n < 35 {
		var a = List<int>()
		var b = Array.with(0, n)
		var c = Array.with(0, n)
		for i of 0..n {
			a.push((i * 37) % 23 - 11)
			if i < b.length {
				b.set(i, (i * 7) % 5)
			}
			if i < c.length {
				c.set(i, (i * 41) % 29 - 9)
			}
		}
		totals(a, 2)
		counts(c, b, 3)
		shift_sum(ref c, 5)
	}
}
`;

batch.test(
	"totals over integers match one element at a time",
	TOTALS,
	"asm_vectorize_totals",
	"2 2 2 0 0 0 0 0\n-9 2 -11 -11 0 9 -9 -4\n-6 3 -11 -10 0 6 -6 -4\n-5 10 -11 -1 5 40 67 -4\n-4 10 -11 -2 5 43 81 -4\n-12 10 -11 6 5 46 78 -4\n-6 10 -11 0 6 48 87 -4\n-9 10 -11 -3 6 56 79 -4\n-16 11 -11 6 11 85 139 -4\n-7 11 -11 15 12 87 154 -4\n-7 11 -11 15 12 89 152 -4\n-16 11 -11 -8 13 90 162 -4\n",
);

test("vectorize -- a release build of the totals has no errors", () => {
	const at = TOTALS.indexOf("for n of 0..40");
	const source = `import System\n${TOTALS.slice(0, at)}\nfunc main = () {\n${TOTALS.slice(at)}}\n`;
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	expect(result.code.match(/^\s*Lpairs_\d+:/gm)?.length).toBeGreaterThanOrEqual(2);
	// A count under a comparison still takes the mask away.
	expect(result.code).toMatch(
		/^cm\w+ v(\d+)\.2d.*\n(?:.*\n){0,8}?sub v\d+\.2d, v\d+\.2d, v\1\.2d/m,
	);
});

// `1 & x` has the shape of "1 under a comparison's mask", which counts by
// taking the mask away.
const ONE_AND = `
func odd = (ref Array<uint> a, out uint) {
	var total = 0 as uint
	var i = 0
	while i < a.length; i += 1 {
		total += (1 as uint) & a.at(i)
	}
	return total
}
func fixed = (ref Array<uint> a, out uint) {
	var total = 0 as uint
	var i = 0
	while i < a.length; i += 1 {
		total += ((1 as uint) & (3 as uint)) + a.at(i)
		a.set(i, a.at(i) + (1 as uint))
	}
	return total
}
`;
const ONE_AND_RUN = `
for n of 15..19 {
	var a = Array.with(0 as uint, n)
	for i of 0..a.length {
		a.set(i, i as uint)
	}
	Console.write("\\{odd(ref a)} \\{fixed(ref a)} ")
}
`;

batch.test(
	"a total of 1 & x adds the low bits",
	`${ONE_AND}${ONE_AND_RUN}`,
	"asm_vectorize_one_and",
	"7 120 8 136 8 153 9 171 ",
);

test("vectorize -- only a comparison's mask is taken away from a total", () => {
	const source = `import System\n${ONE_AND}\nfunc main = () {\n${ONE_AND_RUN}}\n`;
	const parsed = parse_raw(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
	const totals = (name: string): string[] => {
		const f = code.slice(code.indexOf(`\n${name}:`));
		return f.slice(0, f.indexOf("\nret")).match(/^sub v\d+\.2d/gm) ?? [];
	};
	expect(totals("odd")).toEqual([]);
	expect(totals("fixed")).toEqual([]);
});
