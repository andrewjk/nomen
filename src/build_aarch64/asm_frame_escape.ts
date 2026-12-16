import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs, reads_of } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Which frame addresses escape a function, and which registers may hold a
 * frame address at each line: the alias facts store-to-load forwarding needs
 * to tell a local array's cells from memory reached through a pointer.
 *
 * A forward dataflow over the function's lines. Each register carries the
 * lowest frame offset whose address it may hold (+Infinity: none). An
 * `add xD, x29, #k` makes xD hold offset k; `mov`/`add`/`sub` and any other
 * GPR-defining instruction pass the lowest offset of what they read to
 * their result. A frame address ESCAPES when it is:
 * - stored to memory (the data operand of a store);
 * - in x0–x7 at a call, or the target of `blr`/`br`;
 * - moved into a vector register, or used as a register index;
 * and then the frame from that offset less 8 (an array's length word sits
 * just below its data) up counts as reachable from anywhere. A function the
 * model can't follow (an unparsed instruction, another use of x29 or sp as
 * a value, a `br`) escapes everything.
 *
 * Leaving the function (`ret`, a tail branch) is no escape: the frame dies
 * there, so whatever holds its address afterwards reaches no access of
 * this function's.
 *
 * Memory holds no frame address unless one escaped, so a pointer loaded
 * from memory, or passed in, never reaches the frame below the escape
 * offset: accesses there and accesses through such a pointer are disjoint.
 * sp counts as a frame address (offset -Infinity) everywhere.
 *
 * A function is a chunk between alignment/section directives (the same
 * boundaries `asm_vector_forward.ts` uses for spare registers); a branch to
 * a label outside the chunk is a tail call.
 */

export interface FrameFacts {
	/** Frame offsets from here up may be reached through other pointers. */
	escape_from: number;
	/** Per line (chunk-relative), x0–x30 and sp (31): the lowest frame
	 *  offset the register may hold before the line, or Infinity. Null when
	 *  the line is unreachable. */
	before: (Float64Array | null)[];
}

const SP = 31;
const BRANCH_RE = /^(b|bl|blr|br|ret|retaa|retab|cbz|cbnz|tbz|tbnz|b\.\w+)$/;
const COND_RE = /^(cbz|cbnz|tbz|tbnz|b\.\w+)$/;
const STORE_RE = /^(st|swp|ld(add|clr|set|eor|smax|smin|umax|umin)|cas)/;
// Read-modify-write ops whose destination is also an input.
const RMW_RE = /^(movk|bfi|bfxil|bfm)$/;

function gpr(name: string): number | null {
	if (name === "sp" || name === "wsp") return SP;
	const m = /^[xw](\d+)$/.exec(name);
	return m ? Number(m[1]) : null;
}

