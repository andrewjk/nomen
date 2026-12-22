import { afterEach, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_unread_stores_enabled } from "../src/build_aarch64/asm_unread_stores";
import {
	allocate_stack_space,
	large_frame_layout_enabled,
	set_large_frame_layout_enabled,
	share_scalar_reserve,
} from "../src/build_aarch64/utils/stack_var";
import type BuildStatus from "../src/build_c/BuildStatus";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

/**
 * Large-frame layout: a big stack block reserves a scalar region BELOW
 * itself, so the small slots allocated after it keep `[x29, #imm]`
 * addressing (and the slot passes that refuse the large-frame shims).
 */

function frame(): BuildStatus {
	return { stack_size: 0, stack_offsets: new Map() } as unknown as BuildStatus;
}

afterEach(() => set_large_frame_layout_enabled(true));

describe("allocate_stack_space scalar reserve", () => {
	test("small slots after a large block land below it", () => {
		const s = frame();
		expect(allocate_stack_space(s, 8)).toBe(0);
		const big = allocate_stack_space(s, 40008, 4);
		expect(big).toBe(1024 + 16);
		expect(allocate_stack_space(s, 8)).toBe(16);
		expect(allocate_stack_space(s, 4, 4)).toBe(24);
		expect(allocate_stack_space(s, 16, 16)).toBe(32);
		expect(allocate_stack_space(s, 1, 1)).toBe(48);
		expect(allocate_stack_space(s, 8)).toBe(56);
		// Mid-size blocks are not reserve material: they bump after the array.
		expect(allocate_stack_space(s, 64)).toBe(big + 40008);
	});

	test("an exhausted reserve falls back to the bump for good", () => {
		const s = frame();
		const big = allocate_stack_space(s, 4096, 8);
		expect(big).toBe(1024);
		for (let k = 0; k < 128; k++) expect(allocate_stack_space(s, 8)).toBe(k * 8);
		const end = big + 4096;
		expect(allocate_stack_space(s, 8)).toBe(end);
		// Even a slot that would still fit a gap stays on the bump now.
		expect(allocate_stack_space(s, 1, 1)).toBe(end + 8);
	});

	test("the kill switch keeps pure bump order", () => {
		set_large_frame_layout_enabled(false);
		expect(large_frame_layout_enabled()).toBe(false);
		const s = frame();
		expect(allocate_stack_space(s, 8)).toBe(0);
		expect(allocate_stack_space(s, 4096)).toBe(8);
		expect(allocate_stack_space(s, 8)).toBe(4104);
	});

	test("a fresh frame map never draws from another frame's reserve", () => {
		const s = frame();
		allocate_stack_space(s, 4096);
		const outer_map = s.stack_offsets;
		const outer_size = s.stack_size;
		// A nested function build: fresh map, bump restarts at 0.
		s.stack_offsets = new Map();
		s.stack_size = 0;
		expect(allocate_stack_space(s, 8)).toBe(0);
		expect(allocate_stack_space(s, 8)).toBe(8);
		s.stack_offsets = outer_map;
		s.stack_size = outer_size;
		expect(allocate_stack_space(s, 8)).toBe(0);
	});

	test("a scope frame's map copy shares the reserve both ways", () => {
		const s = frame();
		const outer = s.stack_offsets!;
		// Reserve created inside a scope frame...
		const inner = new Map(outer);
		share_scalar_reserve(outer, inner);
		s.stack_offsets = inner;
		allocate_stack_space(s, 4096);
		expect(allocate_stack_space(s, 8)).toBe(0);
		// ...reaches the enclosing map on exit.
		share_scalar_reserve(inner, outer);
		s.stack_offsets = outer;
		expect(allocate_stack_space(s, 8)).toBe(8);
		const again = new Map(outer);
		share_scalar_reserve(outer, again);
		s.stack_offsets = again;
		expect(allocate_stack_space(s, 8)).toBe(16);
	});
});

