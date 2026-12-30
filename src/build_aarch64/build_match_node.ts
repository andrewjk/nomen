import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import { is_array_element_read_value } from "../build_common/element_copy.ts";
import {
	drop_taken_temp,
	is_owned_scrutinee,
	match_arms_alias_payload_yields,
	takes_temp,
} from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type { NirStmt } from "../nir/nir.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import MatchNode from "../nodes/MatchNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { emit_address_of } from "./build_access_node.ts";
import build_node from "./build_node.ts";
import { build_block_with_cursor } from "./emit_nir.ts";
import {
	enter_scope_frame,
	exit_scope_frame,
	emit_enum_payload_frees,
	set_trait_class_local,
} from "./utils/auto_destroy.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { with_dest_hints_parked } from "./utils/dest_hints.ts";
import { allocate_stack_space } from "./utils/stack_var.ts";
import {
	emit_enum_payload_binding_load,
	get_enum_case_index,
	get_enum_payload_offset,
	get_enum_size,
	get_type_size,
} from "./utils/struct_layout.ts";

let label_counter = 0;

export function reset_label_counter() {
	label_counter = 0;
}

/** Extract the case tag from a match pattern node.
 *  Handles `Enum.caseName` (AccessNode), `.caseName` (ValueNode), and the
 *  mangled `Enum_caseName` form produced by the shorthand rewrite. */
function extract_case_tag(match_value: BaseNode, enum_name: string): string | null {
	if (match_value.node_type === "access") {
		const access = (match_value as AccessNode).access;
		if (access.node_type === "access_field") {
			return (access as AccessFieldNode).name;
		}
		return null;
	}
	if (match_value.node_type === "value") {
		const v = (match_value as ValueNode).value;
		if (v.startsWith(".")) return v.substring(1);
		if (v.startsWith(enum_name + "_")) return v.substring(enum_name.length + 1);
	}
	return null;
}

/** Emit the case index (tag value) for a match pattern. Enum-with-data
 *  shorthand ValueNodes would otherwise build a full tag+payload temp, but
 *  the comparison only needs the tag. */
function emit_pattern_tag(match_value: BaseNode, enum_name: string, status: BuildStatus) {
	if (match_value.node_type === "value") {
		const v = match_value as ValueNode;
		const case_tag = extract_case_tag(v, enum_name);
		if (case_tag) {
			const idx = get_enum_case_index(enum_name, case_tag, status);
			emit_asm(status, `mov x0, #${idx}\n`);
			return;
		}
	}
	build_node(match_value, status);
}

export default function build_match_node(
	node: MatchNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "switch_match" },
) {
	return with_dest_hints_parked(status, () => build_match_node_inner(node, status, nir));
}

