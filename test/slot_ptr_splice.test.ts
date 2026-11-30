import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

// The element-borrow slot accessors (`Buffer.slot_ptr`,
// `StableList.slot_ptr_tail`) are raw-asm-only methods. The auto-inliner
// now admits a raw-only body that makes no call and touches no frame or
// callee-saved register besides x19 (scan_inline_candidates.ts,
// is_spliceable_raw_body), and a `ptr T` return is an address in x0, not a
// struct sret — so `StableList.slot_ptr` (which calls both) splices too.
// The standalone symbols stay: in-place stores still `bl` them by name.

test("JsonTree node accessors splice their slot pointers", () => {
	const parsed = parse_with_imports(
		`
var tree = JsonTree()
const r = Json.parse("{ \\"a\\": [1, 2, 3] }", ref tree)
Console.write("\\{r}")
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const result = build(parsed.root, { arch: "aarch64", optimize: true });
	expect(result.errors ?? []).toEqual([]);
	expect(result.code).not.toContain("bl StableList_JsonNode_slot_ptr");
	expect(result.code).not.toContain("bl Buffer_JsonNode_slot_ptr");
	expect(result.code).not.toContain("bl StableList_JsonNode_slot_ptr_tail");
});

test("behavioral: borrows past the first slab write through (both backends)", async () => {
	// 600 elements: the first 256 live in the items buffer, the rest in
	// directory chunks (slot_ptr_tail's sdiv/msub arithmetic).
	const input = `
struct Cell {
	var int value
	var int hits
}

var cells = StableList<Cell>()
var i = 0
while i < 600; i += 1 {
	cells.push(Cell(i, 0))
}
var k = 0
while k < 1800; k += 1 {
	const j = (k * 7) % 600
	if j >= 0 && j < cells.length {
		ref c = cells.at(j)
		c.hits += 1
		c.value += j
	}
}
var total = 0
var hits = 0
var last = 0
var mid = 0
for m of 0 .. cells.length {
	ref c = cells.at(m)
	total += c.value
	hits += c.hits
	if m == 599 {
		last = c.value
	}
	if m == 300 {
		mid = c.hits
	}
}
Console.write("\\{total} \\{hits} \\{last} \\{mid}")
`;
	await build_and_check_output(input, "slot_ptr_splice", "718800 1800 2396 3");
});
