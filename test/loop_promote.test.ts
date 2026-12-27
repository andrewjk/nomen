import { describe, expect, test } from "vite-plus/test";

import {
	loop_slot_promotion_enabled,
	promote_loop_slots,
	promote_loop_slots_late_lines,
	set_loop_slot_promotion_enabled,
} from "../src/build_aarch64/asm_loop_promote.ts";
import { validate_asm } from "../src/build_aarch64/lift_asm.ts";
import { output_batch } from "./output_batch";

const batch = output_batch("loop_promote");

/**
 * Loop-carried slot promotion (ASM_PLAN_4 item 2, tranche 2): an
 * innermost call-free loop's read+write frame slot (the carry the
 * allocator cannot hold — live into the header, low raw reads,
 * function-wide pool exhaustion) is renamed into a caller-saved scratch
 * register for the whole cycle, syncing at the entry and the exits, and
 * the flag-form carry increment `cset xT, cc … add xA, xA, xT … mov xH,
 * xA` collapses to `cinc xH, xH, cc`.
 */

function promote(asm: string[]): string[] {
	const out = promote_loop_slots(asm.join("\n"));
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

const CARRY_LOOP = [
	"div_to:",
	"stp x29, x30, [sp, #-16]!",
	".while_24:",
	"cmp x28, x23",
	"b.ge .end_while_24",
	"ldr x0, [x29, #288]",
	"adds x12, x15, x0",
	"str x14, [x29, #288]",
	"cset x0, hs",
	"ldr x1, [x29, #288]",
	"add x1, x1, x0",
	"str x1, [x29, #288]",
	".while_update_24:",
	"add x28, x28, #1",
	"b .while_24",
	".end_while_24:",
	"ldr x2, [x29, #288]",
	"ret",
];

test("carry slot renames into x16 with entry load and exit sync", () => {
	const out = promote(CARRY_LOOP);
	// Entry load before the header (fall-through only).
	expect(out).toContain("ldr x16, [x29, #288]");
	// Every cycle access is a register mv now.
	expect(
		out.filter(
			(l) => l.includes("[x29, #288]") && !l.startsWith("ldr x16") && !l.startsWith("str x16"),
		).length,
	).toBe(1);
	// The remaining slot access is the post-loop read, after the sync.
	const sync_at = out.indexOf("str x16, [x29, #288]");
	const post_at = out.indexOf("ldr x2, [x29, #288]");
	expect(sync_at).toBeGreaterThan(-1);
	expect(post_at).toBeGreaterThan(sync_at);
	// The carry increment collapsed.
	expect(out).toContain("cinc x16, x16, hs");
	expect(out).not.toContain("cset x0, hs");
});

test("a register the loop only names as wN is not free", () => {
	const loop = CARRY_LOOP.flatMap((l) => (l === "cset x0, hs" ? [l, "mov w5, w16"] : [l]));
	const out = promote(loop);
	expect(out).toContain("mov w5, w16");
	expect(out).toContain("ldr x17, [x29, #288]");
	expect(out).not.toContain("ldr x16, [x29, #288]");
});

test("cycles without exit targets are left alone", () => {
	const out = promote([
		"_f:",
		".while_0:",
		"ldr x3, [x29, #264]",
		"add x10, x26, x3",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	expect(out).toContain("ldr x3, [x29, #264]");
	expect(out).not.toContain("x16");
});

test("read-only slot renames into x17 with an entry load and NO sync", () => {
	// The ASM_PLAN_6 tranche-1 shape: the hoisted invariant index base
	// (`_vn` temp) reads its slot every iteration but never writes it —
	// the entry load makes x17 the live copy and memory stays
	// authoritative outside (no exit sync needed). The write-slot carry
	// takes x16 (and its sync) first.
	const out = promote([
		"f:",
		".while_0:",
		"cmp x28, x23",
		"b.ge .end_while_0",
		"ldr x10, [x29, #528]",
		"add x10, x10, x28",
		"str x12, [x10]",
		"ldr x1, [x29, #320]",
		"adds x12, x13, x1",
		"cset x0, hs",
		"add x1, x1, x0",
		"str x1, [x29, #320]",
		".while_update_0:",
		"add x28, x28, #1",
		"b .while_0",
		".end_while_0:",
		"ldr x2, [x29, #320]",
		"ret",
	]);
	// The base renamed to x17: entry load, register reads, no sync.
	expect(out).toContain("ldr x17, [x29, #528]");
	expect(out).toContain("mov x10, x17");
	expect(out).not.toContain("str x17, [x29, #528]");
	// The carry keeps the write-slot behavior: x16 with an exit sync.
	expect(out).toContain("ldr x16, [x29, #320]");
	expect(out).toContain("str x16, [x29, #320]");
});

test("an address escape disqualifies the slot", () => {
	const out = promote([
		"_f:",
		"add x9, x29, #288",
		".while_0:",
		"ldr x0, [x29, #288]",
		"str x1, [x29, #288]",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	// The slot is reachable through the register — no promotion.
	expect(out).toContain("ldr x0, [x29, #288]");
});

test("a dead address computation is no escape", () => {
	// The compound-assignment shape after forwarding: `add x1, x29, #N`
	// whose register the very next load overwrites.
	const out = promote([
		"_f:",
		"stp x29, x30, [sp, #-16]!",
		".while_0:",
		"mov x1, x27",
		"cmp x1, x26",
		"b.ge .end_while_0",
		"add x1, x29, #288",
		"ldr x1, [x29, #288]",
		"sub x0, x1, #1",
		"add x1, x29, #288",
		"str x0, [x29, #288]",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	expect(out).toContain("ldr x16, [x29, #288]");
});

const BUSY_LOOP = (after: string[]) => [
	"_f:",
	"stp x29, x30, [sp, #-16]!",
	"mov x15, #3",
	".while_0:",
	"cmp x27, x26",
	"b.ge .end_while_0",
	"ldr x16, [x9, x27, lsl #3]",
	"ldr x17, [x9, x26, lsl #3]",
	"str x17, [x9, x27, lsl #3]",
	"ldr x1, [x29, #288]",
	"sub x0, x1, #1",
	"str x0, [x29, #288]",
	"b .while_0",
	".end_while_0:",
	...after,
	"ret",
];

test("a busy x16/x17 pair borrows a caller-saved register dead at the header", () => {
	const out = promote(BUSY_LOOP(["ldr x2, [x29, #288]"]));
	expect(out).toContain("ldr x15, [x29, #288]");
	expect(out).toContain("str x15, [x29, #288]");
});

test("a caller-saved register live through the loop is not borrowed", () => {
	const out = promote(BUSY_LOOP(["mov x0, x15"]));
	expect(out).not.toContain("ldr x15, [x29, #288]");
	expect(out).toContain("ldr x14, [x29, #288]");
});

test("a call inside the cycle blocks promotion", () => {
	const out = promote([
		"_f:",
		".while_0:",
		"bl _helper",
		"ldr x0, [x29, #288]",
		"str x1, [x29, #288]",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	expect(out).toContain("ldr x0, [x29, #288]");
	expect(out).not.toContain("ldr x16");
});

test("sub-width accesses disqualify the slot", () => {
	const out = promote([
		"_f:",
		"strb w5, [x29, #288]",
		".while_0:",
		"ldr x0, [x29, #288]",
		"str x1, [x29, #288]",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	expect(out).toContain("ldr x0, [x29, #288]");
});

test("kill-switch restores the text byte-identically", () => {
	const asm = CARRY_LOOP.join("\n");
	const saved = loop_slot_promotion_enabled();
	set_loop_slot_promotion_enabled(false);
	try {
		expect(promote_loop_slots(asm)).toBe(asm);
	} finally {
		set_loop_slot_promotion_enabled(saved);
	}
});

// 200 limbs of 9s + one wrap: the carry propagates through every
// iteration of the promoted loop.
batch.test(
	"behavioral: BigInt-style carry loop prints exact results on both backends",
	`
import System

pub func main = () {
	var buf = Buffer<uint64>()
	buf.alloc_int(8)
	buf.store_int(0, -1)
	var carry = 0
	var i = 0
	while i < 6; i += 1 {
		const uint64 v = buf.load_int(i) as uint64
		const uint64 sum = v + (1 as uint64)
		if sum < v {
			carry += 1
		}
		buf.store_int(i, sum as int)
	}
	Console.write("\\{carry} \\{buf.load_int(1)}")
}
`,
	"loop_promote_carry",
	"1 1",
	{ raw: true },
);

test("derivation pair hoists into a promotion register", () => {
	// The ASM_PLAN_6 tranche-2 shape: the Buffer receiver derivation
	// (`add x9, x22, #24 / ldr x9, [x9, #8]`) recomputes digits.data
	// every iteration. In a call-free cycle the field cannot change
	// (ensure/grow are calls), so the pair hoists into the leftover
	// promotion register and every pointer use renames.
	const out = promote([
		"f:",
		".while_0:",
		"cmp x28, x23",
		"b.ge .end_while_0",
		"add x9, x22, #24",
		"ldr x9, [x9, #8]",
		"ldr x0, [x9, x28, lsl #3]",
		"mov x11, x9",
		"str x12, [x9, x10, lsl #3]",
		".while_update_0:",
		"add x28, x28, #1",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	// The pair is gone from the cycle; the entry recomputes into x16.
	expect(out.join("\n")).toContain("add x16, x22, #24\nldr x16, [x16, #8]");
	expect(out.filter((l) => l.includes("add x9, x22")).length).toBe(0);
	// The pointer uses renamed.
	expect(out).toContain("ldr x0, [x16, x28, lsl #3]");
	expect(out).toContain("mov x11, x16");
	expect(out).toContain("str x12, [x16, x10, lsl #3]");
});

test("a second definition of the derivation target refuses the hoist", () => {
	const out = promote([
		"f:",
		".while_0:",
		"cmp x28, x23",
		"b.ge .end_while_0",
		"add x9, x22, #24",
		"ldr x9, [x9, #8]",
		"mov x9, x20",
		"ldr x0, [x9, x28, lsl #3]",
		".while_update_0:",
		"add x28, x28, #1",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	// x9 has another definition — the pair is not the sole def.
	expect(out).toContain("add x9, x22, #24");
});

test("a write to the source struct field refuses the derivation hoist", () => {
	const out = promote([
		"f:",
		".while_0:",
		"cmp x28, x23",
		"b.ge .end_while_0",
		"add x9, x22, #24",
		"ldr x9, [x9, #8]",
		"str x5, [x22, #24]",
		"ldr x0, [x9, x28, lsl #3]",
		".while_update_0:",
		"add x28, x28, #1",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	// The digits.data field is rewritten in the cycle — the value is not
	// invariant.
	expect(out).toContain("add x9, x22, #24");
});

test("a frame-derived pair (mutable slot) refuses the hoist", () => {
	// The for-of materialisation reads the CURRENT ELEMENT POINTER from a
	// frame slot and dereferences it — the slot advances per iteration,
	// so the pair is not invariant (the arrays.test.ts receipt: summing
	// `p.y` froze on the first element).
	const out = promote([
		"f:",
		".for_0:",
		"ldr x0, [x29, #16]",
		"str x0, [sp, #-16]!",
		"ldr x0, [x29, #0]",
		"ldr x0, [x0]",
		"ldr x1, [sp], #16",
		"cmp x1, x0",
		"bge .end_0",
		"add x16, x29, #24",
		"ldr x16, [x16, #16]",
		"ldr x3, [x16, #8]",
		"add x23, x23, x3",
		"add x0, x29, #24",
		"str x3, [x0, #8]",
		".for_inc_0:",
		"ldr x0, [x29, #16]",
		"add x0, x0, #1",
		"str x0, [x29, #16]",
		"b .for_0",
		".end_0:",
		"ret",
	]);
	// The frame-derived pair stays per-iteration.
	expect(out.filter((l) => l.includes("add x16, x29, #24")).length).toBe(1);
	expect(out).toContain("ldr x3, [x16, #8]");
});

test("a carry never read after the loop needs no sync store", () => {
	const out = promote(BUSY_LOOP([]));
	expect(out).toContain("ldr x15, [x29, #288]");
	expect(out).not.toContain("str x15, [x29, #288]");
});

const BREAK_LOOP = [
	"_f:",
	"stp x29, x30, [sp, #-16]!",
	".while_0:",
	"ldr x0, [x29, #16]",
	"add x0, x0, #1",
	"str x0, [x29, #16]",
	"cmp x0, #5",
	"b.ne .Lskip_0",
	"b .Lbreak_0",
	".Lskip_0:",
	"cmp x0, #100",
	"b.ge .end_while_0",
	"b .while_0",
	".end_while_0:",
	"ldr x1, [x29, #16]",
	"b .Ljoin_0",
	".Lbreak_0:",
	"ldr x1, [x29, #16]",
	".Ljoin_0:",
	"ret",
];

test("an unconditional break out of the loop gets its own sync store", () => {
	const out = promote(BREAK_LOOP);
	expect(out).toContain("ldr x16, [x29, #16]");
	const syncs = out.filter((l) => l === "str x16, [x29, #16]").length;
	expect(syncs).toBe(2);
	// Each post-loop read follows a sync on its own path.
	expect(out.indexOf("str x16, [x29, #16]")).toBeLessThan(out.indexOf("ldr x1, [x29, #16]"));
	expect(out[out.indexOf(".Lbreak_0:") + 1]).toBe("str x16, [x29, #16]");
});

test("an exit label reached by fall-through from outside keeps the slot in memory", () => {
	const out = promote([
		"_f:",
		"stp x29, x30, [sp, #-16]!",
		".while_0:",
		"ldr x0, [x29, #16]",
		"add x0, x0, #1",
		"str x0, [x29, #16]",
		"cmp x0, #5",
		"b.ne .Lskip_0",
		"b .Lbreak_0",
		".Lskip_0:",
		"cmp x0, #100",
		"b.ge .end_while_0",
		"b .while_0",
		".end_while_0:",
		"mov x3, #0",
		".Lbreak_0:",
		"ldr x1, [x29, #16]",
		"ret",
	]);
	// `.Lbreak_0` is also reached from `.end_while_0` by fall-through — a
	// sync there is fine, but a path into it that skipped the loop would
	// not be; the fall-through predecessor isn't proven, so no promotion.
	expect(out).toContain("ldr x0, [x29, #16]");
	expect(out).not.toContain("x16");
});

test("a jump from outside into the loop body refuses promotion", () => {
	const out = promote([
		"_f:",
		"stp x29, x30, [sp, #-16]!",
		"cbz x3, .Lmid_0",
		".while_0:",
		"ldr x0, [x29, #16]",
		"add x0, x0, #1",
		"str x0, [x29, #16]",
		".Lmid_0:",
		"ldr x0, [x29, #16]",
		"cmp x0, #100",
		"b.ge .end_while_0",
		"b .while_0",
		".end_while_0:",
		"ldr x1, [x29, #16]",
		"ret",
	]);
	expect(out).not.toContain("x16");
});

// A read-only slot the loop scans through (the string pointer of a
// fat-string parameter) — `ldp` reads it around calls outside the loop.
function scan_loop(inner: string[]): string[] {
	return [
		"_f:",
		"ldp x0, x1, [x29, #0]",
		".while_0:",
		"cmp x24, x25",
		"b.ge .end_while_0",
		"ldr x0, [x29, #0]",
		"ldrb w0, [x0, x24]",
		...inner,
		"cmp x0, #57",
		"b.gt .end_while_0",
		"add x24, x24, #1",
		"b .while_0",
		".end_while_0:",
		"ret",
	];
}

test("a read-only slot promotes despite an ldp read outside the loop", () => {
	const out = promote(scan_loop([]));
	expect(out).toContain("ldr x16, [x29, #0]");
	expect(out).toContain("mov x0, x16");
});

test("an in-loop write overlapping a read-only slot refuses it", () => {
	expect(promote(scan_loop(["strb w3, [x29, #4]"]))).toContain("ldr x0, [x29, #0]");
	expect(promote(scan_loop(["str x3, [sp, #8]"]))).toContain("ldr x0, [x29, #0]");
});

test("an in-loop sub-width read of a shape-dirty slot refuses it", () => {
	expect(promote(scan_loop(["ldr w3, [x29, #0]"]))).toContain("ldr x0, [x29, #0]");
});

test("another function's access shapes do not disqualify a slot", () => {
	const out = promote([
		"_g:",
		"strb w5, [x29, #288]",
		"ret",
		".p2align 2",
		"_f:",
		".while_0:",
		"cmp x28, x23",
		"b.ge .end_while_0",
		"ldr x0, [x29, #288]",
		"add x0, x0, #1",
		"str x0, [x29, #288]",
		"add x28, x28, #1",
		"b .while_0",
		".end_while_0:",
		"ret",
	]);
	expect(out).toContain("ldr x16, [x29, #288]");
	// The other function keeps its own access.
	expect(out).toContain("strb w5, [x29, #288]");
});

// ---- int32 slots (str w / ldrsw x / ldr w) ----

/** An int32 carry (slot 96) and an int32 read-only divisor (slot 16)
 *  inside a call-free cycle, with `extra` lines before the loop. */
function word_loop(extra: string[], after: string[] = ["ldrsw x2, [x29, #96]"]): string[] {
	return [
		"_f:",
		"str w1, [x29, #16]",
		"str wzr, [x29, #96]",
		...extra,
		".while_0:",
		"cmp x28, x23",
		"b.ge .end_while_0",
		"ldrsw x0, [x29, #96]",
		"ldrsw x2, [x29, #16]",
		"sdiv x3, x0, x2",
		"add x0, x0, x3",
		"str w0, [x29, #96]",
		"ldr w4, [x29, #96]",
		"add x28, x28, #1",
		"b .while_0",
		".end_while_0:",
		...after,
		"ret",
	];
}

test("an int32 carry and an int32 read-only slot live in registers", () => {
	const out = promote(word_loop([]));
	// Entry loads sign-extend like the slot's ldrsw reads.
	expect(out).toContain("ldrsw x16, [x29, #96]");
	expect(out).toContain("ldrsw x17, [x29, #16]");
	// Loads read the register with the load's own extension; the store
	// keeps the sign-extended word.
	expect(out).toContain("mov x0, x16");
	expect(out).toContain("mov x2, x17");
	expect(out).toContain("sxtw x16, w0");
	expect(out).toContain("mov w4, w16");
	// The carry is read after the loop: one 4-byte sync store at the exit;
	// the read-only slot needs none.
	expect(out.filter((l) => l === "str w16, [x29, #96]").length).toBe(1);
	expect(out.indexOf("str w16, [x29, #96]")).toBeLessThan(out.indexOf("ldrsw x2, [x29, #96]"));
	expect(out).not.toContain("str w17, [x29, #16]");
});

test("an int32 carry never read after the loop needs no sync", () => {
	const out = promote(word_loop([], []));
	expect(out).toContain("sxtw x16, w0");
	expect(out.some((l) => l.startsWith("str w16"))).toBe(false);
});

test("an int32 store of wzr in the loop becomes a zero move", () => {
	const lines = word_loop([]);
	lines.splice(lines.indexOf("ldr w4, [x29, #96]"), 0, "str wzr, [x29, #96]");
	const out = promote(lines);
	expect(out).toContain("mov x16, #0");
});

test("an overlapping access anywhere in the function keeps the int32 carry in memory", () => {
	for (const extra of [
		"str x5, [x29, #96]", // 64-bit over the word
		"ldr x5, [x29, #92]", // straddles its low half
		"strb w5, [x29, #97]", // a byte inside it
		"ldrsh x5, [x29, #96]", // another width at the offset
		"add x5, x29, #96", // an address escape
		"str x5, [x29, x6]", // an unknown frame offset
	]) {
		const out = promote(word_loop([extra, "mov x6, x5"]));
		expect(out).toContain("str w0, [x29, #96]");
		// The read-only divisor is unaffected by the carry's history.
		expect(out.some((l) => /^ldrsw x\d+, \[x29, #16\]$/.test(l))).toBe(true);
	}
});

test("a resolved large-frame shim access is placed by its staged offset", () => {
	// asm_large_frame's `mov x17, #N` + `[x29, x17]`: a far slot does not
	// touch the carry, a staged offset that overlaps it does.
	const far = promote(word_loop(["mov x17, #8192", "str x5, [x29, x17]"]));
	expect(far).toContain("sxtw x16, w0");
	const near = promote(word_loop(["mov x17, #96", "str x5, [x29, x17]"]));
	expect(near).toContain("str w0, [x29, #96]");
	const pair = promote(word_loop(["mov x17, #88", "add x17, x29, x17", "ldp x5, x6, [x17]"]));
	expect(pair).toContain("sxtw x16, w0");
	const unknown = promote(word_loop(["add x17, x29, x6", "ldp x5, x6, [x17]"]));
	expect(unknown).toContain("str w0, [x29, #96]");
});

test("a staged offset survives an unrelated instruction between the move and the access", () => {
	// Large-frame emits `mov x17, #N` before an access, but an unrelated
	// store can be scheduled between the staging move and the use.
	const far = promote(word_loop(["mov x17, #8192", "str xzr, [x29, #128]", "str x5, [x29, x17]"]));
	expect(far).toContain("sxtw x16, w0");
	const near = promote(word_loop(["mov x17, #96", "str xzr, [x29, #128]", "str x5, [x29, x17]"]));
	expect(near).toContain("str w0, [x29, #96]");
	// A redefinition of x17 between the staging move and the use ends the
	// search; so does a label or branch.
	const clobbered = promote(
		word_loop(["mov x17, #8192", "add x17, x17, #8", "str x5, [x29, x17]"]),
	);
	expect(clobbered).toContain("str w0, [x29, #96]");
	const branched = promote(
		word_loop(["mov x17, #8192", "b .skip", ".skip:", "str x5, [x29, x17]"]),
	);
	// The label breaks the scan for the slot fixed after it; no promotion.
	expect(branched).toContain("str w0, [x29, #96]");
});

test("an in-loop write over an int32 read-only slot keeps it in memory", () => {
	const lines = word_loop([]);
	lines.splice(lines.indexOf("ldr w4, [x29, #96]"), 0, "strh w3, [x29, #18]");
	const out = promote(lines);
	expect(out).toContain("ldrsw x2, [x29, #16]");
});

test("an in-loop access of another width at an int32 slot refuses it", () => {
	const lines = word_loop([]);
	lines.splice(lines.indexOf("ldr w4, [x29, #96]"), 0, "ldr x7, [x29, #96]");
	const out = promote(lines);
	expect(out).toContain("str w0, [x29, #96]");
});

test("behavioral: int32 locals and temps in loops print the same on both backends", async () => {
	const { default: build_and_check_output } = await import("./build_and_check_output");
	await build_and_check_output(
		`
// int32/int16 locals, argument temps and a divisor read in call-free loops,
// with the carries read after the loop (and after a break).
func kernel = (int32 u, int n, out string) {
	if u == 0 || n < 0 || n > 64 {
		return "bad"
	}
	var int32[64] a
	var int32 acc = 0
	var int16 small = -7
	for i of 0..64 {
		if i >= n {
			break
		}
		for j of 0..50 {
			a.set(i, a.at(i) - (j as int32) % u)
			acc = acc + u
		}
		small = small - 1
	}
	var int32 hits = 0
	for i of 0..64 {
		if i >= n || a.at(i) < -1000 {
			break
		}
		hits = hits + 1
	}
	return "\\{a.at(0)} \\{acc} \\{small} \\{hits}"
}

Console.write_line("\\{kernel(7, 10)} \\{kernel(-3, 64)} \\{kernel(0, 1)} \\{kernel(5, 0)}")
`,
		"loop_promote_int32",
		"-147 3500 -17 10 -49 -9600 -71 64 bad 0 0 -7 0\n",
	);
});

function promote_late(asm: string[]): string[] {
	const out = promote_loop_slots_late_lines(asm).join("\n");
	expect(validate_asm(out)).toEqual([]);
	return out.split("\n").filter((l) => l.trim() !== "");
}

/** nsieve's crossing-off loop after the address fold: the local Buffer
 *  lives at [x29, #8] (traits, data, cap) and its address escapes to the
 *  alloc and destroy calls. `body` replaces the guarded store. */
function sieve_loop(before: string[], body: string[]): string[] {
	return [
		"nsieve:",
		"stp x29, x30, [sp, #-16]!",
		"mov x29, sp",
		"add x0, x29, #8",
		"bl Buffer_alloc",
		...before,
		".while_50:",
		"cmp x24, x25",
		"b.ge .end_while_50",
		"ldr x0, [x29, #24]",
		"cmp x24, x0",
		"b.hs end_211",
		"mov x2, #1",
		...body,
		"end_211:",
		".while_update_50:",
		"add x24, x24, x23",
		"b .while_50",
		".end_while_50:",
		"add x0, x29, #8",
		"bl Buffer_destroy",
		"ldp x29, x30, [sp], #16",
		"ret",
	];
}

const SIEVE_STORE = ["ldr x0, [x29, #16]", "strb w2, [x0, x24]"];

test("late round: an escaped local Buffer's cap and data hoist out of a store loop", () => {
	const out = promote_late(sieve_loop([], SIEVE_STORE));
	// Both fields load once before the header and never inside the loop.
	expect(out).toContain("ldr x16, [x29, #24]");
	expect(out).toContain("ldr x17, [x29, #16]");
	expect(out.indexOf("ldr x16, [x29, #24]")).toBeLessThan(out.indexOf(".while_50:"));
	expect(out).toContain("mov x0, x16");
	expect(out).toContain("mov x0, x17");
	// Read-only: memory stays authoritative, no sync stores.
	expect(out.some((l) => /^str x1[67], /.test(l))).toBe(false);
});

test("late round: a store through a register live into the loop refuses", () => {
	// x19 may hold the Buffer's own address (an inlined `ref self`).
	const out = promote_late(sieve_loop([], ["strb w2, [x19, x24]"]));
	expect(out).toContain("ldr x0, [x29, #24]");
});

test("late round: a store through a pointer reloaded from a frame-address slot refuses", () => {
	const out = promote_late(
		sieve_loop(
			["add x9, x29, #8", "str x9, [x29, #48]"],
			["ldr x0, [x29, #48]", "str x2, [x0, #16]"],
		),
	);
	expect(out).toContain("ldr x0, [x29, #24]");
});

test("late round: an in-loop frame store over a read slot refuses it", () => {
	const out = promote_late(sieve_loop([], [...SIEVE_STORE, "stp x2, x2, [x29, #16]"]));
	expect(out).toContain("ldr x0, [x29, #24]");
});

test("late round: write carries stay with the early round", () => {
	expect(promote_late(CARRY_LOOP)).toEqual(CARRY_LOOP);
});

describe("loop_accumulator_writeback", () => {
	// A loop accumulator promoted into a register outside the destination-hint
	// pools (`x8` here) lost its write-back on aarch64 when its RHS was too big
	// for the int-tree fast path: the unset hint read as "consumed", so the new
	// total stayed in x0 and `f` returned the initial 0. The calls go through a
	// function value so `f` runs as a real call instead of being inlined.
	batch.test(
		"a promoted loop accumulator keeps its write-back",
		`import System

func f = (int base, int off, out int) {
	var int total = 0
	var int i = 0
	while i < 4 {
		total = total + (base + off + i) + (base + off + i + 1)
		i += 1
	}
	return total
}

func g = (out int) {
	var int total = 0
	var int i = 0
	while i < 5 {
		total = total + (i + 1) + (i + 2)
		i += 1
	}
	return total
}

pub func main = () {
	const ff = f
	const gg = g
	Console.write_line("\\{ff(1, 0)} \\{gg()}")
}
`,
		"loop_accumulator_writeback",
		"24 35\n",
		{ raw: true, js: true },
	);
});

describe("loop_exit_in_value_branch", () => {
	// JS compiles a value if/match/switch to an IIFE, so a `break` or `continue`
	// in one of its arms couldn't reach the loop: as the arm's last statement it
	// was skipped ("skipping unavailable feature: expression break"), elsewhere it
	// was a syntax error. It now throws a sentinel the loop body catches.
	batch.test(
		"break and continue leave a loop from inside a value branch",
		`import System

func first_neg = (int[] xs, out int) {
	var found = -1
	for x of xs {
		const v = if x < 0 {
			found = x
			break
		} else {
			let x * 2
		}
		Console.write("\\{v} ")
	}
	return found
}

func skip_odd = (out int) {
	var total = 0
	for i of 0 .. 10 {
		const v = match i % 2 {
			case 1 {
				continue
			}
			case _ -> i
		}
		total += v
	}
	return total
}

func while_update = (out int) {
	var i = 0
	var hits = 0
	while i < 10; i += 1 {
		const v = switch {
			case i == 3 {
				continue
			}
			case i == 7 {
				break
			}
			case _ -> i
		}
		hits += v
	}
	return hits
}

func nested = (out int) {
	var count = 0
	for a of 0 .. 3 {
		for b of 0 .. 5 {
			const v = switch {
				case b == 2 {
					const w = if a == 1 {
						break
					} else {
						let 100
					}
					let w
				}
				case _ -> b
			}
			count += v
		}
	}
	return count
}

pub func main = () {
	Console.write_line("| \\{first_neg([3, 4, -5, 6])}")
	Console.write_line("\\{skip_odd()} \\{while_update()} \\{nested()}")
}
`,
		"loop_exit_in_value_branch",
		"6 8 | -5\n20 18 217\n",
		{ raw: true, js: true },
	);
});
