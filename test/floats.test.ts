import { describe, test, expect } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

describe("float_buffer", () => {
	const batch = output_batch("float_buffer");

	// Regression tests for `Buffer<float>` load_float / store_float inlined
	// fast paths (build_access_node.ts). Two pre-existing bugs were fixed:
	//
	// 1. `load_float` left its result in `d0` but did not emit `fmov x0, d0`,
	//    so consumers that expect the default x0 convention (assignments, float
	//    operation operands via `build_float_operand`, comparisons, statement-
	//    level expressions) read a stale x0 (often the index register) and
	//    silently produced `nan`. This was the spectral-norm `nan` bug.
	//
	// 2. `store_float` stored from `d0` (whatever stale float a prior op left
	//    behind) instead of from `x2`, where the value bit pattern actually
	//    landed after the fast path's `mov x2, x0`. This was a latent bug
	//    masked by d0 usually happening to still hold the right value.

	describe("Buffer<float> load_float / store_float fast paths", () => {
		// Directly exercises the load_float → build_float_operand path that
		// produced `nan` before the fix: the loaded value feeds a float
		// multiply, whose result is then assigned.
		batch.test(
			"load_float used in a float expression produces correct result",
			`
var Buffer<float> buf = Buffer<float>()
buf.alloc_float(4)
buf.store_float(0, 1.5)
buf.store_float(1, 2.0)
buf.store_float(2, 0.5)
buf.store_float(3, 3.0)
var float a = buf.load_float(0) * buf.load_float(1)
var float b = buf.load_float(2) + buf.load_float(3)
Console.write("\\{a} \\{b}\\n")
`,
			"float_buf_expr",
			"3.0 3.5\n",
		);

		// The store_float fast path was storing from d0 instead of x2. With
		// interleaved integer work between the float computation and the
		// store, d0 would be stale — this catches that by doing integer
		// arithmetic between computing the value and storing it.
		batch.test(
			"store_float persists the correct value (not a stale d0)",
			`
var Buffer<float> buf = Buffer<float>()
buf.alloc_float(3)
var int n = 0
buf.store_float(0, 1.0)
n = n + 1
buf.store_float(1, 2.5)
n = n + 1
buf.store_float(2, 4.25)
n = n + 1
Console.write("\\{buf.load_float(0)} \\{buf.load_float(1)} \\{buf.load_float(2)} \\{n}\\n")
`,
			"float_buf_store",
			"1.0 2.5 4.25 3\n",
		);

		// Mirrors the spectral-norm hot loop: accumulate a sum of products
		// where each factor is a load_float. This was the exact pattern
		// that produced `nan` before the fix.
		batch.test(
			"spectral-norm-style accumulation over a float buffer",
			`
var Buffer<float> u = Buffer<float>()
var Buffer<float> v = Buffer<float>()
u.alloc_float(5)
v.alloc_float(5)
var int i = 0
while i < 5 {
	u.store_float(i, (i + 1) as float)
	v.store_float(i, (i + 2) as float)
	i = i + 1
}
var float dot = 0.0
i = 0
while i < 5 {
	dot = dot + u.load_float(i) * v.load_float(i)
	i = i + 1
}
Console.write("\\{dot}\\n")
`,
			"float_buf_dot",
			"70.0\n",
		);

		// load_float assigned directly to a float var (not inside a float op)
		// must also produce the right value — the fast path must emit
		// `fmov x0, d0` when the caller is not a float operation.
		batch.test(
			"load_float as a direct statement-level value",
			`
var Buffer<float> buf = Buffer<float>()
buf.alloc_float(3)
buf.store_float(0, 1.1)
buf.store_float(1, 2.2)
buf.store_float(2, 3.3)
var float x = buf.load_float(1)
Console.write("\\{x}\\n")
`,
			"float_buf_load_direct",
			"2.2\n",
		);
	});
});

