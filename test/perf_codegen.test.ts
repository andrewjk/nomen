import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { set_prune_functions_enabled } from "../src/build_aarch64/asm_prune_functions";
import { set_prune_c_functions_enabled } from "../src/build_c/prune_c_functions";
import parse_with_imports from "./parse_with_imports";

// These inspect functions the test programs never call.
beforeAll(() => {
	set_prune_functions_enabled(false);
	set_prune_c_functions_enabled(false);
});
afterAll(() => {
	set_prune_functions_enabled(true);
	set_prune_c_functions_enabled(true);
});

// Codegen shape tests for the PERF.md Part 2 fixes, on the aarch64 backend:
//  - the monomorphized element-width dispatch (`cmp xN, #8 / b.gt …` chains
//    against a constant `mov xN, #T_SIZE`) is folded at substitution time,
//  - `Buffer.load` / `Buffer.store` are `inline` (raw-only bodies take
//    the naked-inline path, so no call frames in the accessor chain),
//  - `Map`/`Set` bucket indexing uses a power-of-two mask, not sdiv/msub.

function build_aarch64(source: string): string {
	const parsed = parse_with_imports(source, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	return build(parsed.root, { arch: "aarch64", audit: false }).code;
}

describe("element-width dispatch folding", () => {
	test("Buffer load/store dispatch is folded for int elements", () => {
		const code = build_aarch64(`
var List<int> list = List<int>()
list.push(1)
list.push(2)
var int sum = 0
var int j = 0
while j < list.length {
	sum = sum + list.at(j)
	j = j + 1
}
Console.write("\\{sum}\\n")
`);
		// The dispatch head compares the constant width against 8 to pick
		// the copy path; for T_SIZE == 8 it must be gone everywhere.
		expect(code).not.toContain("cmp x3, #8\n");
		// The stride multiply folds to a shift for power-of-two sizes.
		expect(code).toContain("lsl x1, x1, #3\n");
	});

	test("folded dispatch still works for struct elements (copy path)", () => {
		// A wide struct element takes the memcpy path; T_SIZE (24) is not a
		// power of two so the multiply stays, but the branch chain must
		// resolve to the copy path.
		const code = build_aarch64(`
struct Pt {
	var int x
	var int y
}
var List<Pt> pts = List<Pt>()
pts.push(Pt(1, 2))
pts.push(Pt(3, 4))
var int j = 0
var int last_y = 0
while j < pts.length {
	last_y = pts.at(j).y
	j = j + 1
}
Console.write("\\{last_y}\\n")
`);
		expect(code).not.toContain("cmp x3, #8\n");
		expect(code).toContain("_memcpy");
	});
});

describe("inlined buffer accessors", () => {
	test("load and store are naked-inlined (no calls remain)", () => {
		const code = build_aarch64(`
var List<int> list = List<int>()
list.push(7)
list.push(9)
var int j = 0
var int v = 0
while j < list.length {
	v = list.at(j)
	j = j + 1
}
Console.write("\\{v}\\n")
`);
		expect(code).not.toContain("bl Buffer_int_load\n");
		expect(code).not.toContain("bl Buffer_int_store\n");
	});
});

describe("local Buffer fields in a store loop", () => {
	test("nsieve's crossing-off loop keeps cap and data in registers", () => {
		// The Buffer's address escapes (alloc and destroy take it), and the
		// inlined accessors read its fields through that address — the
		// late loop-promotion round still hoists both loads, because the
		// loop's only store goes through the heap data pointer.
		const code = build_aarch64(`
func sieve = (int n) {
	var flags = Buffer<uint8>()
	flags.alloc(n)
	var count = 0
	var i = 2
	while i < n; i += 1 {
		if i >= 0 && i < flags.cap && flags.load_u8(i) == 0 {
			count += 1
			var j = i * 2
			while j < n; j += i {
				if j >= 0 && j < flags.cap {
					flags.store_u8(j, 1)
				}
			}
		}
	}
	Console.write("\\{count}\\n")
}
sieve(100)
`);
		const all = code.split("\n").map((l) => l.trim());
		// The un-pruned library bodies hold byte stores of their own.
		const lines = all.slice(all.indexOf("main_sieve:"));
		expect(lines.length).toBeLessThan(all.length);
		const store = lines.findIndex((l) => /^strb w\d+, \[x\d+, x\d+\]$/.test(l));
		expect(store).toBeGreaterThan(0);
		// The rotated loop around the store: its conditional back-edge
		// targets a label above the store.
		let head = -1;
		let back = -1;
		for (let k = store + 1; k < lines.length && head < 0; k++) {
			const m = /^b\.\w+ (\S+)$/.exec(lines[k]);
			if (!m) continue;
			const at = lines.lastIndexOf(`${m[1]}:`, store);
			if (at >= 0) {
				head = at;
				back = k;
			}
		}
		expect(head).toBeGreaterThan(0);
		const body = lines.slice(head, back + 1);
		expect(body.filter((l) => /^ldr x\d+, \[x29, #\d+\]$/.test(l))).toEqual([]);
	});
});

describe("map mask indexing", () => {
	test("find_slot uses a mask, not division", () => {
		const code = build_aarch64(`
var Map<int, int> m = Map<int, int>()
m.set(1, 10)
m.set(2, 20)
Console.write("\\{m.get(2)}\\n")
`);
		// Scope the check to find_slot itself: the program's interpolation
		// now routes through the hand-rolled int formatter, whose itoa
		// legitimately uses udiv/msub — the bucket index must not.
		const find_slot = asm_function_body(code, "Map_int_int_find_slot:");
		expect(find_slot).not.toContain("sdiv");
		expect(find_slot).not.toContain("msub");
		expect(find_slot).not.toContain("udiv");
	});

	test("map with string keys also avoids sdiv", () => {
		const code = build_aarch64(`
var Map<string, int> m = Map<string, int>()
m.set("a", 1)
m.set("b", 2)
Console.write("\\{m.get("b")}\\n")
`);
		// Scope the check to find_slot: the library's integer division
		// functions (`int_div`/`uint_div`) legitimately emit sdiv — they ARE
		// division — now that the divisor contract lives on their
		// declarations. The bucket index must not.
		const find_slot = asm_function_body(code, "Map_string_int_find_slot:");
		expect(find_slot).not.toContain("sdiv");
	});
});

// Slice a top-level asm function body: from its label to the function
// separator (.p2align) that follows every `ret`.
function asm_function_body(code: string, label: string): string {
	const start = code.indexOf(`\n${label}\n`);
	expect(start, `label ${label} not found`).toBeGreaterThanOrEqual(0);
	const body = code.slice(start + 1);
	const end = body.indexOf("\n.p2align");
	return end === -1 ? body : body.slice(0, end);
}

describe("value-struct list elements are flat storage (PERF.md Part 5)", () => {
	// The PERF.md Part 5 idiom (`var op = Op(); op.kind = 0; ops.push(mv op)`)
	// cost one malloc/free per element when Op was a class. The fix the
	// follow-up called for — value-struct `List<T>` element support — makes
	// the natural encoding the fast one: elements live in a slab sized in
	// multiples of T_SIZE, grown by amortized realloc, stored/loaded by the
	// naked-inlined size-aware primitives, and freed once at scope exit.
	const IDIOM = `
struct Op {
	var int kind = 0
	var int line = 0
}
var List<Op> ops = List<Op>()
var int line = 0
while line < 50 {
	var op = Op()
	op.kind = line
	op.line = line
	ops.push(mv op)
	line += 1
}
var int sink = 0
for i of 0 .. ops.length {
	var Op probe = ops.at(i)
	sink += probe.kind + probe.line
}
sink += ops.length
`;

	test("aarch64: push is slab-grow + inline memcpy, no per-element malloc/free", () => {
		const code = build_aarch64(IDIOM);
		const push = asm_function_body(code, "_List_Op_push:");
		// The only allocation is amortized slab growth, and the element store
		// is the naked-inlined memcpy path. Growth sits behind List.reserve
		// (the reserve/store split — the compiler's in-place push
		// reserves before constructing the element): push calls it, and the
		// doubling fast path plus the cold realloc live in reserve's body.
		expect(push).not.toContain("bl _malloc");
		// (A first grow of an empty slab is one calloc — still slab growth,
		// not a per-element allocation; later grows realloc.)
		expect(push).not.toContain("bl _nomen_free");
		expect(push).not.toContain("bl Buffer_Op_grow");
		expect(push).not.toContain("bl _List_Op_reserve");
		// realloc is a pass-through foreign func, called directly (the
		// empty-string runtime's `_nomen_realloc` wraps `_realloc`).
		expect(push).toContain("bl _nomen_realloc");
		expect(push).toContain("bl _memcpy");
		const reserve = asm_function_body(code, "_List_Op_reserve:");
		expect(reserve).not.toContain("bl _malloc");
		expect(reserve).not.toContain("bl _nomen_free");
		expect(reserve).toContain("bl _nomen_realloc");
		// The construct/mutate/push loop in main must not allocate either.
		const main = asm_function_body(code, "_main:");
		expect(main).not.toContain("bl _malloc");
		expect(main).not.toContain("bl _nomen_free");
		// Scope exit drops the slab with a single destroy (one free of the
		// backing allocation, not one per element).
		expect(main).toContain("bl Buffer_Op_destroy");
	});

	test("c: push and main contain no per-element malloc/free", () => {
		const parsed = parse_with_imports(IDIOM, { skip_dead_library: false });
		expect(parsed.errors).toEqual([]);
		const code = build(parsed.root, { arch: "c", audit: false }).code;
		const push_start = code.indexOf("void List_Op_push(");
		expect(push_start).toBeGreaterThanOrEqual(0);
		const push = code.slice(push_start, code.indexOf("List_Op_pop", push_start));
		expect(push).not.toContain("malloc(");
		expect(push).not.toContain("free(");
		expect(push).toContain("Buffer_Op_grow(");
		const main_start = code.indexOf("int main()");
		expect(main_start).toBeGreaterThanOrEqual(0);
		// main's closing brace is the first `}` line after the Auto-free
		// marker (nested blocks close before it; only destroy + return follow).
		const auto_free = code.indexOf("// Auto-free", main_start);
		expect(auto_free).toBeGreaterThanOrEqual(0);
		const main_end = code.indexOf("\n}\n", auto_free);
		const main = code.slice(main_start, main_end);
		expect(main).not.toContain("malloc(");
		expect(main).not.toContain("calloc(");
		expect(main).not.toContain("free(");
		expect(main).toContain("Buffer_Op_destroy(&ops.items)");
	});
});
