import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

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
