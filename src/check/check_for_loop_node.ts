import add_error from "../add_error.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { structs_named } from "../build_common/structs_named.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import BranchNode from "../nodes/BranchNode.ts";
import BreakNode from "../nodes/BreakNode.ts";
import clone_node from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import ForLoopNode from "../nodes/ForLoopNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import MatchNode from "../nodes/MatchNode.ts";
import NestedBlockNode from "../nodes/NestedBlockNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";
import { destructure_field } from "../parse/parse_declaration.ts";
import mark_moved from "../parse/utils/mark_moved.ts";
import check_block_node from "./check_block_node.ts";
import { element_slot_load } from "./check_declaration_node.ts";
import { instantiate_generic_type } from "./check_function_call_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import clone_status from "./utils/clone_status.ts";
import { enumerable_shape_of } from "./utils/enumerable.ts";
import { evaluate_numeric_or_bool } from "./utils/evaluate_const_condition.ts";
import { root_and_path_of } from "./utils/field_effects.ts";
import {
	expr_to_string,
	exact_paths_before_loop,
	forget_loop_assigned_bounds,
	forget_loop_changed_paths,
	keep_loop_invariant_paths,
} from "./utils/flow_bounds.ts";
import { nullable_slot_element, wrapped_type_arg } from "./utils/generic_arg_wrap.ts";
import { forget_globals_in_loop } from "./utils/global_facts.ts";
import { ungroup } from "./utils/hoist_array_temp.ts";
import { enter_loop_borrows, settle_loop_borrows } from "./utils/loop_borrows.ts";
import { mark_nullable_assigned, mark_nulled, widen_loop_entry } from "./utils/loop_facts.ts";
import {
	check_null_entry,
	keep_reset_paths,
	keep_stored_facts,
	note_stores,
	prepare_trial,
	settle_trial,
	snapshot_facts,
} from "./utils/loop_induction.ts";
import { exit_kind, reconcile_loop_moves } from "./utils/moved_variables.ts";
import { TAKEN_LIST } from "./utils/must_end.ts";
import { is_owning_struct_type } from "./utils/ownership.ts";
import scope_loop_update from "./utils/scope_loop_update.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import value_from_value_node from "./utils/value_from_value_node.ts";

/**
 * The element type of an `Enumerable<T>` conformer (enumerable.ts: `List`,
 * `StableList`, `LinkedList`, `Tree`, `Graph`, or a user conformer), which
 * iterates ELEMENTS like an array: the loop reads the count field its `at`
 * contract names and binds each element from `.at(i)`, and the contract lets
 * those reads verify. The element comes from the generic annotation (`List`
 * + type args), the monomorphized struct (`List_Diff` via its recorded
 * source args), or a plain struct's `at` return type.
 * Returns undefined when the struct isn't in scope at all (e.g. bare parse
 * without the System library), doesn't conform, or the element can't be
 * recovered, in which case the loop falls through to the
 * array-or-Enumerable error.
 */
function list_element_type(t: Type, status: CheckStatus): Type | undefined {
	const shape = enumerable_shape_of(t, status);
	if (!shape?.at.return_type?.name) return undefined;
	return returned_element(t, shape.struct, shape.at, status);
}

/** The element type `func`, a method of the container `struct`, returns for
 *  the instantiation `t`. */
function returned_element(
	t: Type,
	struct: StructNode,
	func: FunctionNode,
	status: CheckStatus,
): Type | undefined {
	// A generic (`List<int>`) or one of its monos (`List_int`): the element is
	// the type argument `at` returns.
	const generic = struct.is_generic
		? struct
		: struct.generic_name
			? structs_named(status.structs, struct.generic_name).find((s) => s.is_generic)
			: undefined;
	const args = struct.is_generic ? t.type_args : struct.source_type_args;
	if (generic) {
		const declared = generic.functions.find((f) => f.name === func.name);
		const index = generic.type_params.indexOf(declared?.return_type?.name ?? "");
		return index >= 0 ? unwrap_element(args?.[index]) : undefined;
	}
	const elem = clone_type(func.return_type);
	elem.is_ref = false;
	return elem;
}

/**
 * A nullable/array element instantiates the list on its wrapper struct
 * (generic_arg_wrap): the loop binds the element itself (`int?`), and the
 * `.at` read unwraps to it.
 */
function unwrap_element(elem: Type | undefined): Type | undefined {
	const wrapped = wrapped_type_arg(elem?.name);
	if (!wrapped || elem?.is_nullable || elem?.is_array) return elem;
	const inner = clone_type(wrapped);
	inner.named_type = wrapped.named_type;
	return inner;
}

// Display name for the `'ref' iteration` diagnostic: spell the container the
// way the user wrote it (`StableList<T>`, `List<T>`, `Bag`).
function iterated_container_name(t: Type, status: CheckStatus): string {
	const struct = structs_named(status.structs, t.name).at(0);
	const name = struct?.generic_name ?? t.name;
	const generic = struct?.is_generic
		? struct
		: structs_named(status.structs, name).find((s) => s.is_generic);
	return generic?.type_params.length ? `${name}<${generic.type_params.join(", ")}>` : name;
}

/**
 * `for v of [1.5, 2.5]` iterates an inline array literal: bind it to a
 * hidden stack array first (`{ const _list_N = [...]; for v of _list_N }`),
 * so the literal builds through the declaration's stack-literal path on
 * every backend instead of being materialized as a call result. Likewise
 * `for v of xs ?? make()` or `result !! make()`, whose fallback has to outlive
 * the loop.
 */
function hoist_literal_list(for_loop: ForLoopNode, status: CheckStatus): boolean {
	const list = for_loop.list && ungroup(for_loop.list);
	const is_fallback = list?.node_type === "op" && ["??", "!!"].includes((list as OperationNode).op);
	if (list?.node_type !== "array" && !is_fallback) return false;
	return hoist_list(for_loop, status);
}

/**
 * Bind the iterated expression to a hidden local and loop over that:
 * `{ const _list_N = <expr>; for v of _list_N }`. The local owns the value
 * for the loop's lifetime (freed at the block's end), the call runs once,
 * and the index loop has a named list to bound its `.at` reads against.
 */
