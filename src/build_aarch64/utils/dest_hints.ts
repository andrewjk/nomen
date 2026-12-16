import type BuildStatus from "../../build_c/BuildStatus.ts";

/**
 * Run `fn` with the assignment destination hints (int_dest_hint,
 * float_dest_hint) set aside, then put back whatever was set.
 *
 * A hint lets the ROOT operator of an assignment's value write straight into
 * the target's register; the assignment then skips its writeback `mov`. A
 * value-producing `if`/`match`/`switch` has no single root: the first
 * operator in one arm would take the hint and write the target, while an arm
 * ending in a call left its result in x0 — and the skipped writeback lost it
 * (`r = (switch { case c -> (r ^ r) case _ -> f(x) })` kept r's old value;
 * found by test/differential). Parked here, the hint stays unused, so the
 * assignment writes back from x0 on every path.
 */
export function with_dest_hints_parked<R>(status: BuildStatus, fn: () => R): R {
	const int_hint = status.int_dest_hint;
	const float_hint = status.float_dest_hint;
	status.int_dest_hint = undefined;
	status.float_dest_hint = undefined;
	try {
		return fn();
	} finally {
		status.int_dest_hint = int_hint;
		status.float_dest_hint = float_hint;
	}
}