const SOURCE = `
// A big table declared first: the scalars after it still get small offsets.
func sieve = (int n, out int) {
	if n < 2 || n > 5000 {
		return -1
	}
	var bool[5000] composite
	var count = 0
	for i of 2..n {
		if !composite.at_or(i, true) {
			count += 1
			var j = i * i
			while j < n {
				if j >= 0 && j < 5000 {
					composite.set(j, true)
				}
				j += i
			}
		}
	}
	return count
}

// The array lives in a nested block; sub-word and string scalars follow it.
func mixed = (int32 seed, out string) {
	var total = 0
	if seed > 0 {
		var int32[1000] buf
		for i of 0..1000 {
			buf.set(i, (i as int32) * seed)
		}
		var int16 small = 3
		var flag = false
		for i of 0..1000 {
			total += buf.at(i) as int
			if buf.at(i) % 7 == 0 {
				flag = !flag
			}
		}
		var label = "even"
		if flag {
			label = "odd"
		}
		small += 4
		return "\\{total} \\{small} \\{label}"
	}
	return "none"
}

// Two large blocks: the second bumps after the first, the scalars stay low.
func two = (int n, out int) {
	var int[400] a
	var int[400] b
	var sum = 0
	for i of 0..400 {
		a.set(i, i)
		b.set(i, 400 - i)
	}
	for i of 0..400 {
		sum += a.at(i) * b.at(i) + n
	}
	return sum
}

// The loops benchmark's kernel: loop counters and argument temps in frame slots.
func kernel = (int32 u, int r, out int32) {
	if u == 0 || r < 0 || r >= 3000 {
		return -1
	}
	var int32[3000] a
	for i of 0..3000 {
		for j of 0..40 {
			a.set(i, a.at(i) + (j as int32) % u)
		}
		a.set(i, a.at(i) + r as int32)
	}
	return a.at(r)
}

var int[600] grid
var acc = 0
for i of 0..600 {
	grid.set(i, i * 2)
}
var int32 k = 5
var b = true
for i of 0..600 {
	acc += grid.at(i) % (k as int)
	b = !b
}
Console.write_line("\\{sieve(100)} \\{sieve(5000)} \\{sieve(1)} \\{mixed(3)} \\{mixed(0)} \\{two(1)} \\{kernel(7, 11)} \\{kernel(0, 1)} \\{acc} \\{b}")
`;

describe("large frames keep scalar slots addressable (aarch64)", () => {
	/** The largest `[x29, #k]` memory offset in function `name` — past
	 *  4095 the access needs asm_large_frame's x16/x17 shim. */
	function max_slot(name: string): number {
		const parsed = parse_raw(`import System\n${SOURCE}`, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "aarch64" }).code;
		const start = code.indexOf(`\n${name}:\n`);
		expect(start).toBeGreaterThanOrEqual(0);
		// To the next function: copied epilogues put a `ret` mid-body.
		const next = code.indexOf("\n.p2align", start + 1);
		const body = code.slice(start, next < 0 ? code.length : next);
		let max = 0;
		for (const m of body.matchAll(/\[x29, #(\d+)\]/g)) max = Math.max(max, Number(m[1]));
		return max;
	}

	test("scalars declared after a large array keep small frame offsets", () => {
		for (const name of ["sieve", "kernel"]) expect(max_slot(name)).toBeLessThan(4096);
	});

	test("without the reserve the kernel's loop slots sit past the array", () => {
		set_large_frame_layout_enabled(false);
		// Nothing reads the slots back, so their stores would be dropped.
		set_unread_stores_enabled(false);
		try {
			expect(max_slot("kernel")).toBeGreaterThan(12000);
		} finally {
			set_unread_stores_enabled(true);
		}
	});

	test("programs with large arrays run the same on both backends", async () => {
		await build_and_check_output(
			SOURCE,
			"frame_scalar_reserve",
			"25 669 -1 1498500 7 odd none 10667000 126 -1 1200 true\n",
		);
	});
});