/**
 * True for a value the loop drains (`Channel<T>`, generic annotation or its
 * mono): a `Drainable` conformer with a `receive`. Keyed on the marker, not
 * the name.
 */
function is_channel_type(t: Type, status: CheckStatus): boolean {
	if (!t.name || t.is_array || t.is_nullable) return false;
	return status.structs.some(
		(s) =>
			(s.name === t.name || s.name === mono_type_name(t)) &&
			s.traits.includes("Drainable") &&
			s.functions.some((f) => f.name === "receive"),
	);
}

/**
 * `for v of ch` over a `Channel<T>` drains it until it is closed:
 *
 *   for v of ch { <body> }   →   while true {
 *                                    const __r_N = ch.receive()
 *                                    match __r_N { case .fail { break } case _ {} }
 *                                    const v = __r_N !! <unchecked>
 *                                    <body>
 *                                }
 *
 * — the `!! break` lowering (lower_early_exits), so a cancelled waiter
 * ends the loop too. The channel expression is re-read per iteration, so
 * it must be call-free.
 */
function desugar_channel_for_loop(for_loop: ForLoopNode, status: CheckStatus): boolean {
	const parent = status.stack.at(-1) as BlockNode | undefined;
	if (!parent || !Array.isArray(parent.statements)) return false;
	const index = parent.statements.indexOf(for_loop);
	if (index === -1) return false;
	const start = for_loop.start;
	if (for_loop.item_is_ref) {
		add_error(
			status,
			"ref_iteration_not_supported_channel",
			`'ref' iteration is not supported for a Channel — each received value is the loop's own`,
			for_loop.item.start,
		);
		return true;
	}
	if (!chain_is_call_free(for_loop.list)) {
		add_error(
			status,
			"channel_loop_needs_name",
			`'for x of' over a Channel needs a named channel (a call would run every iteration) — bind it first`,
			for_loop.list.start,
		);
		return true;
	}
	const temp = `__r_${status.var_name_counter.value++}`;
	const receive = new AccessNode(
		start,
		clone_node(for_loop.list),
		new AccessFunctionCallNode(start, "receive", new Type(""), []),
	);
	const temp_decl = new DeclarationNode(start, "private", "const", temp, undefined, receive);
	const exit = new BranchNode(start, [new BreakNode(start)]);
	exit.is_early_exit = true;
	const match = new MatchNode(start, new ValueNode(start, temp), [
		{ match_value: new ValueNode(start, ".fail"), branch: exit, params: [] },
	]);
	match.else_branch = new BranchNode(start);
	match.from_early_exit = true;
	const unwrap = new OperationNode(
		start,
		"!!",
		new ValueNode(start, temp),
		new ValueNode(start, "0"),
	);
	unwrap.unchecked_ok = true;
	unwrap.unchecked_from_call = true;
	const item_decl = new DeclarationNode(
		for_loop.item.start,
		"private",
		"const",
		for_loop.item.value,
		undefined,
		unwrap,
	);
	const loop = new WhileLoopNode(
		start,
		new ValueNode(start, "true"),
		[temp_decl, match, item_decl, ...for_loop.statements],
		for_loop.update,
	);
	parent.statements[index] = loop;
	check_node(loop, status);
	return true;
}

/** The struct of an `Iterable<T>` (Iterable.nm), or a mono of one. */
function iterable_struct(t: Type, status: CheckStatus): StructNode | undefined {
	if (!t.name || t.is_array || t.is_nullable || t.is_view) return undefined;
	const struct =
		structs_named(status.structs, mono_type_name(t)).at(0) ??
		structs_named(status.structs, t.name).at(0);
	return struct?.traits.includes("Iterable") ? struct : undefined;
}

/**
 * `for x of it` over an `Iterable<T>` asks it for one item at a time:
 *
 *   { var __iter_N = <it>
 *     while __iter_N.has_next() {
 *         const x = __iter_N.next()
 *         <body>
 *     } }
 *
 * The loop has its own copy, so a variable can be looped over again. One that
 * owns memory can't be copied like that: a variable holding it is used as it
 * is, and is finished when the loop ends.
 */
function desugar_iterable(for_loop: ForLoopNode, struct: StructNode, status: CheckStatus): void {
	const parent = status.stack.at(-1) as BlockNode | undefined;
	const index =
		parent && Array.isArray(parent.statements) ? parent.statements.indexOf(for_loop) : -1;
	if (index === -1) return;
	const { start } = for_loop.list;
	if (for_loop.item_is_ref) {
		add_error(
			status,
			"ref_iteration_not_available",
			`'ref' iteration isn't available for ${struct.generic_name ?? struct.name}: it makes each item as the loop asks for it`,
			for_loop.item.start,
		);
		return;
	}
	if (for_loop.pattern) lower_pattern(for_loop, status);

	const in_place =
		for_loop.list.node_type === "value" && is_owning_struct_type(new Type(struct.name), status);
	const name = in_place
		? (for_loop.list as ValueNode).value
		: `__iter_${status.var_name_counter.value++}`;
	const call = (method: string): AccessNode =>
		new AccessNode(
			start,
			new ValueNode(start, name),
			new AccessFunctionCallNode(start, method, new Type(""), []),
		);
	const lends_view = !!struct.functions.find((f) => f.name === "next")?.return_type?.is_view;
	const item = new DeclarationNode(
		for_loop.item.start,
		"private",
		lends_view ? "view" : "const",
		for_loop.item.value,
		undefined,
		call("next"),
	);
	const loop = new WhileLoopNode(
		for_loop.start,
		call("has_next"),
		[item, ...for_loop.statements],
		for_loop.update,
	);
	if (in_place) {
		parent!.statements[index] = loop;
		check_node(loop, status);
		return;
	}
	const own = new DeclarationNode(start, "private", "var", name, undefined, for_loop.list);
	const block = new NestedBlockNode(for_loop.start, [own, loop]);
	parent!.statements[index] = block;
	check_node(block, status);
}

