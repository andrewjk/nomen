import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { line_ends_straight_line } from "./asm_classify.ts";
/**
 * Tiny leaf call inlining.
 *
 * A synthesized default constructor such as binarytrees' `TreeNode_init`
 * is four stores behind a full frame:
 *
 *     TreeNode_init:
 *     stp x29, x30, [sp, #-16]!
 *     str x19, [sp, #-16]!
 *     mov x29, sp
 *     str xzr, [x0]
 *     mov x9, #1
 *     str x9, [x0]
 *     mov x1, #0
 *     str x1, [x0, #8]
 *     mov x1, #0
 *     str x1, [x0, #16]
 *     .return_TreeNode_init:
 *     ldr x19, [sp], #16
 *     ldp x29, x30, [sp], #16
 *     ret
 *
 * and is reached from some fifteen emitters (`bl ${name}_init`), so
 * splicing at the AST level would mean touching every one of them.
 * Instead, this pass replaces each `bl F` with F's body when the body is
 * straight-line (no label, branch, call or directive), at most
 * MAX_BODY instructions, and names no sp, x29, x30, x18 or callee-saved
 * register (v8–v15 included). The caller already treats the `bl` as clobbering every
 * caller-saved register, the flags and x30, so a body that writes only
 * caller-saved registers is a sound replacement; x0 (the result) is left
 * exactly as the callee's `ret` would leave it.
 *
 * The definition stays: other code may take its address or call it from
 * a function this pass doesn't see.
 */

