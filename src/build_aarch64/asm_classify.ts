import { MNEMONICS } from "./asm_ir.ts";

/**
 * What an instruction can do, by mnemonic: the one answer every assembly
 * pass shares when it decides to FORGET what it knows ("a store happened",
 * "control may leave here").
 *
 * A pass may still match a narrow pattern to choose what to rewrite — a
 * narrow candidate pattern only makes it do less. But a barrier must be
 * complete: a pass that misses a store keeps a stale fact and miscompiles.
 * Spelling that list per pass let them drift (`retaa` in one, not another;
 * `stlr` here, not there), so they come from here.
 *
 * The answers cover MNEMONICS (asm_ir.ts), which lists every instruction the
 * backend emits — the validator rejects anything else. An op this module
 * doesn't know gets the conservative answer to every question, so adding a
 * mnemonic to the table without classifying it is safe, only slower.
 */

/** Ops that write memory: plain, pair and release stores, and the atomics
 *  (an atomic read-modify-write both reads and writes). */
const WRITES = new Set(["str", "stur", "strb", "strh", "stp", "stlr", "ldaddal", "swpal"]);

/** Ops that read memory. */
const READS = new Set([
	"ldr",
	"ldur",
	"ldrb",
	"ldrh",
	"ldrsb",
	"ldrsh",
	"ldrsw",
	"ldp",
	"ldar",
	"ldaddal",
	"swpal",
]);

/** Calls: control comes back, but the callee may read or write any memory
 *  and clobbers the caller-saved registers. */
const CALLS = new Set(["bl", "blr", "svc"]);

/** Conditional branches: execution may continue on the next line or jump. */
const COND_BRANCHES = new Set(["cbz", "cbnz", "tbz", "tbnz"]);

/** Ops that leave the straight line for good: control never falls through. */
const UNCONDITIONAL = new Set(["b", "br", "ret", "retaa", "retab", "eret", "brk", "hlt"]);

/** `bne`, `beq`, … — the dotless spelling of `b.ne` that raw assembly
 *  blocks use (the assembler accepts both). */
function dotless_cond_branch(op: string): boolean {
	return op.length === 3 && op[0] === "b" && `b.${op.slice(1)}` in MNEMONICS;
}

function known(op: string): boolean {
	return op in MNEMONICS || UNCONDITIONAL.has(op) || dotless_cond_branch(op);
}

/** Whether a trimmed line is an assembler directive (`.p2align 2`). The labels
 *  the compiler makes start with a dot too (`.for_2_rot:`), and a scan that
 *  takes one for a directive walks into or out of a loop. */
export function is_directive(line: string): boolean {
	return line[0] === "." && !/^[\w.$]+:/.test(line);
}

/** Whether `op` may write memory (a call may: the callee can). */
export function may_write_memory(op: string): boolean {
	return !known(op) || WRITES.has(op) || CALLS.has(op);
}

/** Whether `op` may read memory (a call may: the callee can). */
export function may_read_memory(op: string): boolean {
	return !known(op) || READS.has(op) || CALLS.has(op);
}

/** Whether `op` is a call (control returns after it). */
export function is_call(op: string): boolean {
	return !known(op) || CALLS.has(op);
}

/** Whether `op` is a conditional branch (`b.cond`, `bcond`, cbz/cbnz/tbz/tbnz). */
export function is_conditional_branch(op: string): boolean {
	if (COND_BRANCHES.has(op) || dotless_cond_branch(op)) return true;
	const sig = MNEMONICS[op];
	return !!sig?.readsFlags && op.startsWith("b") && sig.shapes.every((s) => s[0] === "l");
}

/** Whether control never falls through `op` to the next line. */
export function is_unconditional_exit(op: string): boolean {
	return !known(op) || UNCONDITIONAL.has(op);
}

/**
 * Whether `op` ends a straight-line stretch: anything that may transfer
 * control — a branch of either kind, a call or a return. Straight-line
 * analyses forget everything here (or, at a conditional branch, whatever the
 * taken path may need).
 */
export function ends_straight_line(op: string): boolean {
	return is_unconditional_exit(op) || is_call(op) || is_conditional_branch(op);
}

/** The mnemonic at the start of an instruction line (comments and leading
 *  whitespace ignored), or null for a label, directive or blank line. */
export function line_op(line: string): string | null {
	const t = line.trimStart();
	const m = /^([a-z][a-z0-9]*(?:\.[a-z]+)?)(?=\s|$)/.exec(t);
	return m ? m[1] : null;
}

/** `ends_straight_line` for a whole line; false for a label, directive,
 *  comment or blank line. */
export function line_ends_straight_line(line: string): boolean {
	const op = line_op(line);
	return op !== null && ends_straight_line(op);
}

/** A label where a panic waits (asm_cold_panics.ts): after the `ret`, but
 *  still the same function's code. */
export function is_panic_stub(line: string): boolean {
	return line.startsWith(".Lpanic_");
}

/** A branch to one: taken, it never comes back. */
export function is_panic_branch(line: string): boolean {
	return /^b\.\w+ \.Lpanic_/.test(line);
}
