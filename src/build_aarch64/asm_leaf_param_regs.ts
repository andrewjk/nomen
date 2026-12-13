import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { analyze_cfg } from "./asm_cycle_dead_moves.ts";
import {
	compute_live_in,
	foreign_arg_reads,
	MASK_WORDS,
	mask_from_names,
	type RegMask,
	set_call_reads,
	tail_targets,
	xw_live,
} from "./asm_liveness.ts";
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
 * A function that makes no call (a tail call `b F`, asm_tail_calls.ts,
 * counts as none: nothing of ours runs after it) can keep such a slot in a
 * caller-saved register for its whole body instead, when:
 *
 * - every access to the slot is a 64-bit `str xA, [x29, #N]` or
 *   `ldr xR, [x29, #N]`, and nothing else in the function touches its
 *   bytes (sub-width or paired accesses disqualify it);
 * - x29 is never used as an address source (`add xK, x29, …` could hand
 *   the slot to a pointer);
 * - the register is named nowhere in the function.
 *
 * The register then simply is the slot: any number of stores, anywhere.
 * Each store becomes `mov spare, xA` and each load `mov xR, spare`; the
 * copy coalescer (running after) folds the moves into their uses.
 *
 * The same leaf's callee-saved registers x23–x28 (loop promotion's pool)
 * are renamed to spares as well, leaving their prologue save and epilogue
 * restores unused for elide_unused_saves to delete.
 */

const STP_FRAME = "stp x29, x30, [sp, #-16]!";

// Kill-switch for slots beyond the original rule (one store, in the
// prologue, before every load): shape tests that pin slot traffic turn it
// off to keep their anchors.
let general_slots_on = true;

