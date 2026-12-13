import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// StableList.truncate destroys the tail it drops and keeps the slabs. Plain
// elements (scalars, structs of scalars) need only their slots zeroed, which
// the aarch64 Buffer.destroy_at does with stores up to 64 bytes; owning
// elements (strings, structs with string fields) still reclaim each slot.

// Every element width the zeroing dispatch distinguishes: 1, 2, 4 and 8
// bytes, word pairs (16, 24 and 56 bytes, the JsonNode width) and memset
// (80 bytes) — truncated across the chunk-0 boundary (256 slots), refilled,
// and checked against the kept prefix. The string and owning-struct lists
// run under audit, so a skipped reclaim would show as a leak.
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
		// Fill across the chunk-0 boundary (256 slots), keep a prefix, refill.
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
}
`;

const EXPECTED = "100 100 100 110280\n180 180 180 349080\n260 260 260 710680\n";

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

test("stable list truncate -- aarch64 destroy_at zeroes small slots with stores", () => {
	const parsed = parse_raw(PROGRAM, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	for (const elem of ["uint8", "int16", "int32", "int", "P3", "P24", "P56"]) {
		const body = aarch64_function(result.code, `Buffer_${elem}_destroy_at`);
		expect(body, elem).not.toContain("bl _memset");
	}
	expect(aarch64_function(result.code, "Buffer_P72_destroy_at")).toContain("bl _memset");
});
