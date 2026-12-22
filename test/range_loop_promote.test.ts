import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_list_push_enabled } from "../src/build_aarch64/asm_list_push";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("range_loop_promote");

// A range loop's counter and bound are read on every pass by the compare
// and step the loop emits itself, so on aarch64 they live in registers
// across the loop even when the body never names them and makes calls.
describe("range loop promotion", () => {
	const FILL = `
import System

func fill = (int nodes, int degree, out List<int>) {
	var list = List<int>()
	for v of 0..nodes {
		for _ of 0..degree {
			list.push(v)
		}
	}
	return list
}

pub func main = (Init init) {
	Console.write_line("\\{fill(init.argc + 2, 3).length}")
}
`;

	test("a counter and bound stay in registers around calls", () => {
		const parsed = parse_raw(FILL, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		// The push stays a call, which is what the counter has to survive.
		set_list_push_enabled(false);
		const code = build(parsed.root, { arch: "aarch64", optimize: true }).code;
		set_list_push_enabled(true);
		const start = code.indexOf("\nfill:");
		const f = code.slice(start, code.indexOf("\nret", start));
		// The inner loop is the second one; the numbers depend on the loops
		// built before it.
		const inner_id = [...f.matchAll(/\.for_(\d+)_rot:/g)][1]?.[1];
		const inner = f.slice(f.indexOf(`.for_${inner_id}_rot:`), f.indexOf(`.end_${inner_id}:`));
		expect(inner).toMatch(/bl _?List_int_push/);
		// The counter steps in a callee-saved register; no slot round trip
		// or stack push for the bound compare.
		expect(inner).toMatch(/add x\d+, x(19|2\d), #1/);
		expect(inner).not.toMatch(/str x\d+, \[sp, #-16\]!/);
		expect(inner).not.toMatch(/\[x29, #\d+\]/);
	});

	batch.test(
		"range loops with calls, continue, break and a moving bound",
		`
var items = List<int>()
var total = 0
const n = items.length + 7
for i of 0..n {
	items.push(i * 3)
	for _ of 0..i {
		items.push(1)
	}
	if i == 2 {
		continue
	}
	for k of 1..i {
		total += k
		if k > 4 {
			break
		}
	}
}
var m = 3
for j of 0..m {
	m += 1
	total += j
}
Console.write("\\{items.length} \\{total} \\{m}\\n")
`,
		"range_loop_promote_values",
		"28 37 6\n",
	);
});