function build_match_node_inner(
	node: MatchNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "switch_match" },
) {
	const label = label_counter++;
	const old_scoped_declarations = enter_scope_frame(status);
	const match_type = type_from_value_node(node.value);
	const match_type_name = match_type?.name;
	const enum_with_data = match_type_name
		? status.enums.find((e) => e.name === match_type_name && e.has_associated_data)
		: null;

	// The scrutinee (tag + address for enum-with-data, plain value otherwise)
	// lives in stack slots, NOT callee-saved registers: x19 holds `self` in
	// struct methods and x19–x22 hold struct/enum params, so stashing the
	// scrutinee there would corrupt them inside the match arms (self.field
	// reads in an arm would dereference the enum tag → SIGSEGV).
	const tag_slot = allocate_stack_space(status, 8, 8);
	let addr_slot = 0;

	// A scrutinee that is not a plain identifier (e.g. a method call) is
	// HOISTED into a match-owned blob slot: the value is copied once (a raw
	// address would point into the callee's dead frame), and the temp owns
	// its string payloads so they can be freed when the match ends.
	let scrutinee_is_temp = false;
	// An arm moved the variable scrutinee's tuple payload out
	// (check_match_node): the variable no longer owns it.
	if (node.scrutinee_payload_moved && node.value.node_type === "value") {
		if (!status.moved) status.moved = new Set();
		status.moved.add(String((node.value as { value?: unknown }).value));
	}
	let temp_blob_slot = 0;
	// An OWNED temp blob's payloads are freed at match end, so arm values that
	// ALIAS its payloads (a yield rooted at an arm binding) must strdup into
	// the join INSIDE the arm — force the string-join normalization for the
	// arm build (the consumers' `match_arms_alias_payload_yields`
	// classification agrees, so the join point does not strdup again).
	const old_join_owned = status.join_needs_owned_string;

	// For an enum with associated data we need the ADDRESS of the scrutinee
	// (so we can read its tag at +0 and payload bytes at +8…); a plain
	// build_node would load only the tag word for a bare variable reference.
	if (enum_with_data) {
		addr_slot = allocate_stack_space(status, 8, 8);
		// Only CALL-shaped scrutinees become owned temps: their result blob
		// would otherwise point into the callee's dead frame and its string
		// payloads would leak. A field access keeps pointing at its owner.
		scrutinee_is_temp = is_owned_scrutinee(node.value);
		if (scrutinee_is_temp && match_arms_alias_payload_yields(node)) {
			status.join_needs_owned_string = true;
		}
		if (scrutinee_is_temp) {
			const enum_size = get_enum_size(enum_with_data.name, status);
			temp_blob_slot = allocate_stack_space(status, enum_size, 8);
			if (takes_temp(node.value)) {
				emit_address_of(node.value, status);
				drop_taken_temp(node.value, status);
			} else {
				build_node(node.value, status);
			}
			ensure_newline(status);
			// Copy the returned blob (x0 = &tag+payload) into the slot.
			for (let off = 0; off < enum_size; off += 8) {
				emit_asm(status, `ldr x9, [x0, #${off}]\n`);
				emit_asm(status, `str x9, [x29, #${temp_blob_slot + off}]\n`);
			}
			emit_asm(status, `add x0, x29, #${temp_blob_slot}\n`);
		} else {
			emit_address_of(node.value, status);
		}
	} else {
		build_node(node.value, status);
	}
	ensure_newline(status);

	if (enum_with_data) {
		emit_asm(status, `str x0, [x29, #${addr_slot}]\n`);
		emit_asm(status, `ldr x9, [x0]\n`);
		emit_asm(status, `str x9, [x29, #${tag_slot}]\n`);
	} else {
		emit_asm(status, `str x0, [x29, #${tag_slot}]\n`);
	}

	// A return/break/continue out of an arm skips the match-end reclaim:
	// free the owned temp's payloads (tag-guarded, keeping a moved-out
	// case's) on the way out.
	const temp_name = `_match_scrutinee_${label}`;
	// An array element read (`arr.at(i)`) borrows the slot: the array still
	// owns those payloads, so the temp copy must not free them.
	const scrutinee_borrowed = is_array_element_read_value(node.value);
	const exit_reclaim =
		scrutinee_is_temp && enum_with_data && !scrutinee_borrowed
			? {
					emit: () => {
						status.stack_offsets!.set(temp_name, temp_blob_slot);
						emit_enum_payload_frees(
							status,
							enum_with_data.name,
							temp_name,
							node.payload_moved_out ? new Set(node.payload_moved_out) : undefined,
						);
					},
					loop_depth: status.loop_labels?.length ?? 0,
					owner: status.function_return_label,
					match: node.handover_id,
				}
			: undefined;
	if (exit_reclaim) (status.exit_reclaims ??= []).push(exit_reclaim);

	// Snapshot the Buffer data-pointer cache before the match so each case
	// starts from the dominating (pre-match) state and a cache entry loaded in
	// one case is dropped on restore (sound: not valid in a sibling case).
	const pre_cache = status.buffer_data_cache;
	const pre_array_cache = status.array_ptr_cache;

	for (let i = 0; i < node.cases.length; i++) {
		status.scoped_declarations = [];

		// For an enum-with-data case that binds payload fields
		// (`case .fixed(x) -> …`), allocate a stack slot per binding, load the
		// payload value out of the matched enum (at x20), and bind the name to
		// that slot so the branch reads it like a local variable.
		const match_case = node.cases[i];
		// The bindings hide any alias of the same name for this arm. One the
		// arm changes holds the payload's address (MatchCase.lent_params).
		const outer_refs = [status.function_ref_params, status.ref_slot_vars];
		if (match_case.params) {
			[status.function_ref_params, status.ref_slot_vars] = outer_refs.map((refs) => {
				const own = new Set(refs);
				for (const name of match_case.params!) own.delete(name);
				for (const name of match_case.lent_params ?? []) own.add(name);
				return own;
			});
		}
		if (enum_with_data && match_case.params && match_case.params.length > 0) {
			const case_tag = extract_case_tag(match_case.match_value, enum_with_data.name);
			const enum_case = case_tag
				? enum_with_data.cases.find((c) => c.name === case_tag)
				: undefined;
			if (enum_case) {
				for (let j = 0; j < match_case.params.length; j++) {
					const param_name = match_case.params[j];
					const field = enum_case.params[j];
					if (!field) continue;
					// A class/trait payload binding holds the INSTANCE POINTER
					// (a borrow of the payload the enum value owns). Track it
					// scope-keyed so trait method dispatch dereferences the
					// slot to reach the instance's vtable (build_access_node).
					const is_class =
						!!field.type.name &&
						!!structs_named(status.structs, field.type.name).find((s) => s.is_class);
					const is_trait =
						!!field.type.name && !!status.traits.find((t) => t.name === field.type.name);
					if ((is_class || is_trait) && !field.type.is_array) {
						set_trait_class_local(status, param_name, field.type.name);
					}
					const payload_off = get_enum_payload_offset(
						enum_with_data.name,
						enum_case.name,
						field.name,
						status,
					);
					const is_lent = !!match_case.lent_params?.includes(param_name);
					const size = is_lent ? 8 : get_type_size(field.type, status);
					const slot = allocate_stack_space(status, Math.max(size, 8));
					status.stack_offsets!.set(param_name, slot);
					// Copy the payload value out of the matched enum into the
					// binding's slot. The base address is reloaded from its
					// slot first (calls in an earlier binding may have clobbered
					// x10); a string payload copies BOTH halves, a multi-word
					// value payload (struct / nested enum) copies every word.
					emit_asm(status, `ldr x10, [x29, #${addr_slot}]\n`);
					if (is_lent) {
						emit_asm(status, `add x9, x10, #${payload_off}\n`);
						emit_asm(status, `str x9, [x29, #${slot}]\n`);
					} else {
						emit_enum_payload_binding_load(status, "x10", payload_off, slot, field.type);
					}
					// Register the binding as a scoped declaration so the branch
					// can resolve its type (e.g. for follow-up to_string).
					const binding = new DeclarationNode(
						match_case.match_value.start,
						"private",
						"const",
						param_name,
						field.type,
						undefined,
					);
					// A borrow of the payload: an early return out of the arm
					// must not destroy it (the matched value owns it).
					(binding as DeclarationNode & { enum_payload_binding?: boolean }).enum_payload_binding =
						true;
					if (is_lent) binding.is_ref_binding = true;
					status.scoped_declarations.push(binding);
				}
			}
		}

		if (enum_with_data) {
			emit_pattern_tag(match_case.match_value, enum_with_data.name, status);
		} else {
			build_node(match_case.match_value, status);
		}
		ensure_newline(status);
		emit_asm(status, `ldr x9, [x29, #${tag_slot}]\n`);
		emit_asm(status, `cmp x0, x9\n`);

		if (i < node.cases.length - 1 || node.else_branch) {
			emit_asm(status, `bne case_next_${label}_${i}\n`);
		} else {
			emit_asm(status, `bne end_match_${label}\n`);
		}
		status.buffer_data_cache = new Map(pre_cache);
		status.array_ptr_cache = new Map(pre_array_cache);
		build_block_with_cursor(match_case.branch, nir?.arms[i]?.branch, status);
		[status.function_ref_params, status.ref_slot_vars] = outer_refs;
		emit_asm(status, `b end_match_${label}\n`);

		emit_asm(status, `case_next_${label}_${i}:\n`);
	}

	if (node.else_branch) {
		status.scoped_declarations = [];
		status.buffer_data_cache = new Map(pre_cache);
		status.array_ptr_cache = new Map(pre_array_cache);
		build_block_with_cursor(node.else_branch, nir?.otherwise ?? undefined, status);
	}

	status.buffer_data_cache = pre_cache;
	status.array_ptr_cache = pre_array_cache;

	if (exit_reclaim) status.exit_reclaims!.pop();
	emit_asm(status, `end_match_${label}:\n`);
	status.join_needs_owned_string = old_join_owned;

	// A hoisted scrutinee temp dies with the match: free its string payloads
	// (tag-guarded). Identifier/field scrutinees are NOT freed here — their
	// owner outlives the match and keeps ownership. A case listed in
	// `payload_moved_out` (the `try/catch` success arm) transferred its
	// payload OUT as the match's value — the result owns it now.
	if (scrutinee_is_temp && enum_with_data && !scrutinee_borrowed) {
		status.stack_offsets!.set(temp_name, temp_blob_slot);
		emit_enum_payload_frees(
			status,
			enum_with_data.name,
			temp_name,
			node.payload_moved_out ? new Set(node.payload_moved_out) : undefined,
		);
	}

	exit_scope_frame(status, old_scoped_declarations);
}