function hoist_list(for_loop: ForLoopNode, status: CheckStatus): boolean {
	const parent = status.stack.at(-1) as BlockNode | undefined;
	if (!parent || !Array.isArray(parent.statements)) return false;
	const index = parent.statements.indexOf(for_loop);
	if (index === -1) return false;
	const start = for_loop.list.start;
	const decl = new DeclarationNode(
		start,
		"private",
		"const",
		`_list_${status.var_name_counter.value++}`,
		undefined,
		for_loop.list,
	);
	for_loop.list = new ValueNode(start, decl.name);
	const block = new NestedBlockNode(for_loop.start, [decl, for_loop]);
	parent.statements[index] = block;
	check_node(block, status);
	return true;
}

/** The struct of a hash table (`Map`, `Set`, or a mono of one), whose filled
 *  slots a loop walks. */
function slot_walk_struct(t: Type, status: CheckStatus): StructNode | undefined {
	if (!t.name || t.is_array || t.is_nullable || t.is_view) return undefined;
	const struct =
		structs_named(status.structs, mono_type_name(t)).at(0) ??
		structs_named(status.structs, t.name).at(0);
	return struct?.traits.includes("SlotWalkable") ? struct : undefined;
}

/**
 * `for x of set` and `for [k, v] of map` (SlotWalkable.nm):
 *
 *   { var __slot_N = -1
 *     for __for_idx_N of 0..m.length {
 *         __slot_N = m.next_slot(__slot_N)
 *         const k = m.key_at(__slot_N)
 *         const v = m.value_at(__slot_N)
 *         <body>
 *     } }
 *
 * The entries are counted, so the loop has no pass without one and an update
 * clause and `continue` work as over a list. A string or struct binds its
 * slot, as a `List` loop's item does. The body can't change the table
 * (iterated_container), so every step finds a slot.
 */
function desugar_slot_walk(
	for_loop: ForLoopNode,
	list_type: Type,
	struct: StructNode,
	status: CheckStatus,
): void {
	const start = for_loop.list.start;
	const is_map = struct.functions.some((f) => f.name === "key_at");
	const name = iterated_container_name(list_type, status);
	if (for_loop.item_is_ref) {
		const how = is_map
			? "look its values up by key ('for k of m.keys()', then 'ref v = m.get_or_panic(k)')"
			: "a changed value would be in the wrong slot";
		add_error(
			status,
			"ref_iteration_not_available",
			`'ref' iteration isn't available for ${name}: ${how}`,
			for_loop.item.start,
		);
		return;
	}
	if (is_map && for_loop.pattern?.length !== 2) {
		add_error(
			status,
			"map_loop_needs_pair",
			`A loop over ${name} binds each key and value: write 'for [key, value] of …' ('_' skips one)`,
			for_loop.item.start,
		);
		return;
	}
	const parent = status.stack.at(-1) as BlockNode | undefined;
	const index =
		parent && Array.isArray(parent.statements) ? parent.statements.indexOf(for_loop) : -1;
	if (index === -1) return;
	// A pattern over a set destructures the element, as over a list.
	if (!is_map && for_loop.pattern) lower_pattern(for_loop, status);

	const id = status.var_name_counter.value++;
	const slot_name = `__slot_${id}`;
	const call = (method: string): AccessNode => {
		const access = new AccessFunctionCallNode(start, method, new Type(""), [
			new ValueNode(start, slot_name),
		]);
		access.synthesized_access = true;
		access.is_slot_walk = method !== "next_slot";
		return new AccessNode(start, clone_node(for_loop.list), access);
	};
	const statements: BaseNode[] = [
		new AssignmentNode(start, new ValueNode(start, slot_name), call("next_slot")),
	];
	const bindings = is_map
		? [
				{ item: for_loop.pattern![0], method: "key_at" },
				{ item: for_loop.pattern![1], method: "value_at" },
			]
		: [{ item: for_loop.item, method: "value_at" }];
	const can_borrow =
		value_from_value_node(for_loop.list) !== "?" && !body_nests_funcs(for_loop.statements);
	for (const { item, method } of bindings) {
		if (item.value === "_") continue;
		const func = struct.functions.find((f) => f.name === method)!;
		const elem = returned_element(list_type, struct, func, status);
		const decl = new DeclarationNode(
			item.start,
			"private",
			"const",
			item.value,
			elem ?? new Type(""),
			call(method),
		);
		decl.is_loop_iterator = true;
		if (can_borrow && elem && element_type_is_borrowable(elem, status)) decl.is_ref_binding = true;
		statements.push(decl);
	}
	const iterated = root_and_path_of(for_loop.list);
	if (iterated) {
		const shown = [iterated.root, ...iterated.path].join(".");
		const copied = is_map ? "keys" : "to_list";
		for_loop.iterated_container = {
			...iterated,
			advice: `loop over a copy instead (${shown}.${copied}())`,
		};
	}
	const length = new AccessNode(
		start,
		clone_node(for_loop.list),
		new AccessFieldNode(start, "length"),
	);
	for_loop.pattern = undefined;
	for_loop.item = new ValueNode(for_loop.item.start, `__for_idx_${id}`);
	for_loop.list = new RangeNode(start, new ValueNode(start, "0"), length);
	for_loop.statements.unshift(...statements);
	const slot = new DeclarationNode(
		start,
		"private",
		"var",
		slot_name,
		undefined,
		new ValueNode(start, "-1"),
	);
	const block = new NestedBlockNode(for_loop.start, [slot, for_loop]);
	parent!.statements[index] = block;
	check_node(block, status);
}

/** `for [a, b] of pairs` over anything but a map: the loop binds the element
 *  under a hidden name, which the top of the body destructures. */
function lower_pattern(for_loop: ForLoopNode, status: CheckStatus): void {
	const pattern = for_loop.pattern!;
	for_loop.pattern = undefined;
	const element = `_pair_${status.var_name_counter.value++}`;
	for_loop.item = new ValueNode(for_loop.item.start, element);
	const reads: BaseNode[] = [];
	pattern.forEach((name, i) => {
		if (name.value === "_") return;
		const field = destructure_field(name.start, name.value, i);
		const read = new AccessNode(name.start, new ValueNode(name.start, element), field);
		reads.push(new DeclarationNode(name.start, "private", "const", name.value, undefined, read));
	});
	for_loop.statements.unshift(...reads);
}

