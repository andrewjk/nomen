import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_in_place_push_fast_reserve_enabled } from "../src/build_aarch64/build_in_place_push";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// The aarch64 in-place push of a library List / StableList runs its common
// case inline: when `length < items.cap` the slot is chunk 0's
// `items.data + length * stride` and reserve / append_slot_ptr are not
// called; otherwise they are, exactly as before. The program crosses every
// boundary the guard decides on: List growth (4, 8, 16, ...), StableList's
// first push (cap 0), the chunk-0 edge (256) and the directory chunks past
// it, a truncate back into chunk 0 (cap stays 256, so the refill takes the
// inline path again), the donor-declaration form, a field-path receiver and
// string elements.
const PROGRAM = `import System

mv struct Node {
	var kind = 1
	var int a = 0
	var int b = -1
	var int c = -1
}

struct Pt {
	var int kind
	var int a
	var int b
	var int c
}

mv struct Rec {
	mv string name
	var int n
}

mv struct Pool {
	mv nodes = StableList<Node>()

	func add = (ref self { nodes }, int k, out int) {
		self.nodes.push(Node())
		const idx = self.nodes.length - 1
		if idx >= 0 && idx < self.nodes.length {
			ref Node n = self.nodes.at(idx)
			n.a = k
		}
		return idx
	}
}

func make = (int i, out Pt) {
	return Pt(2, i, i * 2, i * 3)
}

func label = (int i, out string) {
	return "r\\{i}"
}

pub func main = () {
	var list = List<Pt>()
	var stable = StableList<Pt>()
	var names = StableList<string>()
	var recs = List<Rec>()
	var pool = Pool()
	var round = 0
	while round < 2; round += 1 {
		var i = 0
		while i < 600; i += 1 {
			list.push(make(i))
			stable.push(make(i + round))
			names.push(label(i))
			recs.push(Rec(label(i), i))
			pool.add(i)
		}
		var donor = make(7)
		stable.push(mv donor)
		var sum = 0
		var j = 0
		while j < stable.length {
			if j >= 0 && j < stable.length {
				sum += stable.at(j).a + stable.at(j).c + stable.at(j).kind
			}
			j += 1
		}
		var k = 0
		while k < list.length {
			if k >= 0 && k < list.length {
				sum += list.at(k).b
			}
			k += 1
		}
		var m = 0
		while m < names.length {
			if m >= 0 && m < names.length && m < recs.length && m < pool.nodes.length {
				sum += names.at(m).length + recs.at(m).n + pool.nodes.at(m).a + pool.nodes.at(m).b
			}
			m += 1
		}
		Console.write_line("\\{list.length} \\{stable.length} \\{names.length} \\{sum}")
		// Back into chunk 0: the refill pushes take the inline path again.
		if 100 <= stable.length {
			stable.truncate(100)
		}
		if 3 <= names.length {
			names.truncate(3)
		}
		if 10 <= pool.nodes.length {
			pool.nodes.truncate(10)
		}
		list = List<Pt>()
		recs = List<Rec>()
	}
}
`;

const EXPECTED = "600 601 600 1440520\n600 701 603 1457014\n";

test("in-place push fast reserve -- end to end", async () => {
	await build_and_check_output(PROGRAM, "in_place_push_fast_reserve", EXPECTED, true);
});

function aarch64_code(): string {
	const parsed = parse_raw(PROGRAM, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	return result.code;
}

test("in-place push fast reserve -- aarch64 guards the call with length < cap", () => {
	const code = aarch64_code();
	const fast = code.split("\n").map((l) => l.trim());
	// Each library push site: compare length against items.cap, take the
	// slot inline below it, and branch to the reserve call otherwise.
	const slow_labels = fast.filter((l) => /^\.?Lipp_slow_\d+:$/.test(l));
	expect(slow_labels.length).toBeGreaterThanOrEqual(5);
	for (const label of slow_labels) {
		const at = fast.indexOf(label);
		expect(fast.slice(at + 1, at + 8).join("\n")).toMatch(/bl _?(List|StableList)_\w+_reserve/);
	}
	// The Pt stride (four words) and the string pair.
	expect(code).toMatch(/mov x11, #32\n\s*madd x0, x9, x11, x10/);
	expect(code).toMatch(/mov x11, #16\n\s*madd x0, x9, x11, x10/);
});

test("in-place push fast reserve -- the kill switch keeps the plain calls", () => {
	set_in_place_push_fast_reserve_enabled(false);
	try {
		const code = aarch64_code();
		expect(code).not.toMatch(/Lipp_slow_/);
		expect(code).toMatch(/bl StableList_Pt_reserve/);
	} finally {
		set_in_place_push_fast_reserve_enabled(true);
	}
});
