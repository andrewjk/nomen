import add_error from "../../add_error.ts";
import { resolve_struct_type } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { path_steps } from "./borrow.ts";
import { edges_of } from "./borrow_edges.ts";
import { sources_of } from "./call_borrows.ts";
import { exit_kind } from "./moved_variables.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * What an `async` block has lent to its tasks. A task runs until the block's
 * join, so each lend lasts to the closing brace: a root lent by `ref` is that
 * task's alone, and a root lent as a read-only borrow is frozen.
 */
export interface NurseryFrame {
	/** The `async` block. */
	block: BaseNode;
	lends: TaskLend[];
}

export interface TaskLend {
	/** The declaration lent (see `lent_roots`), and the field path under it. */
	key: string;
	path: string[];
	/** Lent by `ref` (else as a read-only borrow). */
	is_ref: boolean;
	/** The lent value synchronises itself: other tasks may hold it too. */
	is_synchronised: boolean;
	/** The spawn, for the error ("the 'worker' spawn"). */
	task_label: string;
	call: FunctionCallNode;
	/** The last position in the spawned call: a later one is a later use. */
	end: number;
	/** The nodes around the spawn, outermost first. */
	stack: BaseNode[];
	exits: Exit[];
}

/** A block around a spawn that always leaves its loop, or the function. */
interface Exit {
	block: BaseNode;
	/** The loop a `break` leaves; undefined when the function is left. */
	loop?: BaseNode;
}

const SYNCHRONISED = new Set(["Atomic", "Locked", "Mutex", "Channel", "Task", "Nursery"]);

function struct_of(type: Type, status: CheckStatus): StructNode | undefined {
	return resolve_struct_type(type, status) ?? structs_named(status.structs, type.name).at(0);
}

/** A type several tasks may use at once: a library lock, channel or atomic,
 *  or a struct made only of them. */
export function is_self_synchronised(
	type: Type | undefined,
	status: CheckStatus,
	seen: Set<string> = new Set(),
): boolean {
	if (!type?.name || type.is_array || type.is_view) return false;
	const struct = struct_of(type, status);
	if (!struct) return type.name === "Nursery";
	if (struct.is_library && SYNCHRONISED.has(struct.generic_name ?? struct.name)) return true;
	if (seen.has(struct.name) || struct.is_simple_type || !struct.fields.length) return false;
	seen.add(struct.name);
	return struct.fields.every((f) => is_self_synchronised(f.type, status, seen));
}

/** The type a field path leads to and every type on the way, root first. */
export function types_on_path(type: Type | undefined, path: string[], status: CheckStatus): Type[] {
	const out: Type[] = [];
	let current = type;
	for (const field of [undefined, ...path]) {
		if (field !== undefined) {
			const struct = current && struct_of(current, status);
			current = struct?.fields.find((f) => f.name === field)?.type;
		}
		if (!current) break;
		out.push(current);
	}
	return out;
}

/** The root of an access chain and the fields up to its first call or index. */
export function lent_place(node: BaseNode): { root: BaseNode; path: string[] } {
	let path: string[] = [];
	let cursor = node;
	while (cursor.node_type === "access") {
		const access = cursor as AccessNode;
		if (access.access.node_type === "access_field") {
			path.unshift((access.access as AccessFieldNode).name);
		} else {
			path = [];
		}
		cursor = access.target;
	}
	return { root: cursor, path };
}

/**
 * The declarations `name` reaches, keyed by where they are declared (names can
 * shadow): its own, and what it aliases as a `ref` binding or a view.
 * `with_fields` adds what a struct's `view` fields point into.
 */
