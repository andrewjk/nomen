/**
 * Direct foreign calls: a call to a pass-through `foreign func` adapter
 * calls the C symbol itself.
 *
 *     bl foreign_memcpy            →      bl _memcpy
 *
 *   foreign_memcpy:
 *     stp x29, x30, [sp, #-16]!
 *     mov x29, sp
 *     bl _memcpy
 *     ldp x29, x30, [sp], #16
 *     ret
 *
 * build_foreign.ts emits an adapter per `foreign func` that converts the
 * Nomen call ABI to the C one. When there is nothing to convert — no
 * argument moves (no string before another parameter), no float argument,
 * not variadic, and no result fixup (not a string, not a float) — the
 * adapter only forwards: the registers the symbol sees, and the ones the
 * caller gets back, are exactly the ones at the call. The adapter's frame
 * then costs a call, a return and a frame-record push/pop on every
 * StringBuilder append and allocation.
 *
 * Soundness:
 * - the adapter is registered here only when its body is the bare forward
 *   (build_foreign.ts decides, from the same facts it emits from);
 * - both forms clobber the same registers (all caller-saved ones: the
 *   adapter's body is a call), and the frame-record push leaves sp's
 *   alignment as it was, so the symbol sees the same sp;
 * - only direct `bl LABEL` lines change: the adapter stays defined for any
 *   address-taken use (`adr`) and for other objects (the `_LABEL` alias);
 * - a label registered twice with different symbols is not rewritten.
 * The symbol's argument reads are already registered for the asm passes'
 * call liveness (register_foreign_arg_reads in build_foreign.ts), and the
 * passes already handle direct libc calls (`bl _memcpy`) everywhere.
 *
 * Kill switch: `set_foreign_direct_calls_enabled(false)`.
 */

let foreign_direct_on = true;

export function foreign_direct_calls_enabled(): boolean {
	return foreign_direct_on;
}

export function set_foreign_direct_calls_enabled(on: boolean): void {
	foreign_direct_on = on;
}

/** Adapter label → the C symbol it forwards to (null: conflicting records). */
let passthrough = new Map<string, string | null>();

export function reset_passthrough_foreign(): void {
	passthrough = new Map();
}

/** Record that the adapter at `label` is a bare forward to `symbol`. */
export function register_passthrough_foreign(label: string, symbol: string): void {
	const prev = passthrough.get(label);
	if (prev === undefined) passthrough.set(label, symbol);
	else if (prev !== symbol) passthrough.set(label, null);
}

const BL_RE = /^(\s*)bl ([\w.$]+)(\s*(?:\/\/.*)?)$/;

/** Direct foreign calls over lines: returns `input` itself when nothing changed. */
export function foreign_direct_calls_lines(input: string[]): string[] {
	if (!foreign_direct_on || passthrough.size === 0) return input;
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const line = input[i];
		if (!line.includes("bl ")) continue;
		const m = BL_RE.exec(line);
		if (!m) continue;
		const symbol = passthrough.get(m[2]);
		if (!symbol) continue;
		out ??= input.slice();
		out[i] = `${m[1]}bl ${symbol}${m[3]}`;
	}
	return out ?? input;
}
