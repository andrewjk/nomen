/**
 * Epilogue duplication at jumps to the return.
 *
 * A return in the middle of a function jumps to the shared epilogue:
 *
 *     add x0, x0, x23                 add x0, x0, x23
 *     b L.return_0              →     ldp x24, x23, [sp], #32
 *     …                               ldp x29, x30, [sp], #16
 *     L.return_0:                     ret
 *     ldp x24, x23, [sp], #32
 *     ldp x29, x30, [sp], #16
 *     ret
 *
 * On a path that returns often (fibonacci's `n < 2` case, about half of
 * its calls), the taken jump costs a fetch redirect that the copy does
 * not; C compilers duplicate the same way.
 *
 * Sound by construction: an unconditional `b L` executes exactly the code
 * at L, so when that code is a short straight run ending in `ret`
 * (frame and register restores off sp, nothing else, no label inside),
 * the copy in place of the jump does the same thing. The label stays for
 * its other entries.
 */

const MAX_EPILOGUE = 6;
const RESTORE_RE =
	/^(ldp [xd]\d+, [xd]\d+, \[sp(?:, #\d+)?\](?:, #\d+)?|ldr [xd]\d+, \[sp(?:, #\d+)?\](?:, #\d+)?|add sp, sp, #\d+|mov sp, x29)$/;

const strip = (t: string): string => {
	const c = t.indexOf("//");
	return (c < 0 ? t : t.slice(0, c)).trim();
};

export function duplicate_epilogues_lines(input: string[]): string[] {
	// Label -> its epilogue body (restores + ret), when it is one.
	const epilogues = new Map<string, string[]>();
	// A label defined twice (two functions' text) is ambiguous: skip it.
	const seen = new Map<string, number>();
	for (const l of input) {
		const m = /^([\w.$]+):$/.exec(strip(l));
		if (m) seen.set(m[1], (seen.get(m[1]) ?? 0) + 1);
	}
	for (let i = 0; i < input.length; i++) {
		const m = /^([\w.$]+):$/.exec(strip(input[i]));
		if (!m || seen.get(m[1]) !== 1) continue;
		const body: string[] = [];
		let ok = false;
		for (let j = i + 1; j < input.length && body.length <= MAX_EPILOGUE; j++) {
			const t = strip(input[j]);
			if (!t) continue;
			if (t === "ret") {
				body.push(t);
				ok = true;
				break;
			}
			if (!RESTORE_RE.test(t)) break;
			body.push(t);
		}
		if (ok && body.length <= MAX_EPILOGUE + 1) epilogues.set(m[1], body);
	}
	if (epilogues.size === 0) return input;
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const m = /^b ([\w.$]+)$/.exec(strip(input[i]));
		if (!m) continue;
		const body = epilogues.get(m[1]);
		if (!body) continue;
		out ??= input.slice();
		out[i] = body.join("\n");
	}
	return out ?? input;
}
