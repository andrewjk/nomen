import { type FrameFacts, frame_escapes } from "./asm_frame_escape.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Vector store-to-load forwarding and dead vector stores, on straight-line
 * code.
 *
 * Unrolled vector code keeps its state in memory between copies: each copy
 * of a fully unrolled loop stores its lanes and the next copy loads them
 * straight back, so every copy waits on store-to-load forwarding.
 *
 *     str q0, [x12, #0]                str q0, [x12, #0]      (dead: below)
 *     …                          →     …
 *     add x12, x29, #88                add x12, x29, #88
 *     ldr q13, [x12, #0]               mov v13.16b, v0.16b
 *     …                                …
 *     str q4, [x12, #0]                str q4, [x12, #0]
 *
 * 1. A 16-byte load of a cell whose contents a vector register still holds
 *    (it stored them, or loaded them) becomes a register move.
 * 2. A 16-byte store that a later 16-byte store to the same cell
 *    overwrites, with nothing in between that may read the cell, is
 *    deleted.
 *
 * Addresses are symbolic: each x register has a base key and an offset.
 * x29 is the frame (`fp`), `add`/`sub` of an immediate and `mov` carry a
 * key along, a 64-bit load names the loaded pointer by the cell it came
 * from (two loads of one pointer agree while the cell is unchanged), and
 * any other def starts a fresh, unknown key. Two accesses with one key and
 * immediate offsets touch the same bytes exactly when their ranges overlap;
 * a register offset (`[x11, x10, lsl #4]`) may touch any byte of its key;
 * and accesses through different keys may alias, so they are assumed to —
 * except a frame cell no escaped address reaches against an access through
 * a register that can't hold a frame address (`asm_frame_escape.ts`): a
 * local array and memory reached through a pointer are disjoint.
 *
 * Soundness:
 * - Straight line only: labels something jumps to, unconditional branches,
 *   calls, returns and unparsed lines forget everything (a label nothing
 *   names, like an unrolled loop's end label, is only fallen into). A conditional branch's fall-through
 *   continues the scan, but its taken path may read memory, so it forgets
 *   the stores still waiting to be proven dead.
 * - A forwarded load reads a cell no store may have touched since its
 *   register took the value, from a register that has not been written
 *   since (each def of a vector register starts a new version).
 * - A store is deleted only when a later store covers all its bytes under
 *   the same key, and no load, pair load or unparsed memory access between
 *   them may alias it.
 *
 * Kill-switch: `set_vector_forward_enabled(false)`.
 */

let vector_forward_on = true;

export function set_vector_forward_enabled(enabled: boolean): void {
	vector_forward_on = enabled;
}

const FLOW_RE = /^(b|bl|blr|br|ret|retaa|retab|svc|eret|brk|hlt)$/;
const COND_BRANCH_RE = /^(cbz|cbnz|tbz|tbnz|b\.\w+)$/;
const STORE_RE = /^(st|swp|ld(add|clr|set|eor|smax|smin|umax|umin)|cas)/;
const LOAD_RE = /^(ld|prfm)/;

/** A memory access: key, offset (null when it is a register offset), bytes,
 *  and whether it may reach the frame (always, for the frame's own key). */
interface Access {
	key: string;
	off: number | null;
	bytes: number;
	may_frame: boolean;
}

interface Cell {
	key: string;
	off: number;
	may_frame: boolean;
	vreg: number;
	vver: number;
	/** The line where vreg held the cell's contents (its store or load). */
	line: number;
}

interface Pending {
	key: string;
	off: number;
	may_frame: boolean;
	line: number;
}

/** Whether two accesses may touch the same bytes. `escape_from`: frame
 *  offsets below it are private to the function. */
function may_alias(a: Access, b: Access, escape_from: number): boolean {
	if (a.key !== b.key) {
		const private_cell = (x: Access): boolean =>
			x.key === "fp" && x.off !== null && x.off + x.bytes <= escape_from;
		if (private_cell(a) && !b.may_frame) return false;
		if (private_cell(b) && !a.may_frame) return false;
		return true;
	}
	if (a.off === null || b.off === null) return true;
	return a.off < b.off + b.bytes && b.off < a.off + a.bytes;
}

/** Bytes one register of a load or store moves. */
function reg_bytes(name: string): number {
	const c = name[0];
	if (c === "q" || c === "v") return 16;
	if (c === "x" || c === "d") return 8;
	if (c === "w" || c === "s") return 4;
	if (c === "h") return 2;
	if (c === "b") return 1;
	return 16;
}

/** Bytes an access moves, from its mnemonic and register operands. */
function access_bytes(ins: AsmInstruction): number {
	if (/^(ldrb|strb|ldrsb|ldurb|sturb|ldursb)$/.test(ins.op)) return 1;
	if (/^(ldrh|strh|ldrsh|ldurh|sturh|ldursh)$/.test(ins.op)) return 2;
	if (/^(ldrsw|ldursw)$/.test(ins.op)) return 4;
	const regs = ins.operands.filter((o) => o.kind === "reg");
	if (regs.length === 0) return 16;
	const one = reg_bytes((regs[0] as { name: string }).name);
	return /^(ldp|stp|ldnp|stnp|ldpsw)$/.test(ins.op) ? one * 2 : one;
}

/** Caller-saved vector registers a spare copy may take. */
const SPARE_VREGS = Array.from({ length: 16 }, (_, k) => 16 + k);

/** Per line, the spare registers its function never names: functions are
 *  delimited by their alignment directives, so a register absent from the
 *  whole chunk holds nothing the function reads. */
function spare_registers(input: string[]): number[][] {
	const per_line: number[][] = Array.from({ length: input.length }, () => []);
	let start = 0;
	const flush = (end: number): void => {
		const named = new Set<number>();
		for (let i = start; i < end; i++) {
			for (const m of input[i].matchAll(/\b[vqdsbh](\d+)\b/g)) named.add(Number(m[1]));
		}
		const free = SPARE_VREGS.filter((r) => !named.has(r));
		for (let i = start; i < end; i++) per_line[i] = free;
		start = end;
	};
	for (let i = 0; i < input.length; i++) {
		const t = input[i].trim();
		if (t.startsWith(".p2align") || t.startsWith(".text") || t.startsWith(".data")) flush(i);
	}
	flush(input.length);
	return per_line;
}

/** The vector register number a def names (`v9.2d`, `q9`, `d9`, `s9`), or null. */
function vector_def(d: string): number | null {
	const m = /^[bhsdqv](\d+)/.exec(d);
	return m ? Number(m[1]) : null;
}

export function vector_forward_lines(input: string[]): string[] {
	if (!vector_forward_on) return input;
	if (!input.some((l) => /^\s*(str|ldr) q\d+, /.test(l))) return input;
	let out: string[] | null = null;

	// x register → base key and offset; absent: the register's own version.
	const base = new Map<string, { key: string; off: number }>();
	// Registers whose key names the cell they were loaded from.
	const loaded_from = new Map<string, Access>();
	// Slots pointers were loaded from, each with a version that changes
	// whenever a store may write it: a loaded pointer's key names the slot
	// AND its version, so a reload after the slot changes is a new pointer
	// (cells under the old key may stay — they name the old pointer's
	// memory, and no access reaches them through the new one).
	let slots: { acc: Access; ver: number }[] = [];
	const xver = new Map<string, number>();
	const vver = new Map<number, number>();
	let cells: Cell[] = [];
	let pending: Pending[] = [];
	// Spare copies: the moves inserted after a line, and each spare
	// register's last read (a spare is reused only past it).
	const after = new Map<number, string[]>();
	const spare_last_read = new Map<number, number>();
	let spares: number[][] | null = null;
	let next_version = 1_000_000;
	// The current function's frame facts, computed when first needed.
	let chunk_start = 0;
	let chunk_end = input.length;
	let facts: FrameFacts | null | undefined;
	const chunk_end_from = (from: number): number => {
		for (let j = from + 1; j < input.length; j++) {
			const t = input[j].trim();
			if (t.startsWith(".p2align") || t.startsWith(".text") || t.startsWith(".data")) return j;
		}
		return input.length;
	};
	chunk_end = chunk_end_from(0);
	const frame_facts = (): FrameFacts | null => {
		if (facts === undefined) facts = frame_escapes(input, chunk_start, chunk_end);
		return facts;
	};
	const escape_from = (): number => frame_facts()?.escape_from ?? -Infinity;
	// Labels some instruction or directive names: only those can be entered
	// other than by falling into them.
	const named = new Set<string>();
	for (const l of input) {
		const t = l.trim();
		if (/^[\w.$]+:/.test(t)) continue;
		for (const m of t.matchAll(/[A-Za-z_.$][\w.$]*/g)) named.add(m[0]);
	}

	const reset = (): void => {
		base.clear();
		loaded_from.clear();
		slots = [];
		cells = [];
		pending = [];
	};
	const vversion = (n: number): number => vver.get(n) ?? 0;
	const address = (x: string): { key: string; off: number } => {
		if (x === "x29") return { key: "fp", off: 0 };
		return base.get(x) ?? { key: `${x}@${xver.get(x) ?? 0}`, off: 0 };
	};
	const access_of = (ins: AsmInstruction, i: number): Access | null => {
		const mem = ins.operands.find((o) => o.kind === "mem");
		if (!mem || mem.kind !== "mem") return null;
		const at = address(mem.base);
		const bytes = access_bytes(ins);
		let may_frame = true;
		if (at.key !== "fp" && mem.base !== "sp") {
			const reg = /^x(\d+)$/.exec(mem.base);
			const st = reg ? frame_facts()?.before[i - chunk_start] : null;
			may_frame = !st || st[Number(reg![1])] !== Infinity;
		}
		const off =
			mem.writeback === "post" || !mem.offset
				? at.off
				: mem.offset.kind === "imm"
					? at.off + Number(mem.offset.value)
					: null;
		return { key: at.key, off, bytes, may_frame };
	};
	const cell_access = (c: { key: string; off: number; may_frame: boolean }): Access => ({
		key: c.key,
		off: c.off,
		bytes: 16,
		may_frame: c.may_frame,
	});
	/** Forget what a write to `acc` may change. */
	const clobber = (acc: Access): void => {
		const ef = escape_from();
		cells = cells.filter((c) => !may_alias(acc, cell_access(c), ef));
		for (const slot of slots) {
			if (may_alias(acc, slot.acc, ef)) slot.ver = next_version++;
		}
		for (const [x, src] of loaded_from) {
			if (!may_alias(acc, src, ef)) continue;
			loaded_from.delete(x);
			base.delete(x);
			xver.set(x, (xver.get(x) ?? 0) + 1);
		}
	};
	/** A read of `acc`: the stores it may see are needed. */
	const read = (acc: Access): void => {
		const ef = escape_from();
		pending = pending.filter((p) => !may_alias(acc, cell_access(p), ef));
	};

	for (let i = 0; i < input.length; i++) {
		if (i >= chunk_end) {
			reset();
			chunk_start = i;
			chunk_end = chunk_end_from(i);
			facts = undefined;
		}
		const raw = input[i];
		const c = raw.indexOf("//");
		const t = (c < 0 ? raw : raw.slice(0, c)).trim();
		if (!t) continue;
		const label = /^([\w.$]+):/.exec(t);
		if (label) {
			if (named.has(label[1]) || t !== `${label[1]}:`) reset();
			continue;
		}
		if (t.startsWith(".")) continue;
		const ins = parse_asm_instruction_shared(t, i + 1);
		if (!ins) {
			reset();
			continue;
		}
		if (FLOW_RE.test(ins.op)) {
			reset();
			continue;
		}
		if (COND_BRANCH_RE.test(ins.op)) pending = [];

		const is_store = STORE_RE.test(ins.op);
		const is_load = !is_store && LOAD_RE.test(ins.op);
		const acc = is_store || is_load ? access_of(ins, i) : null;
		if ((is_store || is_load) && !acc) {
			reset();
			continue;
		}

		const q_load = /^ldr q(\d+), \[x\d+(?:, #-?\d+)?\]$/.exec(t);
		const q_store = /^str q(\d+), \[x\d+(?:, #-?\d+)?\]$/.exec(t);

		if (is_load && acc) {
			if (q_load && acc.off !== null) {
				const dest = Number(q_load[1]);
				const same = cells.filter((c) => c.key === acc.key && c.off === acc.off);
				let hit = same.find((c) => c.vver === vversion(c.vreg));
				if (!hit && same.length > 0) {
					// Every register that held the contents has been written
					// since: copy them, where they were held, into a spare
					// register nothing else in the function names.
					const held = same.reduce((a, b) => (b.line > a.line ? b : a));
					spares ??= spare_registers(input);
					const busy = new Set(cells.map((c) => c.vreg));
					const spare = spares[i]?.find(
						(r) => !busy.has(r) && (spare_last_read.get(r) ?? -1) < held.line,
					);
					if (spare !== undefined) {
						const list = after.get(held.line) ?? [];
						list.push(`mov v${spare}.16b, v${held.vreg}.16b`);
						after.set(held.line, list);
						vver.set(spare, next_version++);
						hit = { ...held, vreg: spare, vver: vversion(spare) };
						cells.push(hit);
					}
				}
				if (hit) {
					out ??= input.slice();
					out[i] = hit.vreg === dest ? "" : `mov v${dest}.16b, v${hit.vreg}.16b`;
					if (hit.vreg >= 16) spare_last_read.set(hit.vreg, i);
					if (hit.vreg !== dest) {
						vver.set(dest, vversion(dest) + 1);
						cells.push({
							key: acc.key,
							off: acc.off,
							may_frame: acc.may_frame,
							vreg: dest,
							vver: vversion(dest),
							line: i,
						});
					}
					continue;
				}
			}
			read(acc);
		}

		if (is_store && acc) {
			if (q_store && acc.off !== null) {
				// An earlier store this one fully covers, unread since, is dead.
				const dead = pending.filter((p) => p.key === acc.key && p.off === acc.off);
				for (const p of dead) {
					out ??= input.slice();
					out[p.line] = "";
				}
				pending = pending.filter((p) => !(p.key === acc.key && p.off === acc.off));
			}
			clobber(acc);
			if (q_store && acc.off !== null) {
				const src = Number(q_store[1]);
				cells.push({
					key: acc.key,
					off: acc.off,
					may_frame: acc.may_frame,
					vreg: src,
					vver: vversion(src),
					line: i,
				});
				pending.push({ key: acc.key, off: acc.off, may_frame: acc.may_frame, line: i });
			}
		}

		// Register facts. A derived address is read before the defs below
		// (`add x9, x9, #8` names the old x9).
		let derived: { reg: string; at: { key: string; off: number }; from?: Access } | null = null;
		let m = /^(add|sub) (x\d+), (x\d+), #(\d+)$/.exec(t);
		if (m && m[2] !== "x29" && (m[3] === "x29" || m[2] !== m[3] || base.has(m[3]))) {
			const from = address(m[3]);
			const k = Number(m[4]) * (m[1] === "add" ? 1 : -1);
			derived = { reg: m[2], at: { key: from.key, off: from.off + k } };
		}
		m = /^mov (x\d+), (x\d+)$/.exec(t);
		if (m && m[1] !== "x29") derived = { reg: m[1], at: address(m[2]) };
		m = /^ldr (x\d+), \[(x\d+)(?:, #(-?\d+))?\]$/.exec(t);
		if (m && m[1] !== m[2] && m[1] !== "x29" && acc && acc.off !== null) {
			let slot = slots.find((sl) => sl.acc.key === acc.key && sl.acc.off === acc.off);
			if (!slot) {
				slot = { acc, ver: 0 };
				slots.push(slot);
			}
			derived = {
				reg: m[1],
				at: { key: `*${acc.key}+${acc.off}#${slot.ver}`, off: 0 },
				from: acc,
			};
		}
		for (const d of exact_defs(ins)) {
			const v = vector_def(d);
			if (v !== null) {
				vver.set(v, vversion(v) + 1);
				continue;
			}
			const x = d.replace(/^w/, "x");
			if (!/^x\d+$/.test(x) || x === "x29") continue;
			xver.set(x, (xver.get(x) ?? 0) + 1);
			base.delete(x);
			loaded_from.delete(x);
		}
		for (const o of ins.operands) {
			if (o.kind === "mem" && o.writeback !== undefined && o.base !== "x29") {
				xver.set(o.base, (xver.get(o.base) ?? 0) + 1);
				base.delete(o.base);
				loaded_from.delete(o.base);
			}
		}
		if (is_load && q_load && acc && acc.off !== null) {
			const dest = Number(q_load[1]);
			cells.push({
				key: acc.key,
				off: acc.off,
				may_frame: acc.may_frame,
				vreg: dest,
				vver: vversion(dest),
				line: i,
			});
		}
		if (derived) {
			base.set(derived.reg, derived.at);
			if (derived.from) loaded_from.set(derived.reg, derived.from);
		}
	}
	if (!out) return input;
	const result: string[] = [];
	for (let i = 0; i < out.length; i++) {
		if (out[i] !== "") result.push(out[i]);
		for (const l of after.get(i) ?? []) result.push(l);
	}
	return result;
}
