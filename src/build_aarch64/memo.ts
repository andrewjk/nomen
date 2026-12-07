/**
 * Per-function result memos for passes that run several times per build.
 *
 * A pass that rewrites each function on its own, from nothing but that
 * function's text (and the global liveness facts, tracked by
 * `liveness_epoch`), gives the same answer for the same text. Most
 * functions are untouched between two runs of such a pass, so it can look
 * up the earlier answer instead of re-analyzing. Keys carry the pass's own
 * switches; a memo empties itself when the liveness epoch moves, so a
 * result is never reused under different global facts.
 */

import { liveness_epoch } from "./asm_liveness.ts";

/** Function text → rewritten text, or null when the pass left it alone. */
export interface ChunkMemo {
	epoch: number;
	map: Map<string, string | null>;
}

export function new_chunk_memo(): ChunkMemo {
	return { epoch: -1, map: new Map() };
}

/** The memo's map, emptied first if the global facts changed since. */
export function chunk_memo(memo: ChunkMemo): Map<string, string | null> {
	const e = liveness_epoch();
	if (memo.epoch !== e || memo.map.size > 20000) {
		memo.epoch = e;
		memo.map = new Map();
	}
	return memo.map;
}
