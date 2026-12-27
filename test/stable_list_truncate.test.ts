import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// StableList.truncate destroys the tail it drops and keeps the slabs. Plain
// elements (scalars, structs of scalars — `T_IS_PLAIN`) need only their slots
// zeroed, which truncate does a chunk at a time (zero_tail → Buffer.zero_range,
// one memset per chunk); owning elements (strings, structs with string
// fields) still destroy each slot, which the aarch64 Buffer.destroy_at zeroes
// with stores up to 64 bytes.

// Scalars of 1, 2, 4 and 8 bytes, plain structs of several widths, strings
// and an owning struct — truncated within a chunk and across chunk edges,
// refilled, and checked against the kept prefix; then
// a longer list cut to nothing (no-op, inside the last chunk, to a chunk's
// edge, to empty). The string and owning-struct lists run under audit,
// so a skipped reclaim would show as a leak.
const PROGRAM = `import System

struct P12 {
	var int32 a
	var int32 b
	var int32 c
}

struct P24 {
	var int a
	var int b
	var int c
}

struct P56 {
	var int a
	var int b
	var int c
	var int d
	var int e
	var int f
	var int g
}

struct P72 {
	var int a
	var int b
	var int c
	var int d
	var int e
	var int f
	var int g
	var int h
	var int i
}

struct P3 {
	var uint8 a
	var uint8 b
	var uint8 c
}

mv struct Named {
	mv string name
	var int n
}

pub func main = () {
	var names = StableList<string>()
	var nameds = StableList<Named>()
	var bytes = StableList<uint8>()
	var shorts = StableList<int16>()
	var words = StableList<int32>()
	var ints = StableList<int>()
	var p3s = StableList<P3>()
	var p12s = StableList<P12>()
	var p24s = StableList<P24>()
	var p56s = StableList<P56>()
	var p72s = StableList<P72>()
	var round = 0
	while round < 3; round += 1 {
		// Fill several chunks, keep a prefix, refill.
		const count = 300 + round * 7
		var i = bytes.length
		while i < count; i += 1 {
			bytes.push((i % 200) as uint8)
			shorts.push((i * 3) as int16)
			words.push((i * 5) as int32)
			ints.push(i * 7)
			p3s.push(P3((i % 100) as uint8, 1, 2))
			p12s.push(P12(i as int32, (i + 1) as int32, (i + 2) as int32))
			p24s.push(P24(i, i + 1, i + 2))
			p56s.push(P56(i, i, i, i, i, i, i + 1))
			p72s.push(P72(i, i, i, i, i, i, i, i, i + 1))
			names.push("n\\{i}")
			nameds.push(Named("m\\{i}", i))
		}
		const keep = 100 + round * 80
		if keep >= 0 && keep <= bytes.length {
			bytes.truncate(keep)
		}
		if keep >= 0 && keep <= shorts.length {
			shorts.truncate(keep)
		}
		if keep >= 0 && keep <= words.length {
			words.truncate(keep)
		}
		if keep >= 0 && keep <= ints.length {
			ints.truncate(keep)
		}
		if keep >= 0 && keep <= p3s.length {
			p3s.truncate(keep)
		}
		if keep >= 0 && keep <= p12s.length {
			p12s.truncate(keep)
		}
		if keep >= 0 && keep <= p24s.length {
			p24s.truncate(keep)
		}
		if keep >= 0 && keep <= p56s.length {
			p56s.truncate(keep)
		}
		if keep >= 0 && keep <= names.length {
			names.truncate(keep)
		}
		if keep >= 0 && keep <= nameds.length {
			nameds.truncate(keep)
		}
		if keep >= 0 && keep <= p72s.length {
			p72s.truncate(keep)
		}
		var sum = 0
		var j = 0
		while j < keep; j += 1 {
			if j >= 0 && j < bytes.length && j < shorts.length && j < words.length && j < ints.length {
				sum += bytes.at(j) as int + shorts.at(j) as int + words.at(j) as int + ints.at(j)
			}
			if j >= 0 && j < p3s.length && j < p12s.length && j < p24s.length {
				sum += p3s.at(j).a as int + p3s.at(j).c as int + p12s.at(j).c as int + p24s.at(j).c
			}
			if j >= 0 && j < p56s.length && j < p72s.length {
				sum += p56s.at(j).g + p72s.at(j).i
			}
			if j >= 0 && j < names.length && j < nameds.length {
				sum += names.at(j).length + nameds.at(j).name.length + nameds.at(j).n
			}
		}
		Console.write_line("\\{keep} \\{bytes.length} \\{p72s.length} \\{sum}")
	}

	// Several chunks (700 slots): a truncate that drops nothing, one inside
	// the last chunk, one to a chunk's edge, a refill, and a truncate to empty.
	var big = StableList<int>()
	var k = 0
	while k < 700; k += 1 {
		big.push(k * 3)
	}
	for cut of [700, 600, 256, 256, 0] {
		if cut >= 0 && cut <= big.length {
			big.truncate(cut)
		}
		var total = 0
		for v of big {
			total += v
		}
		Console.write_line("\\{cut} \\{big.length} \\{total}")
		if cut == 256 {
			var r = big.length
			while r < 700; r += 1 {
				big.push(r * 5)
			}
		}
	}
	var t = 0
	while t < 10; t += 1 {
		big.push(t + 1)
	}
	var tail = 0
	for v of big {
		tail += v
	}
	Console.write_line("\\{big.length} \\{tail}")
}
`;

