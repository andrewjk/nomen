import add_error from "../../add_error.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";

/**
 * Borrows across a loop's passes. A body is checked once, top to bottom, but
 * its end runs before its next start: a borrow taken before the loop, read at
 * the top of the body and invalidated further down dangles from the second
 * pass on. While the body is checked, its frame notes each read of a value
 * the pass started with, and what every way into the next pass (the end of
 * the body, a `continue`) leaves invalidated. A value on both lists is an
 * error, so nothing is checked twice.
 */
export interface LoopBorrows {
	/** How many values were in scope before the loop. */
	base: number;
	/** The position of the latest read or invalidation in the body. */
	clock: number;
	/** Reads of a value as the pass found it, by its index in `values`. */
	reads: Map<number, LoopRead>;
	/** The same for a struct's `view` fields, by `line.text`. */
	field_reads: Map<string, number>;
	/** What the body invalidated: which values it would hit, and when. */
	invalidations: { at: number; hits: (value: StackValue) => boolean }[];
	/** The outer values wherever a `continue` starts the next pass. */
	continued: StackValue[][];
	/** The indexes of values invalidated where a `break` leaves the loop. */
	broke: Set<number>;
	/** The view fields already stale before the loop. */
	stale_before: Set<string>;
}

interface LoopRead {
	name: string;
	/** Where the first read is. */
	start: number;
	last_start: number;
	last_at: number;
}

/** Start noting a loop's borrows in `body`, the status its body is checked with. */
export function enter_loop_borrows(body: CheckStatus, base: number): LoopBorrows {
	const frame: LoopBorrows = {
		base,
		clock: 0,
		reads: new Map(),
		field_reads: new Map(),
		invalidations: [],
		continued: [],
		broke: new Set(),
		stale_before: new Set(stale_fields(body)),
	};
	body.loop_borrows = [...(body.loop_borrows ?? []), frame];
	return frame;
}

function stale_fields(status: CheckStatus): string[] {
	const fields = [...(status.invalidated_view_fields ?? [])];
	return [
		...fields.flatMap(([root, names]) => [...names].map((name) => `${root}.${name}`)),
		...(status.invalidated_view_structs ?? []),
	];
}

/** The loops around this point that `value` hasn't been given a new value in. */
function* frames_holding(value: StackValue, index: number, status: CheckStatus) {
	for (const [depth, frame] of (status.loop_borrows ?? []).entries()) {
		if (index < frame.base && (value.retaken_depth ?? 0) <= depth) yield frame;
	}
}

export function note_borrow_read(index: number, start: number, status: CheckStatus): void {
	if (!status.loop_borrows?.length || index < 0) return;
	const value = status.values[index];
	for (const frame of frames_holding(value, index, status)) {
		const at = ++frame.clock;
		const read = frame.reads.get(index);
		if (read) Object.assign(read, { last_start: start, last_at: at });
		else frame.reads.set(index, { name: value.name, start, last_start: start, last_at: at });
	}
}

export function note_view_field_read(
	root: string,
	field: string,
	start: number,
	status: CheckStatus,
): void {
	if (!status.loop_borrows?.length) return;
	const index = status.values.findLastIndex((v) => v.name === root);
	if (index < 0) return;
	const value = status.values[index];
	const key = `${root}.${field}`;
	for (const [depth, frame] of status.loop_borrows.entries()) {
		if (index >= frame.base || (value.retaken_depth ?? 0) > depth) continue;
		if ((value.retaken_fields?.get(field) ?? 0) > depth) continue;
		if (!frame.field_reads.has(key)) frame.field_reads.set(key, start);
	}
}

/** `value` is assigned: what it held when the pass began is gone. */
export function note_retaken(value: StackValue, status: CheckStatus, field?: string): void {
	const depth = status.loop_borrows?.length;
	if (!depth) return;
	if (field === undefined) value.retaken_depth = depth;
	else value.retaken_fields = new Map(value.retaken_fields).set(field, depth);
}

export function note_invalidation(hits: (value: StackValue) => boolean, status: CheckStatus): void {
	for (const frame of status.loop_borrows ?? []) {
		frame.invalidations.push({ at: ++frame.clock, hits });
	}
}

/** A `break` or `continue` leaves the body with the values as they are here. */
export function note_loop_exit(kind: "break" | "continue", status: CheckStatus): void {
	const frame = status.loop_borrows?.at(-1);
	if (!frame) return;
	const outer = status.values.slice(0, frame.base);
	outer.forEach((v, i) => {
		if (v.borrow_invalidated) frame.broke.add(i);
	});
	if (kind === "continue") frame.continued.push(outer.map((v) => ({ ...v })));
}

/**
 * After the body: report each read that finds a dead borrow on the next pass,
 * and carry what an early exit left invalidated to the code after the loop.
 */
export function settle_loop_borrows(
	frame: LoopBorrows,
	body: CheckStatus,
	status: CheckStatus,
	falls_through: boolean,
): void {
	const ends = [...frame.continued, ...(falls_through ? [body.values] : [])];
	const seen = new Set(status.errors.map((e) => `${e.code} ${e.start}`));
	const report = (name: string, start: number, owner?: string) => {
		if (seen.has(`borrow_invalidated_mutation ${start}`)) return;
		seen.add(`borrow_invalidated_mutation ${start}`);
		add_error(
			status,
			"borrow_invalidated_mutation",
			`Borrow '${name}'${owner ? ` of '${owner}'` : ""} is invalidated later in this loop, so the next pass would read freed memory --> take it again inside the loop`,
			start,
		);
	};
	for (const [index, read] of frame.reads) {
		for (const values of ends) {
			const end = values[index];
			if (!end) continue;
			if (end.borrow_invalidated) {
				// Already dead before the loop: its own error says so.
				if (!status.values[index].borrow_invalidated) {
					report(read.name, read.start, end.borrowed_from);
				}
				continue;
			}
			// Taken from another owner during the pass, and that owner is
			// changed near the top of the body, before the read.
			if (!end.retaken_depth || !end.borrowed_from) continue;
			const dies = frame.invalidations.some((i) => i.at < read.last_at && i.hits(end));
			if (dies) report(read.name, read.last_start, end.borrowed_from);
		}
	}
	if (ends.length) {
		const stale = new Set(stale_fields(body));
		for (const [key, start] of frame.field_reads) {
			const root = key.split(".")[0];
			const dead = [key, root].some((k) => stale.has(k) && !frame.stale_before.has(k));
			if (dead) report(key, start);
		}
	}
	for (const index of frame.broke) status.values[index].borrow_invalidated = true;
}