describe("float_compare", () => {
	// fcmp-based float comparisons: IEEE semantics (NaN compares false for
	// ordered conditions, -0.0 == +0.0) where the historical raw bit-pattern
	// integer cmp gave wrong answers, exercised through both the value path
	// (materialized bool) and the branch path (if/while conditions).
	describe("float comparisons via fcmp", () => {
		test("ordered comparisons of mixed-sign values", async () => {
			const input = `
var float a = -2.5
var float b = 0.5
if a < b { Console.write("lt\\n") }
if a <= b { Console.write("le\\n") }
if b > a { Console.write("gt\\n") }
if b >= a { Console.write("ge\\n") }
if a != b { Console.write("ne\\n") }
if a == b { Console.write("eq_wrong\\n") }
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("fcmp_ordered", result, "lt\nle\ngt\nge\nne\n", { arch: "aarch64" });
		});

		test("equality of equal values and self-comparison", async () => {
			const input = `
var float x = 1.25
var float y = 1.25
if x == y { Console.write("eq\\n") }
if x >= y { Console.write("ge\\n") }
if x <= y { Console.write("le\\n") }
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("fcmp_equal", result, "eq\nge\nle\n", { arch: "aarch64" });
		});

		test("materialized bool (value path) of a float comparison", async () => {
			const input = `
var float a = 3.5
var float b = 1.0
const bool c = a > b
Console.write(c.to_string())
Console.write("\\n")
const bool d = a < b
Console.write(d.to_string())
Console.write("\\n")
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("fcmp_value", result, "true\nfalse\n", { arch: "aarch64" });
		});

		test("while condition with float comparison", async () => {
			const input = `
var float x = 4.0
var int n = 0
while x > 0.5 {
	x = x * 0.5
	n += 1
}
Console.write(n.to_string())
Console.write("\\n")
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("fcmp_while", result, "3\n", { arch: "aarch64" });
		});

		test("comparison of float expression results (non-simple operands)", async () => {
			const input = `
var float a = 1.5
var float b = 2.5
if a * 2.0 < b + 1.5 { Console.write("expr_lt\\n") }
if a + b >= 3.5 { Console.write("expr_ge\\n") }
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("fcmp_expr", result, "expr_lt\nexpr_ge\n", { arch: "aarch64" });
		});

		test("unary minus on a float variable", async () => {
			const input = `
var float x = 2.5
var float y = -x
Console.write(y.to_string())
Console.write("\\n")
if -x < x { Console.write("neg_lt\\n") }
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("fneg_var", result, "-2.5\nneg_lt\n", { arch: "aarch64" });
		});
	});
});