export function frame_escapes(lines: string[], start: number, end: number): FrameFacts {
	const n = end - start;
	const all: FrameFacts = { escape_from: -Infinity, before: Array.from({ length: n }, () => null) };
	const parsed: (AsmInstruction | null)[] = [];
	const labels = new Map<string, number>();
	for (let i = 0; i < n; i++) {
		const raw = lines[start + i];
		const c = raw.indexOf("//");
		const t = (c < 0 ? raw : raw.slice(0, c)).trim();
		parsed.push(null);
		// Directives, symbol aliases (`_f = f`) and data (`_k: .double 4.0`).
		if (!t || t.startsWith(".") || /^[\w.$]+\s*=/.test(t) || /^[\w.$]+:\s*\./.test(t)) continue;
		const label = /^([\w.$]+):$/.exec(t);
		if (label) {
			labels.set(label[1], i);
			continue;
		}
		const ins = parse_asm_instruction_shared(t, start + i + 1);
		if (!ins) return all;
		parsed[i] = ins;
	}

	let escape_from = Infinity;
	const escape = (origin: number): void => {
		if (origin !== Infinity) escape_from = Math.min(escape_from, origin - 8);
	};
	const before: (Float64Array | null)[] = Array.from({ length: n }, () => null);
	const entry = new Float64Array(32).fill(Infinity);
	entry[SP] = -Infinity;
	before[0] = entry;
	const work: number[] = [0];
	const queued = new Uint8Array(n);
	queued[0] = 1;
	const flow = (to: number, state: Float64Array): void => {
		if (to >= n) return;
		const cur = before[to];
		let changed = false;
		if (!cur) {
			before[to] = state.slice();
			changed = true;
		} else {
			for (let r = 0; r < 32; r++) {
				if (state[r] < cur[r]) {
					cur[r] = state[r];
					changed = true;
				}
			}
		}
		if (changed && !queued[to]) {
			queued[to] = 1;
			work.push(to);
		}
	};

	while (work.length > 0) {
		const i = work.pop()!;
		queued[i] = 0;
		const st = before[i]!.slice();
		const ins = parsed[i];
		if (!ins) {
			flow(i + 1, st);
			continue;
		}
		const op = ins.op;
		const ops = ins.operands;
		const origin_of = (name: string): number => {
			const r = gpr(name);
			return r === null ? Infinity : st[r];
		};

		if (BRANCH_RE.test(op)) {
			const target = ops.find((o) => o.kind === "label");
			const inside = target && target.kind === "label" ? labels.get(target.name) : undefined;
			if (op === "ret" || op.startsWith("ret")) continue;
			if (op === "bl" || op === "blr" || op === "br") {
				for (let r = 0; r <= 7; r++) escape(st[r]);
				if (op === "blr" || op === "br") {
					const reg = ops.find((o) => o.kind === "reg");
					if (reg && reg.kind === "reg") escape(origin_of(reg.name));
				}
				if (op === "br") return all;
				if (op === "bl" || op === "blr") {
					for (let r = 0; r <= 18; r++) st[r] = Infinity;
					st[30] = Infinity;
					flow(i + 1, st);
				}
				continue;
			}
			if (inside === undefined) {
				// A tail branch out of the function.
				if (COND_RE.test(op)) flow(i + 1, st);
				continue;
			}
			flow(inside, st);
			if (COND_RE.test(op)) flow(i + 1, st);
			continue;
		}

		const is_store = STORE_RE.test(op);
		// x29/sp as a value: only the frame-address forms the model knows.
		let lowest = Infinity;
		for (let k = 0; k < ops.length; k++) {
			const o = ops[k];
			if (o.kind === "mem") {
				if (o.offset?.kind === "reg") {
					const r = gpr(o.offset.name);
					if (r !== null && (r === 29 || st[r] !== Infinity)) {
						escape(r === 29 ? -Infinity : st[r]);
					}
				}
				continue;
			}
			if (o.kind !== "reg") continue;
			if (o.name === "x29") {
				const frame_record =
					(op === "stp" || op === "ldp") &&
					k === 0 &&
					ops[2]?.kind === "mem" &&
					ops[2].base === "sp" &&
					ops[2].writeback !== undefined;
				if (frame_record || (op === "mov" && k === 0)) continue;
				if ((op === "add" || op === "sub") && k === 1 && ops[2]?.kind === "imm") {
					const v = Number(ops[2].value);
					lowest = Math.min(lowest, op === "add" ? v : -v);
					continue;
				}
				if (op === "mov" && k === 1) {
					lowest = Math.min(lowest, 0);
					continue;
				}
				return all;
			}
		}
		const defs =
			op === "bic" || op === "bics" ? [ops[0]?.kind === "reg" ? ops[0].name : ""] : exact_defs(ins);
		const def_set = new Set(defs);
		for (const r of reads_of(ins)) {
			const g = gpr(r);
			if (g === null || g === 29) continue;
			if (st[g] === Infinity) continue;
			// A memory base is an access, not a use of the address.
			const as_base = ops.some((o) => o.kind === "mem" && o.base === r);
			const as_other = ops.some(
				(o, k) =>
					o.kind === "reg" && o.name === r && !(k === 0 && def_set.has(r) && !RMW_RE.test(op)),
			);
			if (as_base && !as_other) continue;
			if (is_store) {
				escape(st[g]);
				continue;
			}
			lowest = Math.min(lowest, st[g]);
		}
		if (RMW_RE.test(op) && defs[0]) lowest = Math.min(lowest, origin_of(defs[0]));
		let gpr_def = false;
		for (const d of defs) {
			const g = gpr(d);
			if (g === null) continue;
			// `sub/add sp, sp, #k` (frame sizing) keeps sp a frame address;
			// `mov x29, sp` sets the frame up.
			if (g === SP || g === 29) {
				if (g === SP) st[SP] = -Infinity;
				gpr_def = true;
				continue;
			}
			gpr_def = true;
			st[g] = is_store ? Infinity : lowest;
		}
		// A frame address moved into a non-GPR register leaves the model.
		if (!gpr_def && !is_store && lowest !== Infinity && defs.length > 0) escape(lowest);
		// Writeback keeps the base a frame address when it was one.
		for (const o of ops) {
			if (o.kind === "mem" && o.writeback !== undefined) {
				const g = gpr(o.base);
				if (g !== null && g !== SP && g !== 29) st[g] = before[i]![g];
			}
		}
		flow(i + 1, st);
	}
	return { escape_from, before };
}