/**
 * `for mv x of list` takes the list and hands the body each element to own:
 *
 *   { var __take_N = mv list
 *     __take_N.reverse()
 *     while __take_N.length > 0 {
 *         const x = __take_N.pop()
 *         <body>
 *     } }
 *
 * Leaving early destroys what is left, except elements that must be finished:
 * then leaving early is an error (report_left_in_loop).
 */
function desugar_taking_loop(for_loop: ForLoopNode, status: CheckStatus): void {
	const parent = status.stack.at(-1) as BlockNode | undefined;
	const index =
		parent && Array.isArray(parent.statements) ? parent.statements.indexOf(for_loop) : -1;
	if (index === -1) return;
	const list = ungroup(for_loop.list);
	const { start } = list;
	const type = taken_list_type(list, status);
	const is_list =
		type && !type.is_array && !type.is_nullable && !type.is_view && is_list_type(type);
	if (type && !is_list) {
		add_error(
			status,
			"moved_iteration_not_available",
			"'for mv' takes the elements of a List, and this isn't one --> write 'for x of …' to read them",
			for_loop.item.start,
		);
		return;
	}
	const is_call =
		list.node_type === "func_call" ||
		(list.node_type === "access" && (list as AccessNode).access.node_type === "access_func");
	if (!is_call) mark_moved(list);

	const name = `${TAKEN_LIST}${status.var_name_counter.value++}`;
	const call = (method: string): AccessNode =>
		new AccessNode(
			start,
			new ValueNode(start, name),
			new AccessFunctionCallNode(start, method, new Type(""), []),
		);
	const length = new AccessNode(
		start,
		new ValueNode(start, name),
		new AccessFieldNode(start, "length"),
	);
	const item = new DeclarationNode(
		for_loop.item.start,
		"private",
		"const",
		for_loop.item.value,
		undefined,
		call("pop"),
	);
	const loop = new WhileLoopNode(
		for_loop.start,
		new OperationNode(start, ">", length, new ValueNode(start, "0")),
		[item, ...for_loop.statements],
		for_loop.update,
	);
	loop.takes_from = name;
	const own = new DeclarationNode(start, "private", "var", name, undefined, list);
	if (!is_call && list.node_type === "access") {
		// A field can only be moved out in the block that declares its owner
		// (partial_moves.ts): take it here, and let the enclosing block's walk
		// check the loop next.
		parent!.statements.splice(
			index,
			1,
			own,
			new NestedBlockNode(for_loop.start, [call("reverse"), loop]),
		);
		check_node(own, status);
		return;
	}
	const block = new NestedBlockNode(for_loop.start, [own, call("reverse"), loop]);
	parent!.statements[index] = block;
	check_node(block, status);
}

function is_list_type(type: Type): boolean {
	return type.name === "List" || type.name.startsWith("List_");
}

/** The type of the list a `for mv` loop takes, or undefined when it has an error
 *  (which the lowered loop's declaration reports). A field's or a call's type is
 *  known only once it is checked, so a copy of it is. */
function taken_list_type(list: BaseNode, status: CheckStatus): Type | undefined {
	if (list.node_type === "range" || list.node_type === "array") {
		const type = new Type("");
		type.is_array = true;
		return type;
	}
	let type = type_from_value_node(list, status);
	if (list.node_type !== "value") {
		const errors = status.errors.length;
		const warnings = status.warnings?.length ?? 0;
		const copy = clone_node(list);
		const ok = check_node(copy, clone_status(status));
		if (!ok) type = new Type("");
		else type = type_from_value_node(copy, status);
		status.errors.splice(errors);
		status.warnings?.splice(warnings);
	}
	return type?.name || type?.is_array ? type : undefined;
}