const EXPECTED =
	"100 100 100 110280\n180 180 180 349080\n260 260 260 710680\n" +
	"700 700 733950\n600 600 539100\n256 256 97920\n256 256 97920\n0 0 0\n10 55\n";

function aarch64_function(code: string, label: string): string[] {
	const lines = code.split("\n").map((l) => l.trim());
	const start = lines.indexOf(`${label}:`);
	expect(start).toBeGreaterThanOrEqual(0);
	let end = start + 1;
	while (end < lines.length && !lines[end].startsWith(".p2align")) end++;
	return lines.slice(start, end);
}

test("stable list truncate -- end to end", async () => {
	await build_and_check_output(PROGRAM, "stable_list_truncate_widths", EXPECTED, true);
});

// Buffer.destroy_at on value-struct slots of each zeroing width — Map.remove
// reclaims the removed value's slot (and the in-place path the displaced one).
const MAP_PROGRAM = `import System

struct P12 {
	var int32 a
	var int32 b
	var int32 c
}

struct P24 {
	var int a
	var int b
	var int c
}

struct P56 {
	var int a
	var int b
	var int c
	var int d
	var int e
	var int f
	var int g
}

struct P72 {
	var int a
	var int b
	var int c
	var int d
	var int e
	var int f
	var int g
	var int h
	var int i
}

pub func main = () {
	var m12 = Map<int, P12>()
	var m24 = Map<int, P24>()
	var m56 = Map<int, P56>()
	var m72 = Map<int, P72>()
	var round = 0
	while round < 2; round += 1 {
		var i = 0
		while i < 40; i += 1 {
			m12.set(i, P12(i as int32, 1, (i + round) as int32))
			m24.set(i, P24(i, 1, i + round))
			m56.set(i, P56(i, 0, 0, 0, 0, 0, i + round))
			m72.set(i, P72(i, 0, 0, 0, 0, 0, 0, 0, i + round))
		}
		i = 0
		while i < 40; i += 3 {
			m12.remove(i)
			m24.remove(i)
			m56.remove(i)
			m72.remove(i)
		}
		var sum = 0
		i = 0
		while i < 40; i += 1 {
			sum += m12.get_or(i, P12(0, 0, 0)).c as int + m24.get_or(i, P24(0, 0, 0)).c
			sum += m56.get_or(i, P56(0, 0, 0, 0, 0, 0, 0)).g
			sum += m72.get_or(i, P72(0, 0, 0, 0, 0, 0, 0, 0, 0)).i
		}
		Console.write_line("\\{m12.length} \\{m72.length} \\{sum}")
	}
}
`;

const MAP_EXPECTED = "26 26 2028\n26 26 2132\n";

test("stable list truncate -- map destroy_at widths end to end", async () => {
	await build_and_check_output(MAP_PROGRAM, "buffer_destroy_at_widths", MAP_EXPECTED, true);
});

test("stable list truncate -- aarch64 destroy_at zeroes small slots with stores", () => {
	const parsed = parse_raw(MAP_PROGRAM, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	for (const elem of ["P12", "P24", "P56"]) {
		const body = aarch64_function(result.code, `Buffer_${elem}_destroy_at`);
		expect(body, elem).not.toContain("bl _memset");
	}
	// Bigger ones clear in place too (asm_inline_copies.ts).
	const body = aarch64_function(result.code, "Buffer_P72_destroy_at");
	expect(body).not.toContain("bl _memset");
	expect(body).toContain("stp q16, q16, [x0, #32]");
});

/** The body of `StableList_<elem>_truncate` — the asm label's lines, or the
 *  C definition up to its closing brace. */
function truncate_body(code: string, arch: "aarch64" | "c", elem: string): string {
	if (arch === "aarch64") return aarch64_function(code, `StableList_${elem}_truncate`).join("\n");
	const start = code.indexOf(`void StableList_${elem}_truncate(`);
	expect(start, elem).toBeGreaterThanOrEqual(0);
	return code.slice(start, code.indexOf("\n}\n", start));
}

test("stable list truncate -- plain elements zero a range, owning ones destroy per slot", () => {
	for (const arch of ["aarch64", "c"] as const) {
		const parsed = parse_raw(PROGRAM, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch, optimize: true });
		expect(result.errors ?? []).toEqual([]);
		for (const elem of ["uint8", "int16", "int32", "int", "P3", "P12", "P24", "P56", "P72"]) {
			const body = truncate_body(result.code, arch, elem);
			expect(body, `${arch} ${elem}`).toContain(`StableList_${elem}_zero_tail`);
			expect(body, `${arch} ${elem}`).not.toContain("destroy_at");
		}
		// Strings and structs that own a string reclaim slot by slot.
		for (const elem of ["string", "Named"]) {
			const body = truncate_body(result.code, arch, elem);
			expect(body, `${arch} ${elem}`).not.toContain("zero_tail");
			expect(body, `${arch} ${elem}`).toContain(`Buffer_${elem}_destroy_at`);
		}
	}
});
