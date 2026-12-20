import { join_lines, split_lines } from "./asm_lines.ts";
/**
 * A tiny constant-propagation peephole over monomorphized raw aarch64
 * assembly (`#raw` blocks selected for aarch64, after T → concrete-type substitution).
 *
 * Raw library code is written generically: `mov x3, #T_SIZE` followed by a
 * runtime width dispatch (`cmp x3, #8 / b.gt … / cmp x3, #1 / b.eq …`).
 * After substitution T_SIZE is a literal, so every dispatched branch has a
 * compile-time outcome — but as TEXT, so nothing folds it. This pass tracks
 * `mov <reg>, #<imm>` definitions per basic block and:
 *
 *   - folds `cmp <reg>, #<imm>` + following `b.<cond> <label>` when the
 *     comparison's outcome is known: never-taken branches are dropped,
 *     always-taken ones become unconditional `b <label>`,
 *   - rewrites `madd <d>, <n>, <m>, xzr` / `mul <d>, <n>, <m>` as
 *     `lsl <d>, <n>, #<log2>` when `<m>` is a known power-of-two constant
 *     (the element-stride multiply in every load_T/store_T body).
 *
 * Soundness: a register's definition is only tracked from its immediate
 * `mov` to its next write; the map is cleared at labels (jump targets may
 * arrive with different values), at unconditional branches, at calls
 * (`bl`/`blr` clobber the caller-saved set), and at any instruction form we
 * do not model. Dead code left behind dropped branches (e.g. the
 * width-matched tails and the memcpy copy path) stays in place — it is
 * unreachable, and removing it would require a full reachability pass.
 * Comments (`// …`) are ignored.
 */

const REG = /^[wx][0-9]+$/;
const COND_OPS = new Set(["eq", "ne", "gt", "ge", "lt", "le", "hi", "hs", "lo", "ls", "al"]);
// Any label form: symbol labels (`foo:` / `.Lx:`), numeric local labels
// (`1:`, used by aarch64 raw blocks), and label+data lines
// (`_str_1: .asciz "..."`). All are join points — tracked constants from a
// preceding block don't hold for a jump arriving at the label.
const ANY_LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;

// Instructions that end the life of a cmp's flags along the fall-through
// path (they set flags, or leave the straight line).
const FLAG_ENDERS = new Set([
	"cmp",
	"cmn",
	"tst",
	"ccmp",
	"ccmn",
	"adds",
	"subs",
	"ands",
	"bics",
	"fcmp",
	"b",
	"bl",
	"blr",
	"br",
	"ret",
]);
// Instructions that read nzcv (b.cond is matched by prefix).
const FLAG_READERS = new Set([
	"csel",
	"csinc",
	"csinv",
	"csneg",
	"cset",
	"csetm",
	"cinc",
	"cinv",
	"cneg",
	"adc",
	"adcs",
	"sbc",
	"sbcs",
	"ngc",
	"ngcs",
	"ccmp",
	"ccmn",
	"fccmp",
	"fcsel",
	"mrs",
]);

function split_comment(line: string): string {
	return line.replace(/\/\/.*$/, "");
}

/** Does `a <cond> b` hold? (signed semantics; immediates here are small.) */
function cond_holds(cond: string, a: number, b: number): boolean {
	switch (cond) {
		case "eq":
			return a === b;
		case "ne":
			return a !== b;
		case "gt":
			return a > b;
		case "ge":
			return a >= b;
		case "lt":
			return a < b;
		case "le":
			return a <= b;
		case "hi":
			return a > b;
		case "hs":
			return a >= b;
		case "lo":
			return a < b;
		case "ls":
			return a <= b;
		case "al":
			return true;
		default:
			return false;
	}
}

function is_pow2(n: number): number | undefined {
	// Not a bit test: `&` would truncate a constant above 32 bits.
	const log = n > 0 ? Math.log2(n) : -1;
	return Number.isInteger(log) && 2 ** log === n ? log : undefined;
}

export function fold_asm_constants(asm: string): string {
	return join_lines(fold_asm_constants_lines(split_lines(asm)));
}