export default function check_for_loop_node(for_loop: ForLoopNode, status: CheckStatus) {
	if (for_loop.item_is_moved) {
		desugar_taking_loop(for_loop, status);
		return;
	}
	if (for_loop.list.node_type === "array" && for_loop.pattern) lower_pattern(for_loop, status);
	if (hoist_literal_list(for_loop, status)) return;
	// Desugar array value-iteration:
	//   for x of arr        (arr is an Array<T>)
	// becomes
	//   for __idx of 0..arr.length { var x = arr.at(__idx) }
	// so the element is obtained through `.at` (whose `index < self.length`
	// constraint is satisfied by the loop bounds) and the body sees `x` as a
	// value of type T. Desugar simple (value) list expressions and field
	// access chains (`holder.children`) — the chain is re-evaluated per
	// iteration, benign for load-only chains. A chain through a CALL result
	// (`arena.get(handle).children`) still falls through to the array path's
	// must-be-array-or-Enumerable error: its desugared `.at` bounds cannot be
	// discharged (see FOLLOWUP.md) and the shape miscompiles on aarch64.
	if (
		for_loop.list &&
		!(for_loop.list instanceof RangeNode) &&
		(for_loop.list.node_type === "value" || for_loop.list.node_type === "access")
	) {
		// type_from_value_node is read-only (no error side effects); the list is
		// checked normally below (or by the recursive call after desugaring).
		const list_type = type_from_value_node(for_loop.list, status);
		const walked = slot_walk_struct(list_type, status);
		if (walked) {
			desugar_slot_walk(for_loop, list_type, walked, status);
			return;
		}
		const iterable = for_loop.list.node_type === "value" && iterable_struct(list_type, status);
		if (iterable) {
			desugar_iterable(for_loop, iterable, status);
			return;
		}
		if (for_loop.pattern && (list_type.name || list_type.is_array)) {
			lower_pattern(for_loop, status);
		}
		// Only desugar when the monomorphized Array struct (providing `.at`) is
		// in scope — otherwise the generated `arr.at(i)` would be unresolved
		// (e.g. bare parse without the System library) — AND when the list's
		// `.at`/`.length` dispatch is well-defined: a heap `Array<T>`
		// (`storage_kind: "heap_array"`, struct methods) or a stack array with
		// a compile-time `length` (raw-index `.at`, constant `.length`). A raw
		// `int[]` PARAM (`storage_kind: "stack_array"`, no length) is a bare
		// element pointer — `.length`/`.at` on it are garbage — so it must NOT
		// desugar; the build's raw-iteration path uses the caller's stamped
		// compile-time length instead.
		const has_at =
			list_type.name !== undefined &&
			!!status.structs.find(
				(s) => s.name === "Array_" + list_type.name && s.functions.some((f) => f.name === "at"),
			);
		if (
			list_type.is_array &&
			// `for ref` over an array binds a TRUE element borrow in the
			// builder (a pointer to the slot, writes immediate) — desugaring
			// would replace that with a copy plus `arr.set` write-backs.
			!for_loop.item_is_ref &&
			((list_type.elem && !!list_type.length) ||
				(has_at && (list_type.storage_kind === "heap_array" || !!list_type.length)))
		) {
			// A nested array (`int[][]`) iterates its inner heap arrays: the
			// `.at`/`.length` accesses the desugar generates route through the
			// inline nested-array handling in check_access_node, so no
			// `Array_<elem>` mono is required. Requires a compile-time outer
			// length (a raw nested PARAM has no `.length` to bound the loop).
			// A nullable-element array binds the element (`int?`): the `.at`
			// read unwraps its wrapper slot (generic_arg_wrap.ts).
			const slot_elem = nullable_slot_element(list_type);
			desugar_array_for_loop(
				for_loop,
				list_type,
				list_type.elem ?? (slot_elem ? clone_type(slot_elem) : undefined),
				status,
			);
			for_loop.item_is_ref = false;
			check_for_loop_node(for_loop, status);
			return;
		}
		// `for x of v` over a `view T` (`view v = xs.slice(1, 3)`): the same
		// index loop over the view's intrinsic `.length` / `.at` (a view of a
		// nested array's rows binds each row as a borrow).
		if (list_type.is_view) {
			if (for_loop.item_is_ref) {
				add_error(
					status,
					"ref_iteration_not_supported_view",
					`'ref' iteration is not supported for a view — views are read-only`,
					for_loop.item.start,
				);
				return;
			}
			desugar_array_for_loop(for_loop, list_type, view_element_type(list_type), status);
			check_for_loop_node(for_loop, status);
			return;
		}
		// `for x of xs` over an `Enumerable<T>` conformer (`List<T>`,
		// `StableList<T>`, a user container) iterates ELEMENTS, exactly like
		// arrays: desugar to an index loop up to the count field that bounds
		// its `at` contract, with the element bound from `.at()`, so the
		// generated accesses verify like the array shape. The struct must
		// exist (bare parse without the System library has no `List` to
		// desugar against); otherwise fall through to the
		// must-be-array-or-Enumerable error below.
		const list_elem = list_element_type(list_type, status);
		if (list_elem) {
			// `for ref x of xs` binds each element in place — a writable
			// element borrow (`ref x = xs.at(i)`, the container's `slot_ptr`),
			// so writes land in the slot like `for ref` over an array. Only a
			// container whose elements can be borrowed in place (List,
			// StableList) has one.
			if (for_loop.item_is_ref && !slot_borrowable(for_loop.list, list_elem, status)) {
				add_error(
					status,
					"ref_iteration_not_available",
					`'ref' iteration isn't available for ${iterated_container_name(list_type, status)}: its elements can't be borrowed in place — index explicitly (for i of 0..xs.length) and use .set to write back`,
					for_loop.item.start,
				);
				return;
			}
			const writable = !!for_loop.item_is_ref;
			for_loop.item_is_ref = false;
			desugar_array_for_loop(for_loop, list_type, list_elem, status, true, writable);
			check_for_loop_node(for_loop, status);
			return;
		}
	}

	// The enclosing scope's values length when the body clone is taken:
	// moved names whose innermost declaration sits at or beyond this index —
	// including the loop item binding itself — are body-local and must not
	// persist.
	const body_base = status.values.length;
	// Exact field-path values on entry, for the post-loop invariant check.
	const exact_before = exact_paths_before_loop(status);
	let for_status = clone_status(status);
	for_status.loop_exit_moves = { base: body_base, broke: new Set(), continued: new Set() };

	if (for_loop.list) {
		// Diagnostics from this first pass are dropped if the loop is
		// hoisted below (the hoisted block re-checks the expression).
		const errors_before = for_status.errors.length;
		const warnings_before = for_status.warnings?.length ?? 0;
		check_node(for_loop.list, for_status);

		const list_type = type_from_value_node(for_loop.list, for_status);
		// `for x of <expr>` where <expr> resolves to a `List<T>` — including
		// field access chains (`holder.children`), whose types only resolve
		// NOW, after the expression was checked (the bare-variable desugar
		// gate above probes read-only, before checking, and cannot see a
		// field's type). The desugar produces the same index-loop shape, with
		// the cloned list expression re-checked fresh in the recursive pass.
		// Call-free chains only: a chain through a CALL result
		// (`arena.get(handle).children`) cannot discharge its desugared
		// `.at` bounds and miscompiles on aarch64 (see FOLLOWUP.md), so it
		// falls through to the clear must-be-array-or-Enumerable error.
		// An inline view expression (`for x of xs.slice(1, 3)`): the view
		// is a load-only (ptr, len) pair, so re-evaluating it per iteration
		// in the desugared index loop is safe.
		if (list_type.is_view && !for_loop.item_is_ref) {
			desugar_array_for_loop(for_loop, list_type, view_element_type(list_type), for_status);
			check_for_loop_node(for_loop, for_status);
			return;
		}
		// A heap `Array<T>` reached through a field chain (`self.kids`): the
		// pre-check gate above can't see a field's type, and the raw-array
		// fallthrough has no compile-time length to bound the loop (the C
		// build iterated zero times). Same index-loop desugar as a local.
		// The loop may be the first use of `Array_<elem>` in the program, so
		// instantiate it here instead of relying on an earlier one.
		if (list_type.storage_kind === "heap_array") instantiate_generic_type(list_type, for_status);
		if (
			list_type.storage_kind === "heap_array" &&
			!for_loop.item_is_ref &&
			for_loop.list.node_type === "access" &&
			chain_is_call_free(for_loop.list) &&
			!!list_type.name &&
			for_status.structs.some(
				(s) => s.name === "Array_" + list_type.name && s.functions.some((f) => f.name === "at"),
			)
		) {
			desugar_array_for_loop(for_loop, list_type, list_type.elem, for_status);
			check_for_loop_node(for_loop, for_status);
			return;
		}
		// A hash table reached through a field chain or returned by a call, or
		// a pattern over one of the shapes below: handled as at the top, with
		// the diagnostics of this first look at the list dropped.
		const walked = slot_walk_struct(list_type, for_status);
		if (walked || for_loop.pattern) {
			for_status.errors.splice(errors_before);
			for_status.warnings?.splice(warnings_before);
			if (!walked) {
				lower_pattern(for_loop, status);
				check_for_loop_node(for_loop, status);
			} else if (is_call_result(for_loop.list)) {
				hoist_list(for_loop, status);
			} else {
				desugar_slot_walk(for_loop, list_type, walked, status);
			}
			return;
		}
		const iterable = iterable_struct(list_type, for_status);
		if (iterable) {
			for_status.errors.splice(errors_before);
			for_status.warnings?.splice(warnings_before);
			desugar_iterable(for_loop, iterable, status);
			return;
		}
		if (is_channel_type(list_type, for_status)) {
			for_status.errors.splice(errors_before);
			for_status.warnings?.splice(warnings_before);
			if (desugar_channel_for_loop(for_loop, status)) return;
		}
		// `for v of make_list()` / `for v of l.copy()`: a List returned by a
		// call is a fresh value nothing else names — bind it to a hidden
		// local and iterate that (the call runs once; the local is freed
		// when the loop's block ends).
		// An array returned by a call is hoisted the same way: the hidden
		// declaration hoists the call's own argument temps (`Pick.one`)
		// ahead of it, where the C loop's inline list temp put them inside
		// its initializer.
		if (
			!for_loop.item_is_ref &&
			is_call_result(for_loop.list) &&
			(!!list_element_type(list_type, for_status) || (list_type.is_array && !list_type.elem))
		) {
			const list = for_loop.list;
			const dropped_errors = for_status.errors.splice(errors_before);
			const dropped_warnings = for_status.warnings?.splice(warnings_before) ?? [];
			if (hoist_list(for_loop, status)) return;
			for_loop.list = list;
			for_status.errors.push(...dropped_errors);
			for_status.warnings?.push(...dropped_warnings);
		}
		const chained_list_elem = list_element_type(list_type, for_status);
		if (chained_list_elem && chain_is_call_free(for_loop.list)) {
			if (for_loop.item_is_ref) {
				add_error(
					for_status,
					"ref_iteration_not_supported_index",
					`'ref' iteration is not supported for ${iterated_container_name(list_type, status)} — index explicitly (for i of 0..xs.length) and use .set to write back`,
					for_loop.item.start,
				);
				return;
			}
			desugar_array_for_loop(for_loop, list_type, chained_list_elem, for_status, true);
			check_for_loop_node(for_loop, for_status);
			return;
		}

		if (!list_type.is_array && list_type.name) {
			add_error(
				for_status,
				"for_not_iterable",
				`For loop list must be an array or Enumerable, not ${list_type.name}`,
				for_loop.list.start,
			);
		}

		// `for ref x of arr` writes each element back via arr[idx] = x, which
		// requires a mutable array. Reject it on a const binding.
		if (for_loop.item_is_ref && list_type.is_array && for_loop.list.node_type === "value") {
			const list_name = (for_loop.list as ValueNode).value;
			// The `var` spelling is REQUIRED here (const would fail, if not
			// now then at the first element write-back) — record the binding
			// for the warning pass, which would otherwise recommend `const`
			// for an array this loop borrows mutably.
			status.mutated_local_names?.add(list_name);
			// findLast: the innermost declaration wins (mirrors the read path).
			const list_value = for_status.values.findLast((v) => v.name === list_name);
			if (list_value && list_value.declaration !== "var") {
				add_error(
					for_status,
					"ref_iteration_requires",
					`'ref' iteration requires a 'var' array, but '${list_name}' is const`,
					for_loop.list.start,
				);
			}
		}

		if (for_loop.item) {
			if (for_loop.item_is_ref && for_loop.list instanceof RangeNode) {
				add_error(
					for_status,
					"ref_iteration_needs_array",
					`'ref' is only valid for array element iteration (for ref x of arr), not ranges or Enumerable types`,
					for_loop.item.start,
				);
			}
			for_loop.item.type = new Type(list_type.name);
			// A generic element (`...Coroutine<int>`) keeps its type
			// arguments, or the binding reads as the bare template.
			if (list_type.type_args?.length) {
				for_loop.item.type.type_args = list_type.type_args.map(clone_type);
			}
			// A raw nullable-element array (`int?[]` param) iterates its
			// wrapper slots: bind the slot to a hidden name and open the
			// body with `const x = <slot>.value` (generic_arg_wrap.ts).
			const slot_elem = nullable_slot_element(list_type);
			if (slot_elem && for_loop.item_is_ref) {
				add_error(
					for_status,
					"ref_iteration_not_supported_over",
					`'ref' iteration is not supported over an array of ${slot_elem.named_type ? `'${slot_elem.named_type}'` : "nullable elements"} — index explicitly (for i of 0..xs.length) and use .set to write back`,
					for_loop.item.start,
				);
			} else if (slot_elem) {
				const item = for_loop.item;
				const hidden = `_wrapped_${status.var_name_counter.value++}`;
				const field = new AccessFieldNode(item.start, "value", clone_type(slot_elem));
				field.generic_unwrap = true;
				const read = new AccessNode(
					item.start,
					new ValueNode(item.start, hidden, new Type(list_type.name)),
					field,
				);
				for_loop.statements.unshift(
					new DeclarationNode(item.start, "private", "const", item.value, undefined, read),
				);
				item.value = hidden;
			}

			let range_lower: number | undefined;
			let range_upper: number | undefined;

			if (for_loop.list instanceof RangeNode) {
				const range = for_loop.list;
				if (range.left_value.node_type === "value") {
					range_lower = parseInt((range.left_value as ValueNode).value, 10);
					if (isNaN(range_lower)) range_lower = undefined;
				}
				// Evaluate right bound: literal or .length access
				range_upper = evaluate_range_bound_value(range.right_value, for_status);
				for_loop.bound_is_stable = range_bound_is_stable(range.right_value, for_status);
			}

			// If the upper bound isn't a compile-time number, track the expression
			// so flow-sensitive bounds checking can use it (e.g. 0..list.length)
			let upper_bound_expr: string | undefined;
			if (for_loop.list instanceof RangeNode && range_upper === undefined) {
				upper_bound_expr = expr_to_string((for_loop.list as RangeNode).right_value, for_status);
			}
			// An end that names a const defined as `x ± k` (`const len = m +
			// 1`) bounds the item by the definition too, as `0..m + 1` would.
			const upper_bound_exprs = upper_bound_expr ? [upper_bound_expr] : undefined;
			if (upper_bound_expr && /^[A-Za-z_]\w*$/.test(upper_bound_expr)) {
				const def = for_status.values.findLast((v) => v.name === upper_bound_expr)?.defined_as;
				if (def) upper_bound_exprs!.push(def);
			}

			for_status.values.push({
				declaration: for_loop.item_is_ref ? "var" : "const",
				name: for_loop.item.value,
				type: for_loop.item.type,
				is_set: true,
				range_lower,
				range_upper,
				upper_bound_exprs,
				upper_bound_expr,
				decl_key: for_loop.list instanceof RangeNode ? (for_loop.item_key ??= {}) : undefined,
			});
		}
	}

	if (for_loop.iterated_container) {
		for_status.iterated_containers = [
			...(for_status.iterated_containers ?? []),
			for_loop.iterated_container,
		];
	}
	for_status.loop_continues = [];
	for_status.loop_breaks = undefined;
	for_status.loop_stores = [];
	const borrows = enter_loop_borrows(for_status, body_base);
	const facts_before = snapshot_facts(for_status);
	widen_loop_entry(for_loop, for_status);
	const trial = prepare_trial(for_loop, facts_before, for_status);
	if (!trial) mark_nullable_assigned(for_loop, for_status);
	check_block_node(for_loop, for_status);

	if (for_loop.update) {
		check_node(for_loop.update, for_status);
		for_loop.update = scope_loop_update(for_loop.update, for_status);
	}
	note_stores(trial, for_status, status);
	settle_trial(trial, for_status);
	check_null_entry(trial, for_status, status);

	// The body may have executed before the post-loop code, so invalidations
	// performed in it persist into the enclosing scope.
	const falls_through = exit_kind(for_loop) === undefined;
	settle_loop_borrows(borrows, for_status, status, falls_through);

	// Moved-variable reconciliation: same one-way union as while — a move
	// inside the body (or update) survives the loop, since the body may run
	// before the post-loop code; a body-local re-initialization cannot
	// un-move a name the parent had moved (zero iterations leave it moved),
	// and body-local declarations (shadows, fresh locals, the loop item)
	// never persist their moves.
	reconcile_loop_moves(status, for_status, for_loop, body_base);

	// Variables the body assigns may hold any iteration's value after the
	// loop (see check_while_loop_node).
	forget_loop_assigned_bounds(for_loop, status);
	forget_loop_changed_paths(for_loop, status);
	forget_globals_in_loop(for_loop, status);
	mark_nulled(for_loop, for_status, status);
	keep_loop_invariant_paths(for_loop, exact_before, for_status, status);
	keep_reset_paths(trial, exact_before, status);
	keep_stored_facts(trial, status);
}