export function set_leaf_general_slots_enabled(enabled: boolean): void {
	general_slots_on = enabled;
}
// Caller-saved registers to borrow. Not x16/x17: later passes (loop slot
// promotion) take them without a liveness check.
const SPARE_REGS = [
	"x15",
	"x14",
	"x13",
	"x12",
	"x7",
	"x6",
	"x5",
	"x4",
	"x3",
	"x11",
	"x10",
	"x9",
	"x8",
];
const SAVE_RE = /^str (x2[3-8]), \[sp, #-16\]!$/;

const ARG_REGS = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7", "x8"];
const ALL_ARGS = mask_from_names([...ARG_REGS, ...ARG_REGS.map((r) => `d${r.slice(1)}`)]);
const FP_ARGS = mask_from_names(ARG_REGS.map((r) => `d${r.slice(1)}`));

/** The argument registers (x0–x8) a tail call in [start, end) may hand its
 *  callee untouched: those the callee may read (module_arg_reads). The
 *  function must not use them as spares — it may pass one through without
 *  naming it. */
function tail_arg_reads(lines: string[], start: number, end: number): string[] {
	const targets = tail_targets();
	if (targets.size === 0) return [];
	const out = new Set<string>();
	for (let i = start; i < end; i++) {
		const m = /^b ([\w.$]+)$/.exec(lines[i].trim());
		if (!m || !targets.has(m[1])) continue;
		const reads = module_arg_reads(lines).get(m[1]);
		for (const r of reads ?? ARG_REGS) out.add(r);
	}
	return [...out];
}

// Per program text: the passes edit lines in place, never shifting them, and
// renaming a function's spares changes none of the argument registers it
// reads.
const arg_reads_cache = new WeakMap<string[], Map<string, string[]>>();

/**
 * The argument registers each function in the text may read: the least
 * fixpoint of its entry liveness with each `bl F` / tail `b F` reading F's
 * current set — every function starts reading none, and the sets grow until
 * they agree. A call outside the text, `blr`, and a body the CFG can't model
 * read every argument register; FP arguments are always taken as read.
 */
function module_arg_reads(lines: string[]): Map<string, string[]> {
	const cached = arg_reads_cache.get(lines);
	if (cached) return cached;
	const funcs: { name: string; a: ReturnType<typeof analyze_cfg> }[] = [];
	for (let i = 1; i < lines.length; i++) {
		const m = /^([\w.$]+):$/.exec(lines[i].trim());
		if (!m) continue;
		// A function entry: `.p2align` above it, past `.globl` lines.
		let q = i - 1;
		while (q > 0 && (lines[q].trim() === "" || lines[q].trim().startsWith(".globl"))) q--;
		if (!lines[q].trim().startsWith(".p2align")) continue;
		let end = i + 1;
		while (end < lines.length) {
			const t = lines[end].trim();
			if (t.startsWith(".p2align") || t.startsWith(".data") || t.startsWith(".text")) break;
			end++;
		}
		funcs.push({ name: m[1], a: analyze_cfg(lines.slice(i, end).join("\n")) });
	}
	const masks = new Map<string, RegMask>();
	for (const f of funcs) {
		const m = new Uint32Array(MASK_WORDS);
		if (f.a && f.a.blocks.length > 0) m[2] = FP_ARGS[2];
		else m.set(ALL_ARGS);
		masks.set(f.name, m);
	}
	// Symbols outside the text with a known signature (foreign adapters'
	// targets); any other outside callee reads every argument register.
	for (const [name, m] of foreign_arg_reads()) {
		if (!masks.has(name)) masks.set(name, m.slice());
	}
	set_call_reads(masks);
	try {
		let changed = true;
		for (let round = 0; changed; round++) {
			if (round > 30) {
				for (const m of masks.values()) m.set(ALL_ARGS);
				break;
			}
			changed = false;
			for (const f of funcs) {
				if (!f.a || f.a.blocks.length === 0) continue;
				const li = compute_live_in(f.a)[0];
				const m = masks.get(f.name)!;
				const x = (li[0] | li[1]) & ALL_ARGS[0];
				if ((m[0] | x) !== m[0]) {
					m[0] |= x;
					changed = true;
				}
			}
		}
	} finally {
		set_call_reads(null);
	}
	const out = new Map<string, string[]>();
	for (const [name, m] of masks)
		out.set(
			name,
			ARG_REGS.filter((r) => xw_live(m, r)),
		);
	arg_reads_cache.set(lines, out);
	return out;
}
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
		// Comments name registers too (`// x8 = return buf`): not uses.
		const code = t.replace(/\s*\/\/.*$/, "");
		for (const m of code.matchAll(/\b[xw](\d+)\b/g)) used.add(`x${m[1]}`);
	}
	for (const r of tail_arg_reads(lines, start, end)) used.add(r);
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
		const loads = list.filter((a) => a.kind === "ldr");
		if (stores.length === 0 || loads.length === 0) continue;
		if (!general_slots_on) {
			// The original rule: one store, in the prologue, before every
			// load, of a register still holding its entry value.
			const st = stores[0];
			if (stores.length !== 1 || st.line >= prologue_end) continue;
			if (loads.some((a) => a.line < st.line)) continue;
			const src_re = new RegExp(`\\b[xw]${st.reg.slice(1)}\\b`);
			let clobbered = false;
			for (let i = start + 1; i < st.line; i++) {
				const m = /^(\w+)\s+([xw]\d+)(?:, ([xw]\d+))?/.exec(text(i));
				if (!m || /^(str\w*|stp|cmp|cmn|tst|ccmp)$/.test(m[1])) continue;
				if (src_re.test(m[2]) || (m[1] === "ldp" && m[3] && src_re.test(m[3]))) {
					clobbered = true;
					break;
				}
			}
			if (clobbered) continue;
		}
		// Nothing else may touch the slot's 8 bytes.
		const overlap = accesses.some(
			(a) => !stores.includes(a) && !loads.includes(a) && a.off < off + 8 && off < a.off + a.size,
		);
		if (overlap) continue;
		// The register is the slot: every store writes it, every load
		// reads it. Named nowhere else in the call-free function, nothing
		// else can change it between the two.
		const spare = SPARE_REGS.find((r) => !used.has(r));
		if (!spare) break;
		used.add(spare);
		for (const st of stores) {
			lines[st.line] = lines[st.line].replace(text(st.line), `mov ${spare}, ${st.reg}`);
		}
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

