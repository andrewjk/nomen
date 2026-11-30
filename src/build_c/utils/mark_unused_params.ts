import type BuildStatus from "../BuildStatus.ts";

/**
 * `-Wunused-parameter` hygiene: a body that never names a parameter (a
 * monomorph whose `#if` arm folded away for this T, an empty default
 * method, a raw C body that ignores `self`) gets a `(void)p;` for it. The
 * names come from the emitted signature (so hidden params like `_ret_has`
 * and `<p>_has` are covered too); a word-match over the body text is
 * conservative — a stray mention only skips the cast.
 */
export default function mark_unused_params(
	signature: string,
	body_start: number,
	status: BuildStatus,
): void {
	if (status.code.length < body_start) return;
	const open = signature.indexOf("(");
	const close = signature.lastIndexOf(")");
	if (open < 0 || close <= open) return;
	const parts: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of signature.slice(open + 1, close)) {
		if (ch === "(") depth++;
		if (ch === ")") depth--;
		if (ch === "," && depth === 0) {
			parts.push(cur);
			cur = "";
		} else {
			cur += ch;
		}
	}
	parts.push(cur);
	// A folded-away `#if 0` arm (a raw block for another target) names the
	// params without using them.
	const body = status.code.slice(body_start).replace(/^#if 0$[\s\S]*?^#endif$/gm, "");
	let casts = "";
	for (const part of parts) {
		const fn_ptr = part.match(/\(\s*\*\s*([A-Za-z_]\w*)\s*\)/);
		const plain = part.trim().match(/([A-Za-z_]\w*)\s*(\[[^\]]*\]\s*)*$/);
		const name = fn_ptr ? fn_ptr[1] : plain?.[1];
		if (!name || name === "void" || part.trim() === name) continue;
		if (!new RegExp(`\\b${name}\\b`).test(body)) casts += `(void)${name};\n`;
	}
	if (casts) {
		status.code = status.code.slice(0, body_start) + casts + status.code.slice(body_start);
	}
}