/**
 * Rewrite `for x of arr` in place into `for __idx of 0..arr.length { x = arr.at(__idx) }`.
 *
 * By default `x` is const (read-only). For `for ref x of arr` the desugaring is
 * copy-out / mutate / copy-back: `var x = arr.at(__idx)` is prepended and
 * `arr.set(__idx, x)` is appended, with the write-back duplicated before every
 * break/continue so mutations persist on all exit paths. (The write-back is
 * skipped on `return`, matching Rust's copy semantics.)
 */

/**
 * Whether an iterable expression contains no call segments — the guard for
 * the post-check List desugar (`for x of holder.children`). A chain through
 * a CALL result (`arena.get(handle).children`) cannot discharge the
 * desugared `.at` bounds and miscompiles on aarch64 (FOLLOWUP.md), so it
 * keeps the clear must-be-array-or-Enumerable error.
 */
/** A call, or a method call at the end of a chain (`l.copy()`). */
function is_call_result(node: BaseNode): boolean {
	if (node.node_type === "func_call") return true;
	return (
		node.node_type === "access" &&
		(node as import("../nodes/AccessNode.ts").default).access.node_type === "access_func"
	);
}

function chain_is_call_free(node: import("../nodes/BaseNode.ts").default): boolean {
	if (!node || typeof node !== "object") return true;
	if (node.node_type === "func_call") return false;
	if (node.node_type === "access") {
		const access = node as import("../nodes/AccessNode.ts").default;
		if (access.access.node_type === "access_func") return false;
		return chain_is_call_free(access.target);
	}
	return true;
}