function lent_roots(name: string, path: string[], status: CheckStatus, with_fields = false) {
	const roots: { key: string; path: string[] }[] = [];
	const seen = new Set<string>();
	const visit = (current: string, below: string[]): void => {
		if (seen.has(current)) return;
		seen.add(current);
		const index = status.values.findLastIndex((v) => v.name === current);
		const decl = status.values[index];
		roots.push({ key: `${current}@${decl?.start ?? `#${index}`}`, path: below });
		if (!decl) return;
		const owners = edges_of(decl).map((e) => e.owner);
		if (decl.is_ref_binding && decl.ref_source) visit(decl.ref_source, []);
		else if (decl.is_ref_binding || decl.type?.is_view) owners.forEach((o) => visit(o, []));
		if (with_fields && decl.has_view_borrows) {
			const known = decl.view_field_source_of?.get(below.join("."));
			const unattributed = decl.view_field_unattributed_owners ?? [];
			const held = known === undefined ? (decl.view_field_owners ?? []) : [known, ...unattributed];
			for (const owner of held) visit(owner, []);
		}
	};
	visit(name, path);
	return roots;
}

function overlap(a: string[], b: string[]): boolean {
	const shared = Math.min(a.length, b.length);
	return a.slice(0, shared).every((field, i) => field === b[i]);
}

const is_loop = (node: BaseNode) => node.node_type === "for" || node.node_type === "while";
const has_statements = (node: BaseNode): node is BaseNode & { statements: BaseNode[] } =>
	Array.isArray((node as { statements?: unknown }).statements);

function contains(node: BaseNode, types: string[]): boolean {
	return child_nodes(node).some(
		(child) =>
			child.node_type !== "func" && (types.includes(child.node_type) || contains(child, types)),
	);
}

/** The blocks around this point that end by leaving their loop or function,
 *  with nothing in them that could go on to the next pass instead. */
function exits_around(stack: BaseNode[]): Exit[] {
	const exits: Exit[] = [];
	for (const [i, block] of stack.entries()) {
		if (!has_statements(block)) continue;
		const kind = exit_kind(block);
		if (kind === "break") {
			const loop = stack.slice(0, i + 1).findLast(is_loop);
			if (loop && !contains(block, ["continue"])) exits.push({ block, loop });
		} else if (kind !== undefined && kind !== "continue") {
			if (!contains(block, ["break", "continue"])) exits.push({ block });
		}
	}
	return exits;
}

/** The loops inside the frame's block that may run this spawn again. */
function repeating_loops(stack: BaseNode[], exits: Exit[], frame: NurseryFrame): BaseNode[] {
	const inside = stack.slice(stack.lastIndexOf(frame.block) + 1).filter(is_loop);
	return inside.filter((loop) => {
		const from = stack.indexOf(loop);
		return !exits.some((e) => (e.loop ? e.loop === loop : stack.indexOf(e.block) >= from));
	});
}

const BRANCHES = new Set(["if", "switch", "match"]);

/**
 * Whether the code at `stack` can't run once `lend` has started its task: it
 * follows a block that has left, or sits in another arm of the same branch.
 */
function out_of_reach(lend: TaskLend, stack: BaseNode[], frame: NurseryFrame): boolean {
	const left = lend.exits.some(
		(e) => !stack.includes(e.block) && (!e.loop || stack.includes(e.loop)),
	);
	if (left) return true;
	const split = lend.stack.findIndex((node, i) => node !== stack[i]);
	if (split <= 0 || !stack[split] || !BRANCHES.has(lend.stack[split - 1].node_type)) return false;
	// Another pass of a loop around the branch can take the other arm.
	const shared = lend.stack.slice(0, split);
	return !repeating_loops(lend.stack, lend.exits, frame).some((loop) => shared.includes(loop));
}

/** The lend of `name` (its `path`) that `blocks` picks and that is still out. */
export function find_lend(
	name: string,
	path: string[],
	status: CheckStatus,
	blocks: (lend: TaskLend) => boolean,
	apart: typeof out_of_reach = out_of_reach,
	with_fields = false,
): TaskLend | undefined {
	const frames = status.nursery_frozen_roots;
	if (!frames?.some((f) => f.lends.length)) return undefined;
	const roots = lent_roots(name, path, status, with_fields);
	for (const frame of frames) {
		for (const lend of frame.lends) {
			if (!roots.some((r) => r.key === lend.key && overlap(r.path, lend.path))) continue;
			if (blocks(lend) && !apart(lend, status.stack, frame)) return lend;
		}
	}
	return undefined;
}

export function report_ref_lend(
	name: string,
	lend: TaskLend,
	status: CheckStatus,
	start: number,
): void {
	const message = `'${name}' is lent by \`ref\` to ${lend.task_label} until this 'async' block exits — nothing else can use it before then (use it after the block, start the next task in an 'async' block of its own, or share a Locked<T>, Atomic or Channel)`;
	// One use can be met twice: as a read, and as the call or write it is for
	// (whose position is the method, after the name and its fields).
	const place_length = [name, ...lend.path].join(".").length + 1;
	const seen = status.errors.some(
		(e) => e.message === message && Math.abs(e.start - start) <= place_length,
	);
	if (!seen) add_error(status, "borrowed_until_async", message, start);
}

/** `total(names.slice(0, 2))` passes a hoisted temp: what it is a view of. */
function viewed_place(param: BaseNode, status: CheckStatus): BaseNode {
	if (param.node_type !== "value") return param;
	const name = (param as ValueNode).value;
	const temp = status.allocations.findLast((d) => d.name === name);
	return temp?.type?.is_view && temp.value ? temp.value : param;
}

/** Record that `param` is lent to the task `call` makes, unless another task
 *  already has it (or this one would be started again by a loop). */
export function lend_to_task(
	call: FunctionCallNode,
	param: BaseNode,
	is_ref: boolean,
	task_label: string,
	status: CheckStatus,
): void {
	const frame = status.nursery_frozen_roots?.at(-1);
	if (!frame) return;
	const viewed = viewed_place(param, status);
	const { root, path } = lent_place(viewed);
	const places = root.node_type === "value" ? [{ name: (root as ValueNode).value, path }] : [];
	// `slow(pick(a.body, d.body))` may be given either.
	if (type_from_value_node(viewed, status)?.is_view) {
		for (const { owner, via } of sources_of(viewed, status, true)) {
			if (owner === undefined || places.some((p) => p.name === owner)) continue;
			places.push({ name: owner, path: via ? path_steps(via) : [] });
		}
	}
	for (const place of places) lend_place(place, frame, call, param, is_ref, task_label, status);
}

function lend_place(
	{ name, path }: { name: string; path: string[] },
	frame: NurseryFrame,
	call: FunctionCallNode,
	param: BaseNode,
	is_ref: boolean,
	task_label: string,
	status: CheckStatus,
): void {
	const type = status.values.findLast((v) => v.name === name)?.type;
	const is_synchronised = types_on_path(type, path, status).some((t) =>
		is_self_synchronised(t, status),
	);
	const stack = status.stack.slice();
	const exits = exits_around(stack);
	const repeats = repeating_loops(stack, exits, frame);

	if (!is_synchronised) {
		const other = find_lend(
			name,
			path,
			status,
			(lend) => lend.call.start !== call.start && !lend.is_synchronised && (lend.is_ref || is_ref),
			// In a loop the earlier spawn can also follow this one, a pass on.
			(lend, _, lend_frame) =>
				out_of_reach(lend, stack, lend_frame) &&
				!repeating_loops(stack, exits, lend_frame).some((loop) => lend.stack.includes(loop)),
			true,
		);
		if (other?.is_ref) {
			report_ref_lend(name, other, status, param.start);
		} else if (other) {
			add_error(
				status,
				"borrowed_until_async",
				`'${name}' is borrowed by ${other.task_label} until this 'async' block exits, so it can't be lent by \`ref\` to another task before then (start this task in an 'async' block of its own, or share a Locked<T>, Atomic or Channel)`,
				param.start,
			);
		} else if (is_ref && repeats.length) {
			add_error(
				status,
				"borrowed_until_async",
				`each pass of this loop lends '${name}' by \`ref\` to another task, but the first has it until the 'async' block exits (put the 'async' block inside the loop, or share a Locked<T>, Atomic or Channel)`,
				param.start,
			);
		}
	}

	let end = call.start;
	const visit = (node: BaseNode): void => {
		end = Math.max(end, node.start);
		child_nodes(node, ["parent", "scope", "type", "resolved_function"]).forEach(visit);
	};
	visit(call);
	for (const place of lent_roots(name, path, status, true)) {
		frame.lends.push({
			...place,
			is_ref,
			is_synchronised,
			task_label,
			call,
			end,
			stack,
			exits,
		});
	}
}

/**
 * A read of a variable, or of a field path under it, while a task holds it by
 * `ref`. `node` is the variable; the path comes from the access around it.
 */
export function enforce_not_lent_by_ref(node: ValueNode, status: CheckStatus): void {
	if (!status.nursery_frozen_roots?.some((f) => f.lends.some((l) => l.is_ref))) return;
	const outer = status.access_chain?.target === node ? status.access_chain.outer : node;
	const { path } = lent_place(outer);
	const lend = find_lend(
		node.value,
		path,
		status,
		(l) => l.is_ref && !l.is_synchronised && node.start > l.end,
	);
	if (!lend) return;
	const type = status.values.findLast((v) => v.name === node.value)?.type;
	if (types_on_path(type, path, status).some((t) => is_self_synchronised(t, status))) return;
	report_ref_lend(node.value, lend, status, node.start);
}