const MAX_BODY = 10;
const STP_FRAME = "stp x29, x30, [sp, #-16]!";
// Prologue lines between the frame-record push and `mov x29, sp`.
// (A method on a string saves the x19/x20 pair its fat self may use.)
const PROLOGUE_RE =
	/^(str x(19|2[0-8]), \[sp, #-16\]!|stp x19, x20, \[sp, #-16\]!|sub sp, sp, #\d+)$/;
// Epilogue lines after the body.
const EPILOGUE_RE =
	/^(add sp, sp, #\d+|ldr x(19|2[0-8]), \[sp\], #16|ldp x19, x20, \[sp\], #16|ldp x29, x30, \[sp\], #16)$/;
// v8–v15 (d8–d15) are callee-saved too.
const FORBIDDEN_REG_RE = /\b(sp|x29|x30|[xw]18|[xw]19|[xw]2[0-8]|fp|lr|[vqdshb](8|9|1[0-5]))\b/;
const FRAME_STORE_RE = /^(str|strb|strh|stp|stur)\s+[^[]*\[x29(, #\d+)?\]$/;

function strip(line: string): string {
	return line.replace(/\/\/.*$/, "").trim();
}

/** A parked register → the argument register it was parked from (x19 →
 *  x0 for self, x20 → x1 for a string self's length), when nothing in the
 *  body writes the parked register and nothing reads it after the body
 *  first writes the argument register: then the argument register still
 *  holds the parked value wherever the body reads it. The value left in
 *  the argument register is the body's own (or the parked value, when the
 *  body never writes it), exactly as the standalone call would leave it. */
function rename_park(body: string[], parked: string, arg: string): string[] | undefined {
	const parked_re = new RegExp(`\\b[xw]${parked}\\b`);
	let arg_written = false;
	for (const line of body) {
		const m = /^(\w+)\s+([xw]\d+)(?:, ([xw]\d+))?/.exec(line);
		if (arg_written && parked_re.test(line)) return undefined;
		if (!m || /^(str\w*|stp|stur\w*|cmp|cmn|tst|ccmp|ccmn|prfm)$/.test(m[1])) continue;
		const dests = [m[2], m[1] === "ldp" ? m[3] : undefined];
		if (dests.some((d) => d !== undefined && d.slice(1) === parked)) return undefined;
		if (dests.some((d) => d !== undefined && d.slice(1) === arg)) arg_written = true;
	}
	return body.map((l) =>
		l.replace(new RegExp(`\\b([xw])${parked}\\b`, "g"), (_m, p) => `${p}${arg}`),
	);
}

/** The straight-line body of the function whose frame push is at `p`, or
 *  undefined when it doesn't qualify. */
function leaf_body(lines: string[], p: number): string[] | undefined {
	let i = p + 1;
	// A method prologue parks self: `mov x19, x0`. The body may then read
	// x19 as self, which becomes x0 at the call site (checked below).
	let self_park = false;
	// A string self also parks its length: `mov x20, x1`.
	let len_park = false;
	for (; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (t === "") continue;
		if (t === "mov x29, sp") break;
		if (t === "mov x19, x0") {
			self_park = true;
			continue;
		}
		if (t === "mov x20, x1" && self_park) {
			len_park = true;
			continue;
		}
		if (!PROLOGUE_RE.test(t)) return undefined;
	}
	if (i >= lines.length) return undefined;
	const body: string[] = [];
	// After a branch to the return label (a raw block's own return), the
	// lines up to that label never run: leave them out of the copy.
	let returned = false;
	for (i = i + 1; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (t === "") continue;
		if (/^\.return_[\w.$]*:$/.test(t)) break;
		if (t.endsWith(":")) return undefined;
		if (returned) continue;
		if (/^b \.return_[\w.$]*$/.test(t)) {
			returned = true;
			continue;
		}
		if (EPILOGUE_RE.test(t)) break;
		if (t.endsWith(":") || t.startsWith(".")) return undefined;
		if (line_ends_straight_line(t)) return undefined;
		// A store into the callee's own frame is dead once the frame is gone
		// (the argument spills the emitter makes before a later pass drops
		// them); any other use of x29, a load included, is refused below.
		if (FRAME_STORE_RE.test(t)) continue;
		let probe = t;
		if (self_park) probe = probe.replace(/\b[xw]19\b/g, "");
		if (len_park) probe = probe.replace(/\b[xw]20\b/g, "");
		if (FORBIDDEN_REG_RE.test(probe)) return undefined;
		body.push(t);
		// (The limit applies after zero_stores and tidy_body below; a constructor's
		// `mov x1, #0` / `str x1, ..` pairs each fold to one store.)
		if (body.length > 2 * MAX_BODY) return undefined;
	}
	// The rest must be a clean epilogue ending in `ret`.
	for (; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (t === "" || /^\.return_[\w.$]*:$/.test(t)) continue;
		if (t === "ret") {
			let out: string[] | undefined = body;
			if (self_park) out = rename_park(out, "19", "0");
			if (out && len_park) out = rename_park(out, "20", "1");
			if (out) out = tidy_body(zero_stores(out));
			return out && out.length <= MAX_BODY ? out : undefined;
		}
		if (!EPILOGUE_RE.test(t)) return undefined;
	}
	return undefined;
}

/** The body of a function emitted without a frame (`// no stack needed`):
 *  straight-line instructions from line `i` to its `ret`, under the same
 *  rules as leaf_body; undefined when it doesn't qualify. */
function frameless_body(lines: string[], i: number): string[] | undefined {
	const body: string[] = [];
	// As in leaf_body: nothing between a branch to the return label and the
	// label runs.
	let returned = false;
	for (; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (/^\.return_[\w.$]*:$/.test(t)) {
			returned = false;
			continue;
		}
		if (t.endsWith(":")) return undefined;
		if (t === "" || returned) continue;
		if (/^b \.return_[\w.$]*$/.test(t)) {
			returned = true;
			continue;
		}
		if (t === "ret") {
			const out = tidy_body(zero_stores(body));
			return out.length <= MAX_BODY ? out : undefined;
		}
		if (t.endsWith(":") || t.startsWith(".")) return undefined;
		if (line_ends_straight_line(t) || FORBIDDEN_REG_RE.test(t)) return undefined;
		body.push(t);
		if (body.length > 2 * MAX_BODY) return undefined;
	}
	return undefined;
}

/** Whether register number `n` is read at or after `from`, before a plain
 *  `mov` redefines it. */
function read_later(body: string[], from: number, n: string, reg_re: RegExp): boolean {
	const redef = new RegExp(`^(mov [xw]${n}, (#-?\\d+|[xw]zr)|ldr [xw]${n}, =-?\\d+)$`);
	for (let k = from; k < body.length; k++) {
		if (redef.test(body[k])) return false;
		if (reg_re.test(body[k])) return true;
	}
	return false;
}

/** `mov xN, #0` (or `ldr xN, =0`) straight into `str xN, [..]` stores the zero register
 *  instead, when nothing later in the body reads xN (the call's clobber of
 *  xN covers the missing write). */
function zero_stores(body: string[]): string[] {
	const out: string[] = [];
	for (let k = 0; k < body.length; k++) {
		const m = /^(?:mov|ldr) ([xw])(\d+), [#=]0$/.exec(body[k]);
		const next = body[k + 1];
		if (m && next !== undefined) {
			const reg_re = new RegExp(`\\b[xw]${m[2]}\\b`);
			// Either view of the register (`mov x1, #0` / `strb w1, ..`).
			const st = new RegExp(`^(str|strb|strh) ([xw])${m[2]}, (\\[.*)$`).exec(next);
			if (st && !reg_re.test(st[3]) && !read_later(body, k + 2, m[2], reg_re)) {
				out.push(`${st[1]} ${st[2]}zr, ${st[3]}`);
				k++;
				continue;
			}
		}
		out.push(body[k]);
	}
	return out;
}

const MOV_IMM_RE = /^(?:mov|ldr) ([xw])(\d+), [#=](-?\d+)$/;
// A store that writes no register (no pre/post-index writeback).
const PLAIN_STORE_RE = /^(str|strb|strh|stp|stur)\s[^!]*\]$/;
const STR_X_RE = /^str (x\d+|xzr), \[(x\d+)(?:, #(-?\d+))?\]$/;

/** A body's re-materialized constants and adjacent word stores, tidied: a
 *  `mov xN, #imm` (or `ldr xN, =imm`, the emitter's form for constants a
 *  later pass turns into moves) that repeats the constant xN already holds
 *  goes (only
 *  plain stores and other constant moves since the last one, so nothing
 *  else can have written xN); then two `str`s of whole x registers to
 *  consecutive words off the same base become one `stp`. A constructor
 *  that sets several fields to the same default (`mov x1, #-1` before each
 *  store) shrinks to one move and paired stores, so it fits MAX_BODY. No
 *  register's final value changes. */
function tidy_body(body: string[]): string[] {
	if (!leaf_tidy_on) return body;
	const deduped: string[] = [];
	const known = new Map<string, string>();
	for (const line of body) {
		const m = MOV_IMM_RE.exec(line);
		if (m) {
			const value = `${m[1]}${m[3]}`;
			if (known.get(m[2]) === value) continue;
			known.set(m[2], value);
		} else if (!PLAIN_STORE_RE.test(line)) {
			known.clear();
		}
		deduped.push(line);
	}
	const out: string[] = [];
	for (let k = 0; k < deduped.length; k++) {
		const a = STR_X_RE.exec(deduped[k]);
		const b = k + 1 < deduped.length ? STR_X_RE.exec(deduped[k + 1]) : null;
		if (a && b && a[2] === b[2]) {
			const off = Number(a[3] ?? 0);
			if (Number(b[3] ?? 0) === off + 8 && off % 8 === 0 && off >= -512 && off <= 504) {
				out.push(`stp ${a[1]}, ${b[1]}, [${a[2]}${off === 0 ? "" : `, #${off}`}]`);
				k++;
				continue;
			}
		}
		out.push(deduped[k]);
	}
	return out;
}

let leaf_inline_on = true;
let leaf_tidy_on = true;

/** Kill-switch for tidy_body (repeated-constant moves and store pairing in
 *  a spliced body). */
export function set_leaf_body_tidy_enabled(enabled: boolean): void {
	leaf_tidy_on = enabled;
}

/** Kill-switch, for tests that pin a call's marshalling shape. */
export function set_leaf_call_inline_enabled(enabled: boolean): void {
	leaf_inline_on = enabled;
}

export function inline_tiny_leaf_calls(code: string): string {
	return join_lines(inline_tiny_leaf_calls_lines(split_lines(code)));
}

/** inline_tiny_leaf_calls over lines: returns `input` itself when nothing changed. */
export function inline_tiny_leaf_calls_lines(input: string[]): string[] {
	if (!leaf_inline_on) return input;
	if (!input.some((l, i) => i > 0 && l.startsWith("bl "))) return input;
	const lines = input.slice();
	// Name (and its `_name` alias) → body, for every qualifying function.
	const bodies = new Map<string, string[]>();
	const defined = new Map<string, number>();
	let names: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "") continue;
		const label = /^([\w.$]+):$/.exec(t);
		if (label) {
			names.push(label[1]);
			defined.set(label[1], (defined.get(label[1]) ?? 0) + 1);
			continue;
		}
		const alias = /^([\w.$]+) = ([\w.$]+)$/.exec(t);
		if (alias) {
			names.push(alias[1]);
			continue;
		}
		if (t.startsWith(".globl") || t.startsWith(".p2align") || t.startsWith(".align")) continue;
		if (t.startsWith("//")) continue;
		if (names.length > 0) {
			const body = t === STP_FRAME ? leaf_body(lines, i) : frameless_body(lines, i);
			if (body) for (const n of names) bodies.set(n, body);
		}
		names = [];
	}
	if (bodies.size === 0) return input;
	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		const m = /^bl ([\w.$]+)$/.exec(lines[i].trim());
		if (!m) continue;
		const body = bodies.get(m[1]);
		// A name defined twice (local labels reused per function) is
		// ambiguous: leave the call.
		if (!body || (defined.get(m[1]) ?? 1) > 1) continue;
		lines[i] = body.join("\n");
		changed = true;
	}
	return changed ? lines : input;
}