/**
 * Whether any statement in the loop body declares a nested function, which
 * could capture the element-borrow binding past its iteration — that shape
 * keeps the owning per-iteration copy. (The body can't change the container
 * itself: enforce_root_not_frozen rejects that.)
 */
function body_nests_funcs(statements: BaseNode[]): boolean {
	const visit = (node: BaseNode | undefined | null): boolean => {
		if (!node || typeof node !== "object") return false;
		if (node.node_type === "func") return true;
		for (const key of Object.keys(node)) {
			if (key === "parent" || key === "scope") continue;
			const val = (node as unknown as Record<string, unknown>)[key];
			if (Array.isArray(val)) {
				for (const item of val) if (visit(item as BaseNode)) return true;
			} else if (val && typeof val === "object" && "node_type" in val) {
				if (visit(val as BaseNode)) return true;
			}
		}
		return false;
	};
	for (const stmt of statements) {
		if (visit(stmt)) return true;
	}
	return false;
}

/**
 * Whether an element type can take the element-borrow loop binding: a plain
 * (non-nullable, non-array, non-view) value struct with a concrete
 * (non-generic, non-class) layout, or a `string` (the slot-store convention
 * landed: a write through the binding materializes the new pair temp-first
 * and reclaims the displaced row — the same discipline a `ref string`
 * element borrow takes). Scalars have no copy to elide and unresolved
 * generics defer.
 */
