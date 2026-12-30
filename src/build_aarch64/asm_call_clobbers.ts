import { analyze_cfg } from "./asm_cycle_dead_moves.ts";
import {
	function_end,
	function_entries,
	function_names,
	is_entry_label,
} from "./asm_function_extent.ts";
import { defs_mask, mask_or, new_mask, type RegMask } from "./asm_liveness.ts";
import { type CalleeClobbers, free_saved_registers } from "./asm_save_free_regs.ts";

/**
 * Values stay in scratch registers across calls to small functions.
 *
 * A value live across a call sits in x19–x28, which the function must save
 * on entry and restore on every return, because a callee may overwrite any
 * scratch register. Most small ones don't: string equality touches a few.
 * When the callee is in the same program, what it overwrites is known:
 *
 *     has:                                has:
 *     str x23, [sp, #-16]!                mov x13, x2
 *     mov x23, x2                         …
 *     …                              →    bl string_eq     // leaves x13 alone
 *     bl string_eq                        …
 *     …
 *     ldr x23, [sp], #16
 *
 * Works callees first, so what a function overwrites is final when its
 * callers are looked at (asm_save_free_regs.ts does the renaming).
 *
 * A function whose only calls sit in a frame of their own off the usual path
 * (asm_call_frame.ts: `memcmp` for long strings) counts as overwriting what
 * the rest of it does. Whatever its callers come to rely on, it saves around
 * those calls:
 *
 *     stp x29, x30, [sp, #-16]!           stp x29, x30, [sp, #-32]!
 *     mov x29, sp                    →    mov x29, sp
 *     bl _memcmp                          stp x13, x14, [sp, #16]
 *     ldp x29, x30, [sp], #16             bl _memcmp
 *                                         ldp x13, x14, [sp, #16]
 *                                         ldp x29, x30, [sp], #32
 *
 * Soundness:
 * - Only a program built whole (build.ts): a call reaches the body in this
 *   text and no other build's version of it.
 * - A callee is known when its whole body parses, and it makes no indirect
 *   call or system call, jumps nowhere but its own labels, and calls (or ends
 *   in a jump to) only known functions. Recursion is not known, nor is a
 *   weak function, which another object may replace.
 * - It runs last: other passes take a call to overwrite every scratch
 *   register, and could drop a value kept across one, or a reload of it.
 *
 * Kill-switch: `set_call_clobbers_enabled(false)`.
 */

let call_clobbers_on = true;

export function call_clobbers_enabled(): boolean {
	return call_clobbers_on;
}

export function set_call_clobbers_enabled(enabled: boolean): void {
	call_clobbers_on = enabled;
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const LDP_FRAME = "ldp x29, x30, [sp], #16";
const LABEL_RE = /^([\w.$]+):$/;
const ALIAS_RE = /^([\w.$]+) = ([\w.$]+)$/;

interface Callee {
	/** The registers it may overwrite, or null when unknown. */
	mask: RegMask | null;
	/** Its isolated frame, [push, pop], and what callers rely on through it. */
	frame?: [number, number];
	relied: Set<string>;
	/** The functions it calls: a register its callers rely on, they must
	 *  leave alone too. */
	calls: Set<Callee>;
}

/** call_clobbers over lines: returns `input` itself when nothing changed. */
export function call_clobbers_lines(input: string[]): string[] {
	if (!call_clobbers_on) return input;
	const framed = function_entries(input);
	if (framed.length === 0) return input;
	const lines = input.slice();
	const names = function_names(lines);
	const labels = new Map<string, number>();
	const aliases = new Map<string, string>();
	const weak = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t.startsWith(".weak")) weak.add(t.split(/\s+/)[1]);
		else if (t.endsWith(":")) {
			const m = LABEL_RE.exec(t);
			if (m && names.has(m[1]) && is_entry_label(lines, i)) labels.set(m[1], i);
		} else if (t.includes(" = ")) {
			const m = ALIAS_RE.exec(t);
			if (m) aliases.set(m[1], m[2]);
		}
	}
	// The linker may take another object's copy of a weak function.
	for (const name of weak) labels.delete(name);
	/** The frame push that opens the function labelled at `label`, or -1. */
	const push_after = new Map<number, number>();
	for (const e of framed) {
		let q = e - 1;
		while (q >= 0 && !LABEL_RE.test(lines[q].trim())) q--;
		if (q >= 0) push_after.set(q, e);
	}

	const known = new Map<string, Callee>();
	const UNKNOWN: Callee = { mask: null, relied: new Set(), calls: new Set() };
	let changed = false;

	const visit = (symbol: string): Callee => {
		const name = labels.has(symbol) ? symbol : (aliases.get(symbol) ?? symbol);
		const done = known.get(name);
		if (done) return done;
		const start = labels.get(name);
		if (start === undefined) return UNKNOWN;
		known.set(name, UNKNOWN); // while it is worked on: recursion
		const end = function_end(lines, start, names);
		for (let i = start + 1; i < end; i++) {
			const m = /^bl? ([\w.$]+)$/.exec(lines[i].trim());
			if (m && m[1] !== name && names.has(m[1])) visit(m[1]);
		}
		const push = push_after.get(start);
		if (push !== undefined && push < end) {
			const callees: CalleeClobbers = {
				of: (callee_name) => visit(callee_name).mask,
				rely: (callee_name, reg) => rely(visit(callee_name), reg),
			};
			if (free_saved_registers(lines, push, end, callees)) changed = true;
		}
		const callee = describe(lines, start, end, visit);
		known.set(name, callee);
		return callee;
	};
	for (const name of labels.keys()) visit(name);
	if (!changed) return input;
	for (const callee of known.values()) {
		if (callee.frame && callee.relied.size > 0) protect(lines, callee.frame, callee.relied);
	}
	return lines;
}

