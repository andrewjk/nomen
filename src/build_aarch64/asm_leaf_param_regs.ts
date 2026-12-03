import { join_lines, split_lines } from "../build_common/asm_lines.ts";
/**
 * Leaf read-only slot registers.
 *
 * The parameter allocator admits a parameter only with at least four
 * textual reads (PERFORMANCE.md §4.7), so a small leaf such as
 * `json_skip_ws` spills every parameter in its prologue and reloads the
 * string pointer and the `ref` pointer from the frame on every loop
 * iteration:
 *
 *     str x0, [x29, #0]        ; s.ptr
 *     str x2, [x29, #16]       ; &pos
 *     .while_28:
 *     ldr x0, [x29, #16]
 *     ldr x0, [x0]
 *     ...
 *     ldr x0, [x29, #0]
 *     ldrb w0, [x0, x1]
 *
 * A function that makes no call can keep such a slot in a caller-saved
 * register for its whole body instead, when:
 *
 * - the slot's only write is one 64-bit `str xA, [x29, #N]` in the
 *   prologue, before any label or branch, and `xA` still holds its entry
 *   value there;
 * - every other access is a 64-bit `ldr xR, [x29, #N]` after that store,
 *   and nothing else in the function touches the slot's bytes (sub-width
 *   or paired accesses disqualify it);
 * - x29 is never used as an address source (`add xK, x29, …` could hand
 *   the slot to a pointer);
 * - the register is named nowhere in the function.
 *
 * The store becomes `mov spare, xA` and each load `mov xR, spare`; the
 * copy coalescer (running after) folds the moves into their uses.
 *
 * The same leaf's callee-saved registers x23–x28 (loop promotion's pool)
 * are renamed to spares as well, leaving their prologue save and epilogue
 * restores unused for elide_unused_saves to delete.
 */

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
// Caller-saved registers to borrow. Not x16/x17: later passes (loop slot
// promotion) take them without a liveness check.
const SPARE_REGS = ["x15", "x14", "x13", "x12", "x7", "x6", "x5", "x4", "x3"];
const SAVE_RE = /^str (x2[3-8]), \[sp, #-16\]!$/;
const MEM_RE = /\[x29(?:, #(-?\d+))?\]/;

/** Byte width of a memory access through its first register operand. */
function access_size(op: string, reg: string): number {
	const pair = op === "ldp" || op === "stp" || op === "ldnp" || op === "stnp";
	let size: number;
	if (op.endsWith("b")) size = 1;
	else if (op.endsWith("h")) size = 2;
	else if (op === "ldrsw" || reg[0] === "w" || reg[0] === "s") size = 4;
	else if (reg[0] === "q") size = 16;
	else size = 8;
	return pair ? size * 2 : size;
}

function rewrite_function(lines: string[], start: number, end: number): boolean {
	const text = (i: number) => lines[i].trim();
	const used = new Set<string>();
	for (let i = start; i < end; i++) {
		const t = text(i);
		if (t === "") continue;
		// A call clobbers every caller-saved register; `svc` too.
		if (/^(bl|blr|svc)\b/.test(t)) return false;
		// x29 as an address source: the slot could escape through a pointer.
		if (/^(add|sub|mov)\s+[xw]\d+, x29\b/.test(t)) return false;
		for (const m of t.matchAll(/\b[xw](\d+)\b/g)) used.add(`x${m[1]}`);
	}
	// Slot accesses: offset → line indices, with the access shape.
	type Access = {
		line: number;
		kind: "str" | "ldr" | "other";
		reg: string;
		off: number;
		size: number;
	};
	const accesses: Access[] = [];
	for (let i = start; i < end; i++) {
		const t = text(i);
		const mm = MEM_RE.exec(t);
		if (!mm) continue;
		// Pre/post-index forms move x29 itself: leave the function alone.
		if (/\[x29[^\]]*\]!/.test(t) || /\[x29\],/.test(t)) return false;
		const m = /^(\w+)\s+([xwsdqb]\d+)/.exec(t);
		if (!m) return false;
		const off = mm[1] === undefined ? 0 : Number(mm[1]);
		const size = access_size(m[1], m[2]);
		let kind: Access["kind"] = "other";
		if (m[1] === "str" && m[2][0] === "x" && t === `str ${m[2]}, [x29, #${off}]`) kind = "str";
		if (m[1] === "ldr" && m[2][0] === "x" && t === `ldr ${m[2]}, [x29, #${off}]`) kind = "ldr";
		accesses.push({ line: i, kind, reg: m[2], off, size });
	}
	// The prologue: lines before the first label or branch.
	let prologue_end = end;
	for (let i = start + 1; i < end; i++) {
		const t = text(i);
		if (/^[\w.$]+:$/.test(t) || /^(b|b\.\w+|cbn?z|tbn?z|br|ret)\b/.test(t)) {
			prologue_end = i;
			break;
		}
	}
	const by_off = new Map<number, Access[]>();
	for (const a of accesses) {
		if (a.kind === "other") continue;
		const list = by_off.get(a.off);
		if (list) list.push(a);
		else by_off.set(a.off, [a]);
	}
	let changed = false;
	for (const [off, list] of by_off) {
		const stores = list.filter((a) => a.kind === "str");
		if (stores.length !== 1) continue;
		const store = stores[0];
		if (store.line >= prologue_end) continue;
		const loads = list.filter((a) => a.kind === "ldr");
		if (loads.length === 0 || loads.some((a) => a.line < store.line)) continue;
		// Nothing else may touch the slot's 8 bytes.
		const overlap = accesses.some(
			(a) => a !== store && !loads.includes(a) && a.off < off + 8 && off < a.off + a.size,
		);
		if (overlap) continue;
		// The stored register still holds its entry value.
		const src = store.reg;
		const src_re = new RegExp(`\\b[xw]${src.slice(1)}\\b`);
		let clobbered = false;
		for (let i = start + 1; i < store.line; i++) {
			const t = text(i);
			const m = /^(\w+)\s+([xw]\d+)(?:, ([xw]\d+))?/.exec(t);
			if (!m) continue;
			if (/^(str\w*|stp|cmp|cmn|tst|ccmp)$/.test(m[1])) continue;
			if (src_re.test(m[2]) || (m[1] === "ldp" && m[3] && src_re.test(m[3]))) {
				clobbered = true;
				break;
			}
		}
		if (clobbered) continue;
		const spare = SPARE_REGS.find((r) => !used.has(r));
		if (!spare) break;
		used.add(spare);
		lines[store.line] = lines[store.line].replace(text(store.line), `mov ${spare}, ${src}`);
		for (const l of loads) {
			lines[l.line] = lines[l.line].replace(text(l.line), `mov ${l.reg}, ${spare}`);
		}
		changed = true;
	}
	// Callee-saved registers the body uses (loop promotion's x23–x28) move
	// to spares too: a leaf has no call for them to survive, and with only
	// the save and restores still naming them, elide_unused_saves (later)
	// deletes the pairs. x19–x22 stay: the method ABI parks self and params
	// there.
	for (let i = start + 1; i < prologue_end; i++) {
		const t = text(i);
		if (t === "mov x29, sp") break;
		const sm = SAVE_RE.exec(t);
		if (!sm) continue;
		const reg = sm[1];
		const spare = SPARE_REGS.find((r) => !used.has(r));
		if (!spare) break;
		const re = new RegExp(`\\b([xw])${reg.slice(1)}\\b`, "g");
		let renamed = false;
		for (let k = i + 1; k < end; k++) {
			const tk = text(k);
			if (tk === `ldr ${reg}, [sp], #16`) continue;
			if (!re.test(tk)) continue;
			re.lastIndex = 0;
			lines[k] = lines[k].replace(re, (_m, p) => `${p}${spare.slice(1)}`);
			renamed = true;
		}
		re.lastIndex = 0;
		if (!renamed) continue;
		used.add(spare);
		changed = true;
	}
	return changed;
}

export function keep_leaf_slots_in_registers(code: string): string {
	return join_lines(keep_leaf_slots_in_registers_lines(split_lines(code)));
}

/** keep_leaf_slots_in_registers over lines: returns `input` itself when nothing changed. */
export function keep_leaf_slots_in_registers_lines(input: string[]): string[] {
	const lines = input.slice();
	const entries: number[] = [];
	let prev = "";
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "") continue;
		if (
			t === STP_FRAME &&
			(prev.endsWith(":") || /^[\w.$]+ = [\w.$]+$/.test(prev) || prev.startsWith(".globl"))
		) {
			entries.push(i);
		}
		prev = t;
	}
	let any = false;
	for (let c = 0; c < entries.length; c++) {
		const end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		if (rewrite_function(lines, entries[c], end)) any = true;
	}
	return any ? lines : input;
}
