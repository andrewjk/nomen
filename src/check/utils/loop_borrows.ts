import add_error from "../../add_error.ts";
import { clone_type } from "../../nodes/clone_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import {
	type BorrowEdge,
	type BorrowState,
	borrow_state,
	edge_fields,
	merge_borrows,
	same_edges,
} from "./borrow_edges.ts";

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
	field_reads: Map<string, LoopRead>;
	/** What the body invalidated: which values it would hit, and when. */
	invalidations: { at: number; owner: string; hits: (value: StackValue) => boolean }[];
	/** The borrows wherever a `continue` starts the next pass. */
	continued: BorrowState[];
	/** The borrows wherever a `break` leaves the loop. */
	broke: BorrowState[];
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
		broke: [],
		stale_before: new Set(stale_fields(body)),
	};
	body.loop_borrows = [...(body.loop_borrows ?? []), frame];
	return frame;
}

function stale_fields(status: BorrowState): string[] {
	const fields = [...(status.invalidated_view_fields ?? [])];
	return [
		...fields.flatMap(([root, names]) => [...names].map((name) => `${root}.${name}`)),
		...(status.invalidated_view_structs ?? []),
	];
}

/** The loops around this point that `value` hasn't been given a new value in. */
function frames_holding(value: StackValue, index: number, status: CheckStatus): LoopBorrows[] {
	return (status.loop_borrows ?? []).filter(
		(frame, depth) => index < frame.base && (value.retaken_depth ?? 0) <= depth,
	);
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
		const at = ++frame.clock;
		const read = frame.field_reads.get(key);
		if (read) Object.assign(read, { last_start: start, last_at: at });
		else frame.field_reads.set(key, { name: key, start, last_start: start, last_at: at });
	}
}

/** `value` is assigned: what it held when the pass began is gone. */
export function note_retaken(value: StackValue, status: CheckStatus, field?: string): void {
	const depth = status.loop_borrows?.length;
	if (!depth) return;
	if (field === undefined) value.retaken_depth = depth;
	else value.retaken_fields = new Map(value.retaken_fields).set(field, depth);
}

export function note_invalidation(
	hits: (value: StackValue) => boolean,
	status: CheckStatus,
	owner: string,
): void {
	for (const frame of status.loop_borrows ?? []) {
		frame.invalidations.push({ at: ++frame.clock, owner, hits });
	}
}

/** What a struct's `view` field points into, as a view variable of its own would. */
function held_by_field(value: StackValue, field: string): StackValue {
	const known = value.view_field_source_of?.get(field);
	const unattributed = value.view_field_unattributed_owners ?? [];
	const owners =
		known === undefined ? [...(value.view_field_owners ?? [])] : [known, ...unattributed];
	const edges = owners.flatMap((owner): BorrowEdge[] => {
		const paths = value.view_field_paths?.get(owner);
		return paths ? paths.map((via) => ({ owner, via })) : [{ owner }];
	});
	const type = clone_type(value.type);
	type.is_view = true;
	const held: StackValue = { ...value, type, has_view_borrows: undefined };
	return Object.assign(held, edge_fields(edges));
}

/** A `break` or `continue` leaves the body with the values as they are here. */
export function note_loop_exit(kind: "break" | "continue", status: CheckStatus): void {
	const frame = status.loop_borrows?.at(-1);
	if (!frame) return;
	const ways_out = kind === "continue" ? frame.continued : frame.broke;
	ways_out.push(borrow_state(status));
}

/**
 * After the body: report each read that finds a dead borrow on the next pass,
 * and carry what the body leaves borrowed or invalidated to the code after the
 * loop.
 */
export function settle_loop_borrows(
	frame: LoopBorrows,
	body: CheckStatus,
	status: CheckStatus,
	falls_through: boolean,
): void {
	const ends = [...frame.continued, ...(falls_through ? [body] : [])];
	const seen = new Set(status.errors.map((e) => `${e.code} ${e.start}`));
	const report = (name: string, start: number, owner?: string) => {
		if (seen.has(`borrow_invalidated_mutation ${start}`)) return;
		seen.add(`borrow_invalidated_mutation ${start}`);
		// What a `for` loop over an `Iterable` asks for its items.
		if (name.startsWith("__iter_")) {
			add_error(
				status,
				"borrow_invalidated_mutation",
				`This loop changes ${owner ? `'${owner}'` : "a value"} while its items are read from there, so the next pass would read freed memory --> loop over a copy, or make the change after the loop`,
				start,
			);
			return;
		}
		add_error(
			status,
			"borrow_invalidated_mutation",
			`Borrow '${name}'${owner ? ` of '${owner}'` : ""} is invalidated later in this loop, so the next pass would read freed memory --> take it again inside the loop`,
			start,
		);
	};
	for (const [index, read] of frame.reads) {
		for (const { values } of ends) {
			const end = values[index];
			if (!end) continue;
			if (end.borrow_invalidated) {
				// Already dead before the loop: its own error says so.
				if (!status.values[index].borrow_invalidated) {
					report(read.name, read.start, end.invalidated_by ?? end.borrowed_from);
				}
				continue;
			}
			// Taken from another owner during the pass, and that owner is
			// changed near the top of the body, before the read.
			if (!end.borrowed_from) continue;
			if (!end.retaken_depth && same_edges(end, status.values[index])) continue;
			const dies = frame.invalidations.find((i) => i.at < read.last_at && i.hits(end));
			if (dies) report(read.name, read.last_start, dies.owner);
		}
	}
	if (ends.length) {
		const stale = new Set(ends.flatMap(stale_fields));
		for (const [key, read] of frame.field_reads) {
			const [root, ...path] = key.split(".");
			const dead = [key, root].some((k) => stale.has(k) && !frame.stale_before.has(k));
			const index = status.values.findLastIndex((v) => v.name === root);
			if (dead) {
				const owner = held_by_field(status.values[index], path.join(".")).borrowed_from;
				report(key, read.start, root.startsWith("__iter_") ? owner : undefined);
			}
			// Taken from another owner during the pass, as above.
			for (const { values } of ends) {
				const end = values[index];
				if (dead || !end) continue;
				const field = path.join(".");
				const before = held_by_field(status.values[index], field);
				const held = held_by_field(end, field);
				const is_retaken = !!end.retaken_depth || !!end.retaken_fields?.get(field);
				if (!is_retaken && same_edges(held, before)) continue;
				const dies = frame.invalidations.find((i) => i.at < read.last_at && i.hits(held));
				if (dies) report(key, read.last_start, dies.owner);
			}
		}
	}
	// (The body may not have run at all: the state before it is a way here too.)
	merge_borrows(status, [status, ...ends, ...frame.broke]);
}
