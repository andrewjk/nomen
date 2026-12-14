import type RootNode from "../nodes/RootNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";

interface SlotStatus {
	root: unknown;
	traits: TraitNode[];
}

/**
 * The trait names a struct's `_<Struct>_traits` table holds, in slot order
 * (after the destroy slot at index 0). Library traits come first, sorted by
 * name, whether or not this program links them; the program's own traits
 * follow in declaration order. Separately compiled objects against the same
 * library (the prebuilt test System objects, a user TU) therefore agree on
 * every library trait's slot — numbering by link order made a `Control`
 * dispatch read another trait's slot when the two sides linked different
 * library files.
 */
export function trait_slot_names(status: SlotStatus): string[] {
	const fixed = (status.root as RootNode | undefined)?.trait_slot_names ?? [];
	const seen = new Set(fixed);
	const names = [...fixed];
	for (const t of status.traits) {
		if (seen.has(t.name)) continue;
		seen.add(t.name);
		names.push(t.name);
	}
	return names;
}

/** The slot index (0-based, before the destroy-slot shift) of `trait`. */
export function trait_slot(status: SlotStatus, trait: TraitNode): number {
	const fixed = (status.root as RootNode | undefined)?.trait_slot_names;
	const i = fixed?.indexOf(trait.name) ?? -1;
	if (i >= 0) return i;
	return trait_slot_names(status).indexOf(trait.name);
}