/**
 * Frameless leaves.
 *
 * Once a call-free function (a tail call `b F` counts as call-free: nothing
 * of ours runs after it) has no frame slot left, its frame record, local
 * area and callee-saved parks are pure overhead. When every callee-saved
 * register it saves can move to a spare caller-saved one, the whole
 * prologue and every epilogue go:
 *
 *     stp x29, x30, [sp, #-16]!         mov x5, x0
 *     str x19, [sp, #-16]!              …
 *     mov x19, x0               →       ret
 *     sub sp, sp, #64
 *     mov x29, sp
 *     …
 *     add sp, sp, #64
 *     ldr x19, [sp], #16
 *     ldp x29, x30, [sp], #16
 *     ret
 *
 * Conditions: no `bl`/`blr`/`svc`; x29, x30 and their aliases appear only
 * in the frame lines; sp appears only in the frame lines, the saves and
 * restores, and balanced 16-byte pushes/pops; every save is a single
 * `str xN, [sp, #-16]!` of x19–x28 (no FP or paired saves) and a spare that
 * the function names nowhere exists for each.
 */
const RESTORE_LINE_RE = /^ldr (x19|x2[0-8]), \[sp\], #16$/;
const ANY_SAVE_RE = /^str (x19|x2[0-8]), \[sp, #-16\]!$/;

function drop_frame(lines: string[], start: number, end: number): boolean {
	const text = (i: number) => {
		const t = lines[i].trim();
		const c = t.indexOf("//");
		return c < 0 ? t : t.slice(0, c).trim();
	};
	let fp = -1;
	for (let i = start + 1; i < end; i++) {
		if (text(i) === "mov x29, sp") {
			fp = i;
			break;
		}
		if (/^[\w.$]+:$/.test(text(i))) return false;
	}
	if (fp < 0) return false;
	// Prologue: saves, `sub sp`, and moves out of argument registers.
	const saves: string[] = [];
	const drop = new Set<number>([start, fp]);
	for (let i = start + 1; i < fp; i++) {
		const t = text(i);
		if (t === "") continue;
		const sm = ANY_SAVE_RE.exec(t);
		if (sm) {
			saves.push(sm[1]);
			drop.add(i);
			continue;
		}
		if (/^sub sp, sp, #\d+$/.test(t)) {
			drop.add(i);
			continue;
		}
		if (/^mov x\d+, x\d+$/.test(t)) continue;
		return false;
	}
	// Epilogues: the run of restores / `add sp` right before each frame pop.
	let epilogues = 0;
	for (let i = fp + 1; i < end; i++) {
		if (text(i) !== "ldp x29, x30, [sp], #16") continue;
		epilogues++;
		drop.add(i);
		const restored: string[] = [];
		let k = i - 1;
		for (; k > fp; k--) {
			const t = text(k);
			if (t === "") continue;
			const rm = RESTORE_LINE_RE.exec(t);
			if (rm) {
				restored.push(rm[1]);
				drop.add(k);
				continue;
			}
			if (/^add sp, sp, #\d+$/.test(t)) {
				drop.add(k);
				continue;
			}
			break;
		}
		if (restored.length !== saves.length || saves.some((r) => !restored.includes(r))) return false;
		// The pop must be followed by the exit (`ret` or a tail jump).
		let n = i + 1;
		while (n < end && text(n) === "") n++;
		if (n >= end || !/^(ret|b [\w.$]+)$/.test(text(n))) return false;
	}
	if (epilogues === 0) return false;
	// Every `ret` must leave through one of those epilogues.
	for (let i = fp + 1; i < end; i++) {
		if (text(i) !== "ret") continue;
		let k = i - 1;
		while (k > fp && text(k) === "") k--;
		if (text(k) !== "ldp x29, x30, [sp], #16") return false;
	}
	// Everything else: no frame register, no stack access but balanced pushes.
	const used = new Set<string>();
	let depth = 0;
	for (let i = start; i < end; i++) {
		if (drop.has(i)) continue;
		const t = text(i);
		if (t === "" || t.startsWith("//")) continue;
		if (/^(bl|blr|svc)\b/.test(t)) return false;
		if (/\b(x29|x30|w29|w30|fp|lr)\b/.test(t)) return false;
		if (/\bsp\b/.test(t)) {
			if (/^str x\d+, \[sp, #-16\]!$/.test(t)) depth++;
			else if (/^ldr x\d+, \[sp\], #16$/.test(t)) depth--;
			else return false;
		}
		for (const m of t.matchAll(/\b[xw](\d+)\b/g)) used.add(`x${m[1]}`);
	}
	if (depth !== 0) return false;
	for (const r of tail_arg_reads(lines, start, end)) used.add(r);
	// A spare for every saved register.
	const rename = new Map<string, string>();
	// x16/x17 join the pool: this runs after loop promotion, the pass that
	// takes them unchecked.
	for (const r of saves) {
		// A register saved but never used needs no spare.
		if (!used.has(r)) continue;
		const spare = [...SPARE_REGS, "x17", "x16"].find((s) => !used.has(s));
		if (!spare) return false;
		used.add(spare);
		rename.set(r, spare);
	}
	for (let i = start; i < end; i++) {
		if (drop.has(i)) {
			lines[i] = "";
			continue;
		}
		let t = lines[i];
		for (const [r, s] of rename) {
			t = t.replace(new RegExp(`\\b([xw])${r.slice(1)}\\b`, "g"), (_m, p) => `${p}${s.slice(1)}`);
		}
		lines[i] = t;
	}
	return true;
}

/** drop_frame over every function entry: returns `input` when nothing changed. */
export function drop_leaf_frames_lines(input: string[]): string[] {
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
		const hard_end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		if (drop_frame(lines, entries[c], leaf_function_end(lines, entries[c], hard_end))) any = true;
	}
	return any ? lines : input;
}

/** The first `.p2align` / `.data` / `.text` line in [from, hard_end), or hard_end. */
function next_boundary(lines: string[], from: number, hard_end: number): number {
	for (let k = from; k < hard_end; k++) {
		const t = lines[k].trim();
		if (t.startsWith(".p2align") || t.startsWith(".data") || t.startsWith(".text")) return k;
	}
	return hard_end;
}

const FRAME_POP = "ldp x29, x30, [sp], #16";

/**
 * Where the function entered at `start` ends. A `.p2align` is usually the
 * next function's, but it also aligns a loop header or follows inline data
 * mid-body, with more of the function (an epilogue included) past it.
 * The segment after a `.p2align` belongs to the function while the frame
 * can still be live on entering it: the code before falls through into it,
 * or names one of its labels (a branch, an `adr`) other than as a tail jump
 * right after the frame pop, or makes a computed `br`. Otherwise it is
 * taken as the next function.
 */
function leaf_function_end(lines: string[], start: number, hard_end: number): number {
	const code_of = (i: number): string => {
		const t = lines[i].trim();
		const c = t.indexOf("//");
		return c < 0 ? t : t.slice(0, c).trim();
	};
	let end = next_boundary(lines, start + 1, hard_end);
	const named = new Set<string>();
	let scanned = start;
	let computed = false;
	while (end < hard_end && code_of(end).startsWith(".p2align")) {
		// The names the function's code so far mentions (tail jumps aside).
		let prev = "";
		for (let i = start; i < end; i++) {
			const t = code_of(i);
			if (t === "") continue;
			if (i >= scanned && !(prev === FRAME_POP && /^b [\w.$]+$/.test(t))) {
				if (/^br\b/.test(t)) computed = true;
				const body = t.replace(/^[\w.$]+:/, "");
				for (const m of body.matchAll(/[A-Za-z_.$][\w.$]*/g)) named.add(m[0]);
			}
			prev = t;
		}
		scanned = end;
		let p = end - 1;
		while (p > start && code_of(p) === "") p--;
		const falls = !/^(ret|b|br)\b(?!\.)/.test(code_of(p));
		const next_end = next_boundary(lines, end + 1, hard_end);
		let entered = falls || computed;
		for (let i = end + 1; i < next_end && !entered; i++) {
			const m = /^([\w.$]+):/.exec(code_of(i));
			if (m && named.has(m[1])) entered = true;
		}
		if (!entered) break;
		end = next_end;
	}
	return end;
}

/** Drops `mov xN, xN` — a 64-bit self-move is a no-op (the 32-bit form
 *  zero-extends, so it stays). Renaming a frameless leaf's parks can leave
 *  them once the copy folds have run. */
export function drop_self_moves_lines(input: string[]): string[] {
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const m = /^\s*mov x(\d+), x(\d+)\s*$/.exec(input[i]);
		if (!m || m[1] !== m[2]) continue;
		out ??= input.slice();
		out[i] = "";
	}
	return out ?? input;
}
