import type CheckStatus from "../CheckStatus.ts";

const ids = new WeakMap<object, number>();
let next_id = 1;

function id_of(value: object | undefined): number {
	if (!value) return 0;
	let id = ids.get(value);
	if (id === undefined) ids.set(value, (id = next_id++));
	return id;
}

/** The sets of visible types seen so far, per compile (every clone of a
 *  status shares its `errors`). */
const seen = new WeakMap<object, Set<string>>();

/**
 * Whether the types visible to `status` differ from every set this compile
 * already synthesized methods for. Each block asks, and most add no types:
 * walking every struct again for each one made checking quadratic. The lists
 * only grow at the end (or are cut back to an earlier length), so their
 * lengths and last entries tell two sets apart.
 */
export function visible_types_changed(status: CheckStatus): boolean {
	const key = [status.structs, status.enums, status.traits, status.bitsets]
		.map((list) => `${list.length}:${id_of(list[list.length - 1])}`)
		.join(" ");
	let keys = seen.get(status.errors);
	if (!keys) seen.set(status.errors, (keys = new Set()));
	if (keys.has(key)) return false;
	keys.add(key);
	return true;
}
