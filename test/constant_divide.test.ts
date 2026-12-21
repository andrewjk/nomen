import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import {
	signed_divide_magic,
	unsigned_divide_magic,
} from "../src/build_aarch64/utils/constant_divide";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("constant_divide");

// aarch64 divides by an integer literal with a high multiply by its
// reciprocal (utils/constant_divide.ts) instead of `sdiv`/`udiv`, and hoists
// the reciprocal's literal-pool load out of loops (asm_remat.ts).
describe("constant divide", () => {
	const M64 = (1n << 64n) - 1n;
	const signed = (x: bigint): bigint => (x >= 1n << 63n ? x - (1n << 64n) : x);

	test("the reciprocals are exact over edge and random dividends", () => {
		let seed = 12345n;
		const next = (): bigint => {
			seed = (seed * 6364136223846793005n + 1442695040888963407n) & M64;
			return seed;
		};
		const divisors: bigint[] = [];
		for (let d = 2n; d < 300n; d++) divisors.push(d);
		divisors.push(1000n, 641n, 10n ** 8n, 10n ** 9n, 10n ** 18n, 1000000007n, (1n << 63n) - 1n);
		for (const d of divisors) {
			const dividends = [0n, 1n, d - 1n, d, d + 1n, M64, 1n << 63n, (1n << 63n) - 1n];
			for (let k = 1n; k < 20n; k++) {
				dividends.push((d * k) & M64, (d * k - 1n) & M64, (-d * k) & M64, (1n - d * k) & M64);
			}
			for (let r = 0; r < 50; r++) dividends.push(next());
			const u = unsigned_divide_magic(d);
			const s = signed_divide_magic(d);
			for (const n of dividends) {
				if (u) expect(((n * u.multiplier) >> 64n) >> BigInt(u.shift)).toBe(n / d);
				if (s) {
					const sn = signed(n);
					let q = (sn * signed(s.multiplier)) >> 64n;
					if (s.add_dividend) q += sn;
					q >>= BigInt(s.shift);
					if (q < 0n) q += 1n;
					expect(q).toBe(sn / d);
				}
			}
		}
	});

	test("powers of two and an unsigned 65-bit multiplier keep the divide", () => {
		expect(unsigned_divide_magic(8n)).toBeUndefined();
		expect(signed_divide_magic(16n)).toBeUndefined();
		expect(unsigned_divide_magic(7n)).toBeUndefined();
		expect(unsigned_divide_magic(10n ** 8n)).toEqual({
			multiplier: 0xabcc77118461cefdn,
			shift: 26,
			add_dividend: false,
		});
	});

	const DIGITS = `
import System

func digits = (int n, out int) {
	var count = 0
	var x = n
	while x != 0 {
		x = x / 10
		count += 1
	}
	return count
}

pub func main = (Init init) {
	Console.write_line("\\{digits(init.argc * 123456)}")
}
`;

	test("a literal divisor multiplies, and a loop loads its reciprocal once", () => {
		const parsed = parse_raw(DIGITS, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
		const body = code.slice(
			code.indexOf("\ndigits:"),
			code.indexOf("\nret", code.indexOf("\ndigits:")),
		);
		expect(body).toMatch(/smulh x\d+, x\d+, x\d+/);
		expect(body).not.toMatch(/sdiv/);
		const loop = body.slice(body.indexOf("_rot:"));
		expect(loop).not.toMatch(/ldr x\d+, (=|LC)/);
	});

	batch.test(
		"signed and unsigned quotients and remainders by literals",
		`
func mix = (int a, out int) {
	return a / 3 + a / 7 + a % 10 + (a * 3) / 1000 + a % 641 + a / 1000000007
}

func umix = (uint64 a, out uint64) {
	return a / 100000000 + a / 10 + a % 10 + a / 7 + a % 7 + (a / 1000) % 60
}

func narrow = (int16 a, out int) {
	return (a / 10) as int
}

const vals = [0, 1, -1, 9, -9, 10, -10, 99, -101, 123456789, -123456789, 9223372036854775807, -9223372036854775807 - 1, 1000000007, -2000000014]
for v of vals {
	Console.write("\\{v / 10} \\{v % 10} \\{v / 7} \\{v % 7} \\{mix(v)}\\n")
}
var big = List<uint64>()
big.push(0)
big.push(99999999)
big.push(100000000)
big.push(9223372036854775808)
big.push(18446744073709551615)
for u of big {
	Console.write("\\{u / 10} \\{u % 10} \\{u / 100000000} \\{umix(u)}\\n")
}
Console.write("\\{narrow(-32768)} \\{narrow(32767)} \\{narrow(-15)}\\n")
var acc = 0
var i = -5000
while i < 5000; i += 1 {
	acc += i / 10 + i % 10 + i / 9 - i / 100
}
Console.write("\\{acc}\\n")
`,
		"constant_divide_values",
		`0 0 0 0 0
0 1 0 1 2
0 -1 0 -1 -2
0 9 1 2 22
0 -9 -1 -2 -22
1 0 1 3 14
-1 0 -1 -3 -14
9 9 14 1 155
-10 -1 -14 -3 -149
12345678 9 17636684 1 59159515
-12345678 -9 -17636684 -1 -59159515
922337203685477580 7 1317624576693539401 0 4401305303572025077
-922337203685477580 -8 -1317624576693539401 -1 -4401305303572025079
100000000 7 142857143 6 479190751
-200000001 -4 -285714287 -5 -958381494
0 0 0 0
9999999 9 0 24285762
10000000 0 1 24285757
922337203685477580 8 92233720368 2239961872612737413
1844674407370955161 5 184467440737 4479923745225474757
-3276 3276 -1
-1005
`,
	);

	const POW2 = `
import System

func halves = (int n, out int) {
	return n / 4096 + n % 4096
}

func uhalves = (uint n, out uint) {
	return n / 4096 + n % 4096
}

func grouped = (int n, out int) {
	const group = 4096
	return n / group + n % group
}

pub func main = (Init init) {
	Console.write_line("\\{halves(init.argc) + (uhalves(init.argc as uint) + grouped(init.argc) as uint) as int}")
}
`;

	test("a power-of-two divisor shifts, a const one too", () => {
		const parsed = parse_raw(POW2, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
		const body = (name: string): string =>
			code.slice(code.indexOf(`\n${name}:`), code.indexOf("\nret", code.indexOf(`\n${name}:`)));
		for (const name of ["halves", "grouped"]) {
			const f = body(name);
			expect(f).not.toMatch(/sdiv|udiv|smulh/);
			expect(f).toMatch(/asr x\d+, x\d+, #12/);
			expect(f).toMatch(/and x\d+, x\d+, #0xfffffffffffff000/);
		}
		const u = body("uhalves");
		expect(u).not.toMatch(/sdiv|udiv/);
		expect(u).toMatch(/lsr x\d+, x\d+, #12/);
		expect(u).toMatch(/and x\d+, x\d+, #0xfff/);
	});

	batch.test(
		"quotients and remainders by powers of two and consts",
		`
func p2_mix = (int n, out int) {
	return n / 2 + n % 2 + n / 4096 + n % 4096 + n / 2147483648 + n % 2147483648 + n / 4611686018427387904 + n % 4611686018427387904
}

func p2_umix = (uint n, out uint) {
	return n / 2 + n % 2 + n / 4096 + n % 4096 + n / 9223372036854775808 + n % 9223372036854775808
}

func p2_consts = (int n, out int) {
	const group = 4096
	const ten = 10
	const neg = -8
	return n / group + n % group + n / ten + n % ten + n / neg + n % neg
}

const vals = [0, 1, -1, 7, -7, 4095, -4095, 4096, -4096, 65535, -65537, 2147483647, -2147483649, 9223372036854775807, -9223372036854775807 - 1]
for v of vals {
	Console.write("\\{v / 4} \\{v % 4} \\{p2_mix(v)} \\{p2_umix(v as uint)} \\{p2_consts(v)}\\n")
}
var seed = 42
var acc = 0
for _ of 0..1000 {
	seed = (seed * 1103515245 + 12345) % 2147483648
	acc += (seed / 65536) % 4096
}
Console.write("\\{seed} \\{acc}\\n")
`,
		"constant_divide_pow2",
		`0 0 0 0 0
0 1 4 3 3
0 -1 -4 4503599627374590 -3
1 3 25 18 21
-1 -3 -25 4503599627374575 -21
1023 3 14333 10238 4005
-1023 -3 -14333 4503599627364355 -4005
1024 0 10241 6145 -96
-1024 0 -10241 4503599627364352 96
16383 3 167948 102413 2484
-16384 -1 -163860 4503599627276270 1614
536870911 3 5369237500 3221753853 -53158695
-536870912 -1 -3221749765 4503596405624830 53162793
2305843009213693951 3 -9221120230598635524 13837309855095853053 -228332501107680039
-2305843009213693952 0 -4613937822536040450 4613937818241073153 228332501107684140
1363713826 2034863
`,
	);
});