function rely(callee: Callee, reg: string): void {
	if (callee.relied.has(reg)) return;
	callee.relied.add(reg);
	for (const c of callee.calls) rely(c, reg);
}

/** What the function in [start, end) overwrites. */
function describe(
	lines: string[],
	start: number,
	end: number,
	visit: (name: string) => Callee,
): Callee {
	const unknown: Callee = { mask: null, relied: new Set(), calls: new Set() };
	// A rewritten function holds several instructions in one entry.
	const chunk = lines.slice(start, end).flatMap((l) => (l.includes("\n") ? l.split("\n") : [l]));
	const a = analyze_cfg(chunk.join("\n"));
	if (!a || a.lines.length !== chunk.length) return unknown;
	const own = new Set<string>();
	for (const l of chunk) {
		const m = LABEL_RE.exec(l.trim());
		if (m) own.add(m[1]);
	}
	const last = a.parsed.findLast((p) => p !== null);
	if (!last || (last.op !== "ret" && last.op !== "b")) return unknown;
	const frame = chunk.length === end - start ? isolated_frame(chunk) : undefined;
	const calls = new Set<Callee>();
	const mask = new_mask();
	for (let i = 0; i < chunk.length; i++) {
		if (a.kind[i] !== "instr") continue;
		const p = a.parsed[i];
		if (!p || p.op === "blr" || p.op === "br" || p.op === "svc") return unknown;
		const target = p.operands.at(-1);
		const label = target?.kind === "label" ? target.name : "";
		const jump = p.op === "b" && !own.has(label);
		if (p.op === "bl" || jump) {
			if (frame && i > frame[0] && i < frame[1]) continue;
			const callee = visit(label);
			if (!callee.mask) return unknown;
			mask_or(mask, callee.mask);
			calls.add(callee);
			continue;
		}
		// Any other branch out of the function.
		if (/^(?:b\.|cbn?z$|tbn?z$)/.test(p.op) && !own.has(label)) return unknown;
		mask_or(mask, defs_mask(p));
	}
	return {
		mask,
		frame: frame && [start + frame[0], start + frame[1]],
		relied: new Set(),
		calls,
	};
}

/** The one frame of a function that has none on entry (asm_call_frame.ts), as
 *  [push, pop] line indexes: straight-line code that doesn't name sp or x29. */
function isolated_frame(chunk: string[]): [number, number] | undefined {
	const push = chunk.findIndex((l) => l.trim() === STP_FRAME);
	if (push < 0) return undefined;
	let before = push - 1;
	while (before >= 0 && chunk[before].trim() === "") before--;
	// The entry's own push, or one a label leads straight into.
	if (before < 0 || !/^(?:mov|add|sub|ldr|ldp) /.test(chunk[before].trim())) return undefined;
	for (let i = 0; i < push; i++) if (/\bsp\b/.test(chunk[i])) return undefined;
	let i = push + 1;
	if (chunk[i]?.trim() !== "mov x29, sp") return undefined;
	for (i++; i < chunk.length; i++) {
		const t = chunk[i].trim();
		if (t === LDP_FRAME) break;
		if (t.endsWith(":") || /^(?:b|b\..*|cbn?z|tbn?z|ret|br|blr|svc)\b/.test(t)) return undefined;
		if (/\b(?:sp|[xw]29)\b/.test(t)) return undefined;
	}
	if (i >= chunk.length) return undefined;
	for (let k = i + 1; k < chunk.length; k++) if (/\bsp\b/.test(chunk[k])) return undefined;
	return [push, i];
}

/** Save `regs` in the isolated frame around its calls. */
function protect(lines: string[], [push, pop]: [number, number], regs: Set<string>): void {
	const list = [...regs].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
	const size = 16 + 16 * Math.ceil(list.length / 2);
	const saves: string[] = [];
	const loads: string[] = [];
	for (let k = 0; k < list.length; k += 2) {
		const slot = `[sp, #${16 + 8 * k}]`;
		const pair = list.slice(k, k + 2);
		const [store, load] = pair.length === 2 ? ["stp", "ldp"] : ["str", "ldr"];
		saves.push(`${store} ${pair.join(", ")}, ${slot}`);
		loads.push(`${load} ${pair.join(", ")}, ${slot}`);
	}
	lines[push] = `stp x29, x30, [sp, #-${size}]!`;
	lines[push + 1] = ["mov x29, sp", ...saves].join("\n");
	lines[pop] = [...loads, `ldp x29, x30, [sp], #${size}`].join("\n");
}