/** fold_asm_constants over lines (read only; returns a fresh array). */
export function fold_asm_constants_lines(lines: string[]): string[] {
	const out: string[] = [];
	const defs = new Map<string, number>();

	const clear = () => defs.clear();
	/** Forget register `name` in both widths: `w0` is the low half of `x0`. */
	const forget = (name: string) => {
		defs.delete(`x${name.slice(1)}`);
		defs.delete(`w${name.slice(1)}`);
	};
	/** Invalidate the destination register of a general instruction. */
	const invalidate_dest = (ops: string, mn = "") => {
		// Nothing to invalidate: skip the operand split (runs per line).
		if (defs.size === 0) return;
		const comma = ops.indexOf(",");
		const first = (comma === -1 ? ops : ops.slice(0, comma)).trim();
		if (first && REG.test(first)) forget(first);
		// A load pair and the atomics write a second register, and a
		// writeback address is written too.
		if (mn === "ldp" || mn === "ldaddal" || mn === "swpal" || /\](!|\s*,)/.test(ops)) {
			for (const r of ops.match(/\b[wx]\d+\b/g) ?? []) forget(r);
		}
	};

	let i = 0;
	while (i < lines.length) {
		const raw_line = lines[i];
		const line = split_comment(raw_line).trim();
		if (!line) {
			out.push(raw_line);
			i++;
			continue;
		}

		// Label or assembler directive: a possible join point — drop all
		// tracked constants.
		if (ANY_LABEL_RE.test(line) || line.startsWith(".")) {
			clear();
			out.push(raw_line);
			i++;
			continue;
		}

		// The mnemonic run may contain dots (`b.eq`, `b.gt`, …). Capturing the
		// dotted form whole keeps conditional branches (`b.cond`) distinct from
		// the unconditional `b` below — a `b.cond` writes no registers, so the
		// tracked constant map must survive it (Buffer.shift's width dispatch
		// follows an in-body `cmp x5, x6 / b.eq` early-exit and would never
		// fold if the `b.eq` cleared it).
		const m = /^([A-Za-z.][\w.]*)\s*(.*)$/.exec(line);
		if (!m) {
			clear();
			out.push(raw_line);
			i++;
			continue;
		}
		const mn = m[1];
		const ops = m[2].trim();

		// Calls / unconditional branches / returns: nothing after is in the
		// same straight-line block as the constants before.
		if (mn === "bl" || mn === "blr" || mn === "b" || mn === "br" || mn === "ret") {
			clear();
			out.push(raw_line);
			i++;
			continue;
		}

		if (mn === "mov") {
			const mm = /^([wx][0-9]+)\s*,\s*#(-?\d+)$/.exec(ops);
			if (mm) {
				forget(mm[1]);
				defs.set(mm[1], parseInt(mm[2], 10));
				out.push(raw_line);
				i++;
				continue;
			}
			invalidate_dest(ops);
			out.push(raw_line);
			i++;
			continue;
		}

		if (mn === "cmp") {
			const cm = /^([wx][0-9]+)\s*,\s*#(-?\d+)$/.exec(ops);
			if (cm && defs.has(cm[1])) {
				const a = defs.get(cm[1])!;
				const b = parseInt(cm[2], 10);
				// Collect the RUN of consecutive conditional branches that
				// decide on this comparison (blank/comment lines skipped).
				// Every b.cond in the run has a known outcome given the cmp
				// result, so the whole run — and the cmp itself — folds
				// together. This matters for dispatches like Array.set's
				// `b.eq .L8 / b.gt .Lcopy` pair: both test the SAME cmp, so
				// dropping the cmp with only the first branch would leave the
				// second reading stale flags.
				const run: { cond: string; label: string; line_idx: number }[] = [];
				let j = i + 1;
				while (j < lines.length) {
					const t = split_comment(lines[j]).trim();
					if (!t) {
						j++;
						continue;
					}
					const bm = /^b\.(\w+)\s+(\S+)$/.exec(t);
					if (bm && COND_OPS.has(bm[1])) {
						run.push({ cond: bm[1], label: bm[2], line_idx: j });
						j++;
						continue;
					}
					break;
				}
				// Safe-follower check: after dropping the cmp, execution
				// continues past the run, and nothing there may read the
				// now-unset flags. Scan forward: a flag-setting instruction, an
				// unconditional branch, a call or a return ends the cmp's
				// flags (the dispatch shapes branch to labels whose code
				// never reads flags it did not set); a flag reader first keeps
				// the cmp and run unfolded. Plain data-path instructions — the
				// width dispatch's `str x2, [x0]` default arm — pass through.
				if (run.length > 0) {
					let follower_safe = true;
					for (let k = run[run.length - 1].line_idx + 1; k < lines.length; k++) {
						const t = split_comment(lines[k]).trim();
						if (!t || ANY_LABEL_RE.test(t) || t.startsWith(".")) continue;
						const fmn = /^(\S+)/.exec(t)?.[1] ?? "";
						if (FLAG_ENDERS.has(fmn)) break;
						if (FLAG_READERS.has(fmn) || fmn.startsWith("b.")) {
							follower_safe = false;
							break;
						}
					}
					if (follower_safe) {
						for (const r of run) {
							if (cond_holds(r.cond, a, b)) {
								// First always-taken branch becomes an
								// unconditional b; anything after it in the
								// run is unreachable.
								out.push(`b ${r.label}`);
								break;
							}
						}
						// Never-taken branches (and lines after an
						// always-taken one) are dropped: advance past the run.
						i = run[run.length - 1].line_idx + 1;
						continue;
					}
				}
			}
			out.push(raw_line);
			i++;
			continue;
		}

		if (mn === "madd" || mn === "mul") {
			const parts = ops.split(",").map((p) => p.trim());
			if (parts.length === (mn === "madd" ? 4 : 3)) {
				const dest = parts[0];
				const srcs = [parts[1], parts[2]];
				const addend = mn === "madd" ? parts[3] : undefined;
				// madd folds only when the addend is zero (plain multiply).
				const addend_zero = mn === "madd" ? /^(x|w)zr$/.test(addend ?? "") : true;
				let folded = false;
				if (addend_zero && REG.test(dest)) {
					for (const [n_reg, m_reg] of [
						[srcs[0], srcs[1]],
						[srcs[1], srcs[0]],
					]) {
						const c = m_reg !== undefined && REG.test(m_reg) ? defs.get(m_reg) : undefined;
						const shift = c !== undefined ? is_pow2(c) : undefined;
						if (shift !== undefined && REG.test(n_reg) && !defs.has(n_reg)) {
							out.push(`lsl ${dest}, ${n_reg}, #${shift}`);
							forget(dest);
							i++;
							folded = true;
							break;
						}
					}
				}
				if (folded) continue;
			}
			invalidate_dest(ops);
			out.push(raw_line);
			i++;
			continue;
		}

		// Any other instruction: invalidate its destination if tracked
		// (AArch64 datapath ops are dest-first; stores write memory).
		if (!["str", "stp", "cmp", "tst", "ccmp", "ccmn", "cbz", "cbnz", "tbz", "tbnz"].includes(mn)) {
			invalidate_dest(ops, mn);
		} else if (defs.size > 0 && /\](!|\s*,)/.test(ops)) {
			// A store's writeback address.
			const base = /\[(x\d+)/.exec(ops);
			if (base) forget(base[1]);
		}
		out.push(raw_line);
		i++;
	}

	return out;
}