function element_type_is_borrowable(t: Type, status: CheckStatus): boolean {
	if (!t.name) return false;
	if (t.is_array || t.is_view || t.is_nullable) return false;
	if (t.name === "string") return true;
	const elem = status.structs.find((s) => s.name === t.name || s.name === mono_type_name(t));
	return !!elem && !elem.is_class && !elem.is_simple_type && !elem.is_generic;
}

/**
 * Whether `list.at(i)` can bind its element in place: the container exposes
 * the slot-borrow primitive (element_slot_load: `List`, `StableList`) and
 * the element is a plain binding target (not nullable, an array or a view).
 */
function slot_borrowable(list: BaseNode, elem: Type, status: CheckStatus): boolean {
	// (One of a named type is inside the struct that proves what is written to it.)
	if (elem.named_type) return false;
	if (elem.is_nullable || elem.is_array || elem.is_view) return false;
	if (value_from_value_node(list) === "?") return false;
	const probe = new AccessFunctionCallNode(list.start, "at", new Type(""), [
		new ValueNode(list.start, "__for_probe"),
	]);
	return !!element_slot_load(new AccessNode(list.start, clone_node(list), probe), status);
}

/** What `.at` on a view yields: a row (view of a nested array's rows), a
 *  `char` (a string's own view), or the view's `T` (undefined: the name). */
function view_element_type(view: Type): Type | undefined {
	if (view.elem) return view.elem;
	if (view.name === "string" && !view.view_of_elements) return new Type("char");
	return undefined;
}

function desugar_array_for_loop(
	for_loop: ForLoopNode,
	array_type: Type,
	elem_type?: Type,
	status?: CheckStatus,
	is_list = false,
	writable = false,
) {
	const list = for_loop.list;
	// A List-shaped container: the body may read it but not change it
	// (enforce_root_not_frozen) — the loop borrows its elements and re-reads
	// its length every iteration.
	if (is_list) {
		const iterated = root_and_path_of(list);
		if (iterated) for_loop.iterated_container = iterated;
	}
	const start = list.start;
	const original_item = for_loop.item;
	const idx_name = `__for_idx_${original_item.value}`;

	// The ELEMENT BORROW (PERF_PLAN item 4, the for-of half): when the
	// container is a slot-borrowable List/StableList and the element is a
	// plain mv struct, bind the loop variable as a SLOT ALIAS
	// (`is_ref_binding` → the checker's element-borrow rewrite → `slot_ptr`)
	// instead of deep-copying the element out every iteration. Gated to
	// shapes where the alias is indistinguishable from the copy:
	//   - the body can't change the container (enforce_root_not_frozen
	//     rejects that), and
	//   - the body declares no nested function (a lambda could capture the
	//     alias past its iteration's lifetime).
	// Reads see the same values, writes through the binding are rejected in
	// both worlds (deep-const), and `mv x` outcomes are identical, so the
	// elision never changes behavior.
	// A `for ref` item is always the element borrow (the caller checked
	// the container supports it), and a writable one.
	let loop_borrow = writable;
	if (!writable && elem_type && status) {
		const container_name = value_from_value_node(list);
		if (
			container_name !== "?" &&
			!body_nests_funcs(for_loop.statements) &&
			element_type_is_borrowable(elem_type, status)
		) {
			loop_borrow = slot_borrowable(list, elem_type, status);
		}
	}

	// The loop variable becomes the hidden index.
	for_loop.item = new ValueNode(original_item.start, idx_name);

	// list := 0 .. <bound>, where <bound> is the array's compile-time length
	// when known (e.g. `Array(1,2,3)`), otherwise `arr.length` (dynamic arrays
	// such as those from `Array.with`). A heap `Array<T>`
	// (`storage_kind: "heap_array"`) whose type carries a STAMPED compile-time
	// length (e.g. the literal passed to a param at a call site) must still
	// use the RUNTIME `arr.length` — the stamped length is per-call and would
	// be wrong for a different-length argument. A `List<T>` has no
	// compile-time length; its `.length` field always bounds `.at`.
	const zero = new ValueNode(start, "0");
	// An Enumerable conformer counts up to the field path its `at` contract
	// bounds the index by (`count`, or `items.length` on a wrapper).
	const count_path = (
		(status && enumerable_shape_of(array_type, status)?.count_field) ??
		"length"
	).split(".");
	const bound =
		elem_type !== undefined || array_type.storage_kind === "heap_array" || !array_type.length
			? count_path.reduce<BaseNode>(
					(target, field) => new AccessNode(start, target, new AccessFieldNode(start, field)),
					clone_node(list),
				)
			: clone_node(array_type.length);
	for_loop.list = new RangeNode(start, zero, bound);

	// Prepend to the body: const <original_item> = arr.at(__idx)
	const at_call = new AccessFunctionCallNode(start, "at", new Type(""), [
		new ValueNode(start, idx_name),
	]);
	const at_access = new AccessNode(start, clone_node(list), at_call);
	const decl = new DeclarationNode(
		original_item.start,
		"private",
		"const",
		original_item.value,
		elem_type ?? new Type(array_type.name),
		at_access,
	);
	decl.is_loop_iterator = true;
	if (loop_borrow) decl.is_ref_binding = true;
	if (writable) {
		// Like a written `ref x = xs.at(i)`, which normalizes to `var`: the
		// alias can be written through (and take `ref self` calls).
		decl.declaration = "var";
		decl.writable_loop_borrow = true;
	}
	for_loop.statements.unshift(decl);
}

/** Whether a range bound reads the same on every pass: a numeric literal or
 *  a `const` name. Anything else is snapshotted before the loop (the bound
 *  is read once on every backend). */
function range_bound_is_stable(node: BaseNode, status: CheckStatus): boolean {
	if (node.node_type !== "value") return false;
	const name = (node as ValueNode).value;
	if (/^-?[0-9]/.test(name)) return true;
	return status.values.findLast((v) => v.name === name)?.declaration === "const";
}

function evaluate_range_bound_value(node: BaseNode, status: CheckStatus): number | undefined {
	const val = evaluate_numeric_or_bool(node, status);
	if (typeof val === "number") return val;
	return undefined;
}