describe("float_compound", () => {
	// Regression tests for float compound assignment: `x += f` on a float
	// target used to emit an integer add over the raw double bit patterns
	// (garbage / nan). Covers every lowering path: plain stack var,
	// register-allocated float var (loop), ref param, and struct field.
	describe("float compound assignment", () => {
		test("stack variable += and -= and *=", async () => {
			const input = `
var float x = 1.5
x += 2.0
x -= 0.25
x *= 4.0
Console.write(x.to_string())
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("float_compound_stack", result, "13", { arch: "aarch64" });
		});

		test("loop-allocated float var +=", async () => {
			const input = `
var float total = 0.0
var int i = 0
while i < 10; i += 1 {
	total += 0.5
}
Console.write(total.to_string())
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("float_compound_loop", result, "5", { arch: "aarch64" });
		});

		test("struct field +=", async () => {
			const input = `
struct Acc {
	var float sum
}
var Acc acc = Acc(0.0)
acc.sum += 1.25
acc.sum += 1.25
Console.write(acc.sum.to_string())
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("float_compound_field", result, "2.5", { arch: "aarch64" });
		});

		test("ref param +=", async () => {
			const input = `
func bump = (ref float x) {
	x += 2.5
}
var float v = 1.0
bump(ref v)
bump(ref v)
Console.write(v.to_string())
`;
			const parsed = parse_with_imports(input, { arch: "aarch64" });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "aarch64" });
			expect(result.errors ?? []).toEqual([]);
			await check_output("float_compound_ref", result, "6", { arch: "aarch64" });
		});
	});
});

describe("float_parse", () => {
	// float.parse and the JSON decoder read decimals with float.parse_at
	// (Clinger's exact path, then Eisel-Lemire, then strtod for what neither
	// decides), and float.to_string / json_encode write the shortest round-trip
	// decimal. The expected bits come from JavaScript's parseFloat, which is
	// correctly rounded (round half to even), so every case checks the parser
	// against an independent oracle: exact midpoints between adjacent doubles
	// and their 16-20 digit truncations (the cases Eisel-Lemire hands back),
	// every power of ten in range and past it, subnormals, the overflow edge,
	// over-19-digit significands, and random doubles and digit strings.

	let seed = 0x9e3779b97f4a7c15n;
	const rnd64 = (): bigint => {
		seed ^= (seed << 13n) & 0xffffffffffffffffn;
		seed ^= seed >> 7n;
		seed ^= (seed << 17n) & 0xffffffffffffffffn;
		return seed;
	};
	const rnd = (n: number): number => Number(rnd64() % BigInt(n));
	const view = new DataView(new ArrayBuffer(8));
	const from_bits = (b: bigint): number => {
		view.setBigUint64(0, b);
		return view.getFloat64(0);
	};
	const to_bits = (x: number): bigint => {
		view.setFloat64(0, x);
		return view.getBigUint64(0);
	};

	// The exact decimal text of num / 2^den_pow2.
	const decimal_of = (num: bigint, den_pow2: number): string => {
		if (den_pow2 <= 0) return (num << BigInt(-den_pow2)).toString();
		const digits = (num * 5n ** BigInt(den_pow2)).toString().padStart(den_pow2 + 1, "0");
		return digits.slice(0, digits.length - den_pow2) + "." + digits.slice(digits.length - den_pow2);
	};

	// The first nd significant digits of a plain decimal, in exponent form,
	// optionally bumped by one in the last place.
	const sci_trunc = (s: string, nd: number, bump: boolean): string => {
		const [ip, fp = ""] = s.split(".");
		const all = ip + fp;
		let lead = 0;
		while (lead < all.length - 1 && all[lead] === "0") lead++;
		const exp = ip.length - lead - 1;
		let sig = all.slice(lead, lead + nd);
		const kept = sig.length;
		if (bump) sig = (BigInt(sig) + 1n).toString();
		const carry = sig.length > kept ? 1 : 0;
		return sig[0] + (sig.length > 1 ? "." + sig.slice(1) : "") + "e" + (exp + carry);
	};

	const texts: string[] = [
		"0",
		"-0",
		"0.0",
		"-0.0e10",
		"+1.5",
		".5",
		"5.",
		"-.5",
		"1E5",
		"0e999999",
		"1e-999999",
		"1e999999",
		"00000.000001e6",
		"1.7976931348623157e308",
		"1.7976931348623158e308",
		"1.7976931348623159e308",
		"4.9406564584124654e-324",
		"2.4703282292062327e-324",
		"2.4703282292062328e-324",
		"2.2250738585072011e-308",
		"2.2250738585072012e-308",
		"9007199254740993",
		"9007199254740992",
		"9007199254740995",
		"123456789012345678901234567890",
		"0.1",
		"0.3",
		"1e22",
		"1e23",
		"18446744073709551615",
		"18446744073709551616",
		"9999999999999999999",
		"10000000000000000000",
		"7.2057594037927933e16",
		"1.00000000000000011102230246251565404236316680908203125",
		"1.00000000000000011102230246251565404236316680908203124",
		"1.00000000000000011102230246251565404236316680908203126",
		"-65.613616999999977",
		"43.420273000000009",
		"0.000000000000000000000000000000000000000001234567890123456789",
	];
	for (let q = -345; q <= 325; q++) {
		texts.push("1e" + q);
		texts.push("9e" + q);
		texts.push("123456789e" + q);
	}
	for (let k = 0; k < 1500; k++) {
		const mode = k % 5;
		if (mode === 0) {
			const x = from_bits(rnd64());
			if (Number.isFinite(x)) texts.push(String(x));
		} else if (mode === 1) {
			const nd = 1 + rnd(25);
			let d = "";
			for (let i = 0; i < nd; i++) d += String(rnd(10));
			const point = rnd(nd + 1);
			let s = d.slice(0, point) + "." + d.slice(point);
			if (s === ".") s = "0";
			if (rnd(2)) s += (rnd(2) ? "e" : "E") + (rnd(3) === 0 ? "+" : "") + String(rnd(700) - 360);
			if (rnd(4) === 0) s = "-" + s;
			texts.push(s);
		} else if (mode === 2) {
			// A midpoint between adjacent doubles, and its truncations.
			let bits = rnd64() & 0x7fffffffffffffffn;
			bits = bits >> BigInt(rnd(12));
			if (((bits >> 52n) & 0x7ffn) === 0x7ffn) continue;
			let e = Number((bits >> 52n) & 0x7ffn);
			let m = bits & 0xfffffffffffffn;
			if (e === 0) e = 1;
			else m |= 1n << 52n;
			const mid = decimal_of(2n * m + 1n, 1076 - e);
			if (mid.length < 300) texts.push(mid);
			for (const nd of [16, 17, 18, 19, 20]) {
				texts.push(sci_trunc(mid, nd, false));
				texts.push(sci_trunc(mid, nd, true));
			}
		} else if (mode === 3) {
			// JSON-like coordinates (the Clinger and Eisel-Lemire fast paths).
			let f = "";
			const nf = rnd(17);
			for (let i = 0; i < nf; i++) f += String(rnd(10));
			texts.push((rnd(2) ? "-" : "") + rnd(1000) + (nf ? "." + f : ""));
		} else {
			// Subnormals and near-overflow values, written long.
			const b = rnd(2)
				? rnd64() & 0x000fffffffffffffn
				: 0x7fe0000000000000n | (rnd64() & 0x000fffffffffffffn);
			texts.push(from_bits(b).toExponential(16 + rnd(3)));
		}
	}
	const cases = texts
		.map((t) => t + " " + to_bits(parseFloat(t)).toString(16).padStart(16, "0"))
		.join("\\n");

	test("float.parse and the JSON decoder round to the nearest double", async () => {
		const input = `import System
import System::Text

mv struct R {
	var r = 0.0
}

func hex_bits = (string s, int at, out uint64) {
	var uint64 v = 0
	var i = at
	while i >= 0 && i < at + 16 && i < s.length; i += 1 {
		const c = s.at(i) as int
		var d = c - 48
		if c >= 97 {
			d = c - 87
		}
		v = (v << 4) | (d as uint64)
	}
	return v
}

pub func main = () {
	const cases = "${cases}\\n"
	var count = 0
	var bad = 0
	var start = 0
	var i = 0
	while i < cases.length; i += 1 {
		if (cases.at(i) as int) == 10 {
			const text = cases.substring(start, i - 17)
			const want = hex_bits(cases, i - 16)
			const x = float.parse(text)
			var r = R()
			json_decode_into("{\\"r\\":" + text + "}", ref r)
			if x.to_bits() != want || r.r.to_bits() != want {
				bad += 1
				Console.write_line("MISMATCH \\{text} parse=\\{x} json=\\{r.r}")
			}
			count += 1
			start = i + 1
		}
	}
	Console.write_line("bad=\\{bad} of \\{count > 4000}")
}
`;
		await build_and_check_output(input, "float_parse_nearest", "bad=0 of true\n", true, {
			audit: true,
			js: true,
		});
	});

	// Random bit patterns (all finite doubles, then ones shifted down into the
	// subnormals and small magnitudes, then ones around the fixed/exponent layout
	// boundaries) go through to_string -> parse and json_encode ->
	// json_decode_into, and must come back bit for bit. Well-known values encode
	// to their exact shortest text.
	test("float text and JSON round-trip every double bit for bit", async () => {
		const known: [string, string][] = [
			["1e-7", "1e-07"],
			["0.0000001", "1e-07"],
			["0.1234567", "0.1234567"],
			["-65.613616999999977", "-65.61361699999998"],
			["0.30000000000000004", "0.30000000000000004"],
			["5e-324", "5e-324"],
			["1.7976931348623157e308", "1.7976931348623157e+308"],
			["123456789012345678901", "1.2345678901234568e+20"],
			["9007199254740993", "9007199254740992.0"],
			["1e16", "1e+16"],
			["9999999999999998", "9999999999999998.0"],
			["0.0001", "0.0001"],
			["0.00001", "1e-05"],
			["-0", "-0.0"],
			["100", "100.0"],
			["2.5e-3", "0.0025"],
			["1e400", "null"],
		];
		const shows = known.map(([text]) => `\tshow("${text}")`).join("\n");
		const input = `import System
import System::Text

mv struct R {
	var r = 0.0
}

func show = (string text) {
	var r = R()
	json_decode_into("{\\"r\\":" + text + "}", ref r)
	Console.write_line(json_encode(ref r))
}

pub func main = () {
${shows}
	var uint64 s = 0x2545F4914F6CDD1D
	var bad = 0
	var n = 0
	while n < 40000; n += 1 {
		s = s ^ (s << 13)
		s = s ^ (s >> 7)
		s = s ^ (s << 17)
		var bits = s
		const mode = n % 4
		switch {
			case mode == 1 {
				bits = s >> 12
			}
			case mode == 2 {
				bits = s >> ((s & 63) as int)
			}
			case mode == 3 {
				bits = (0x3EE0000000000000 + (((s >> 52) & 0x7F) << 52)) | (s & 0x000FFFFFFFFFFFFF)
			}
			case _ {
			}
		}
		const x = float.from_bits(bits)
		if x - x == 0.0 {
			const text = x.to_string()
			var r = R()
			r.r = x
			const json = json_encode(ref r)
			var back = R()
			json_decode_into(json, ref back)
			if float.parse(text).to_bits() != bits || back.r.to_bits() != bits {
				bad += 1
				Console.write_line("MISMATCH \\{text} \\{json}")
			}
		}
	}
	Console.write_line("round trips bad=\\{bad}")
}
`;
		await build_and_check_output(
			input,
			"float_json_round_trip",
			known.map(([, out]) => `{"r":${out}}\n`).join("") + "round trips bad=0\n",
			true,
			{ audit: true, js: true },
		);
	});

	test("a long significand and a long exponent still cancel", async () => {
		// The exponent saturates far above any real value but on the same scale
		// as the significand's digit count, so they cancel: "1" + a million
		// zeros + "e-1000000" is 1, not inf (a 10^5 cap made it inf).
		await build_and_check_output(
			`
var sb = StringBuilder()
sb.append_string("1")
var i = 0
while i < 1000000; i += 1 {
	sb.append_string("0")
}
sb.append_string("e-1000000")
const s = sb.to_string()
Console.write_line("\\{float.parse(s)} \\{float.parse("1e400")} \\{float.parse("1e-99999999999")}")
`,
			"float_parse_long_exponent",
			"1.0 inf 0.0\n",
		);
	});
});

describe("floats", () => {
	// Floats: bit casts, switch cases, and to_string.

	const batch = output_batch("floats");

	describe("float_bits", () => {
		// to_bits / from_bits: a float's IEEE 754 bit pattern and back (binary64 for
		// float/float64, binary32 for float32), e.g. for protobuf doubles.
		describe("float bit casts", () => {
			batch.test(
				"to_bits and from_bits round-trip on every float type",
				`import System

pub func main = () {
	const one = 1.0
	Console.write_line("\\{one.to_bits()} \\{(-2.5).to_bits()} \\{float.from_bits(4607182418800017408)} \\{float.from_bits((0.1).to_bits())}")
	var x = 3.75
	const b = x.to_bits()
	Console.write_line("\\{b} \\{float.from_bits(b) == x} \\{float.from_bits(b) * 2.0}")
	const f = 1.0 as float32
	const back = float32.from_bits(1069547520)
	Console.write_line("\\{f.to_bits()} \\{back} \\{back * (2.0 as float32)} \\{(-0.15625 as float32).to_bits()}")
	const d = 2.0 as float64
	Console.write_line("\\{d.to_bits()} \\{float64.from_bits(d.to_bits())} \\{float.from_bits(9218868437227405312)}")
}
`,
				"float_bits",
				"4607182418800017408 13836183955189006336 1.0 0.1\n4615626668101337088 true 7.5\n1065353216 1.5 3.0 3189768192\n4611686018427387904 2.0 inf\n",
				{ raw: true, js: true },
			);

			batch.test(
				"float.parse reads decimal text like strtod",
				`import System

func half = (string text, out float) {
	return float.parse(text) / 2.0
}

pub func main = () {
	Console.write_line("\\{float.parse("1.5")} \\{float.parse("-0.25")} \\{float.parse("  42")} \\{float.parse("1e3")} \\{float.parse("2.5E-2")}")
	Console.write_line("\\{float.parse("3.14abc")} \\{float.parse("abc")} \\{float.parse("")} \\{float.parse("-inf")} \\{float.parse("nan")}")
	const x = 1.0 / 3.0
	Console.write_line("\\{float.parse(x.to_string()) == x} \\{half("7")} \\{float64.parse("0.1")}")
}
`,
				"float_parse",
				"1.5 -0.25 42.0 1000.0 0.025\n3.14 0.0 0.0 -inf nan\ntrue 3.5 0.1\n",
				{ raw: true, js: true },
			);
		});
	});

	describe("float_switch_case", () => {
		// Float comparisons as `switch` case conditions. A case condition is built
		// as a value (a float `<` materializes as `cset x0, mi`) and tested with
		// `cmp x0, #0; beq`. The aarch64 peephole fused that triple into `b.ne`,
		// because its inverse-condition table had no `mi`, so every `x < y` case
		// took the wrong arm. The method variant covers the same pass on struct
		// method bodies.

		const program = `import System

func classify = (float x, out int) {
	switch {
		case x < 0.5 {
			return 1
		}
		case x <= 1.5 {
			return 2
		}
		case x > 4.5 {
			return 4
		}
		case x >= 2.5 {
			return 3
		}
		case _ {
			return 0
		}
	}
}

struct Bands {
	var float low

	func band = (self, float x, out int) {
		switch {
			case x < self.low {
				return 1
			}
			case x != 2.0 {
				return 2
			}
			case _ {
				return 3
			}
		}
	}
}

pub func main = () {
	Console.write("\\{classify(0.25)} \\{classify(0.5)} \\{classify(1.5)} \\{classify(2.0)}")
	Console.write(" \\{classify(2.5)} \\{classify(4.5)} \\{classify(5.0)}")
	const b = Bands(0.5)
	Console.write_line(" \\{b.band(0.25)} \\{b.band(0.5)} \\{b.band(2.0)}")
}
`;

		batch.test(
			"float comparisons in switch cases",
			program,
			"float_switch_case",
			"1 2 2 0 3 3 4 1 2 3\n",
			{ raw: true, js: true, audit: true },
		);
	});

	describe("float_to_string", () => {
		// float.to_string renders the shortest decimal that reads back as exactly the
		// value (a Schubfach port in core/System/float.nm). Expected strings are
		// JavaScript's shortest round-trip digits in the same layout, covering the
		// exponent-form boundaries (1e-05 / 0.0001, 1e+16), subnormals (including the
		// widened search that gives 5e-324), the largest double, integers around
		// 2^53, and a power of two whose shortest form is 16 digits (the old trial
		// loop printed 17).
		const cases: [string, string][] = [
			["0x0", "0.0"],
			["0x8000000000000000", "-0.0"],
			["0x7ff0000000000000", "inf"],
			["0xfff0000000000000", "-inf"],
			["0x7ff8000000000000", "nan"],
			["0x3fb999999999999a", "0.1"],
			["0x3fd5555555555555", "0.3333333333333333"],
			["0x3ee4f8b588e368f1", "1e-05"],
			["0x3f1a36e2eb1c432d", "0.0001"],
			["0x430c6bf526340000", "1000000000000000.0"],
			["0x4341c37937e08000", "1e+16"],
			["0x4341c37937e07fff", "9999999999999998.0"],
			["0x444b1ae4d6e2ef50", "1e+21"],
			["0x44b52d02c7e14af6", "1e+23"],
			["0x1", "5e-324"],
			["0x2", "1e-323"],
			["0x10000000000000", "2.2250738585072014e-308"],
			["0x7fefffffffffffff", "1.7976931348623157e+308"],
			["0x4340000000000000", "9007199254740992.0"],
			["0x4340000000000001", "9007199254740994.0"],
			["0x60000000000000", "7.120236347223045e-307"],
			["0xc028800000000000", "-12.25"],
			["0x41b1de784a000000", "299792458.0"],
			["0x40fe240c9fbe76c9", "123456.789"],
		];

		{
			const lines = cases.map(
				([bits]) => `\tConsole.write_line(float.from_bits(${bits}).to_string())`,
			);
			const input = `import System

pub func main = () {
${lines.join("\n")}
	var sb = StringBuilder()
	sb.append(0.1)
	sb.append_char(' ')
	sb.append(float.from_bits(0x1))
	Console.write_line(sb.to_string())
}
`;
			batch.test(
				"float to_string gives the shortest round-trip decimal",
				input,
				"float_to_string_shortest",
				cases.map(([, text]) => text + "\n").join("") + "0.1 5e-324\n",
				{ raw: true, audit: true, js: true },
			);
		}
	});
});
