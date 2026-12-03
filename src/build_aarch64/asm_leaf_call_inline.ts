import { join_lines, split_lines } from "../build_common/asm_lines.ts";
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
const PROLOGUE_RE = /^(str x(19|2[0-8]), \[sp, #-16\]!|sub sp, sp, #\d+)$/;
// Epilogue lines after the body.
const EPILOGUE_RE = /^(add sp, sp, #\d+|ldr x(19|2[0-8]), \[sp\], #16|ldp x29, x30, \[sp\], #16)$/;
// v8–v15 (d8–d15) are callee-saved too.
const FORBIDDEN_REG_RE = /\b(sp|x29|x30|[xw]18|[xw]19|[xw]2[0-8]|fp|lr|[vqdshb](8|9|1[0-5]))\b/;
const BRANCH_RE = /^(b|bl|blr|br|ret|svc|cbn?z|tbn?z|b\.\w+)\b/;

function strip(line: string): string {
	return line.replace(/\/\/.*$/, "").trim();
}

/** x19 (the parked self) → x0, when nothing in the body writes either:
 *  then x0 still holds self wherever the body reads x19, and the value it
 *  leaves in x0 is self, exactly as the standalone call would return. */
function rename_self(body: string[]): string[] | undefined {
	for (const line of body) {
		const m = /^(\w+)\s+([xw]\d+)(?:, ([xw]\d+))?/.exec(line);
		if (!m || /^(str\w*|stp|stur\w*|cmp|cmn|tst|ccmp|ccmn|prfm)$/.test(m[1])) continue;
		const dests = [m[2], m[1] === "ldp" ? m[3] : undefined];
		if (dests.some((d) => d !== undefined && /^[xw](0|19)$/.test(d))) return undefined;
	}
	return body.map((l) => l.replace(/\b([xw])19\b/g, (_m, p) => `${p}0`));
}

/** The straight-line body of the function whose frame push is at `p`, or
 *  undefined when it doesn't qualify. */
function leaf_body(lines: string[], p: number): string[] | undefined {
	let i = p + 1;
	// A method prologue parks self: `mov x19, x0`. The body may then read
	// x19 as self, which becomes x0 at the call site (checked below).
	let self_park = false;
	for (; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (t === "") continue;
		if (t === "mov x29, sp") break;
		if (t === "mov x19, x0") {
			self_park = true;
			continue;
		}
		if (!PROLOGUE_RE.test(t)) return undefined;
	}
	if (i >= lines.length) return undefined;
	const body: string[] = [];
	for (i = i + 1; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (t === "") continue;
		// The standalone return label, or a branch to it as the last body
		// line: both end the body.
		if (/^\.return_[\w.$]*:$/.test(t)) break;
		if (/^b \.return_[\w.$]*$/.test(t)) continue;
		if (EPILOGUE_RE.test(t)) break;
		if (t.endsWith(":") || t.startsWith(".")) return undefined;
		if (BRANCH_RE.test(t)) return undefined;
		if (FORBIDDEN_REG_RE.test(self_park ? t.replace(/\b[xw]19\b/g, "") : t)) return undefined;
		body.push(t);
		if (body.length > MAX_BODY) return undefined;
	}
	// The rest must be a clean epilogue ending in `ret`.
	for (; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (t === "" || /^\.return_[\w.$]*:$/.test(t)) continue;
		if (t === "ret") return self_park ? rename_self(body) : body;
		if (!EPILOGUE_RE.test(t)) return undefined;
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
			const st = new RegExp(`^(str|strb|strh) ${m[1]}${m[2]}, (\\[.*)$`).exec(next);
			if (st && !reg_re.test(st[2]) && !read_later(body, k + 2, m[2], reg_re)) {
				out.push(`${st[1]} ${m[1]}zr, ${st[2]}`);
				k++;
				continue;
			}
		}
		out.push(body[k]);
	}
	return out;
}

export function inline_tiny_leaf_calls(code: string): string {
	return join_lines(inline_tiny_leaf_calls_lines(split_lines(code)));
}

/** inline_tiny_leaf_calls over lines: returns `input` itself when nothing changed. */
export function inline_tiny_leaf_calls_lines(input: string[]): string[] {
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
		if (t === STP_FRAME && names.length > 0) {
			const body = leaf_body(lines, i);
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
		lines[i] = zero_stores(body).join("\n");
		changed = true;
	}
	return changed ? lines : input;
}
