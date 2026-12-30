import type BuildStatus from "../build_c/BuildStatus.ts";
import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import { has_string_fields } from "../build_common/has_string_fields.ts";
import {
	in_place_field_path_owners,
	in_place_field_path_root_struct_name,
	in_place_push_facts,
	in_place_receiver_path,
	type InPlacePushFacts,
} from "../build_common/in_place_push.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import build_node from "./build_node.ts";
import { emit_free } from "./utils/audit.ts";
import { transfer_string_donor } from "./utils/auto_destroy.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import {
	allocate_stack_space,
	emit_deref_var_address,
	emit_var_address,
	is_local_ref_var,
} from "./utils/stack_var.ts";
import { get_field_offset, get_struct_size } from "./utils/struct_layout.ts";

/**
 * Load a heap `Array<T>` receiver's ELEMENT BASE into x0 — the pointer every
 * Array method call site passes (`[[local]] + 8`: the block's first word is
 * the length). Mirrors the inline .at/.set receiver branches in
 * build_access_node; the in-place store stamps only bare-local receivers, so
 * the param/field-path branches cannot reach here, but the ref-local and
 * heap-local shapes still can.
 */
function emit_array_element_base(status: BuildStatus, name: string): void {
	if (is_local_ref_var(name, status)) {
		emit_deref_var_address(status, "x0", name);
		return;
	}
	if (status.heap_array_vars?.has(name)) {
		emit_var_address(status, "x0", name);
		emit_asm(status, `ldr x0, [x0]\n`);
		emit_asm(status, `add x0, x0, #8\n`);
		return;
	}
	emit_var_address(status, "x0", name);
}

/**
 * The root hop's owner for a field-path receiver (`self` → the method
 * receiver's struct, a local → its declared type); undefined for a bare
 * value target, whose type rides `type_from_value_node` instead.
 */
function field_path_root_struct(status: BuildStatus, target: BaseNode): string | undefined {
	const path = in_place_receiver_path(target);
	if (!path?.fields.length) return undefined;
	return in_place_field_path_root_struct_name(status, path.root);
}

/**
 * The in-place construction guarantee, container-push tranche.
 *
 * Lowers a checker-stamped `items.push(<call>)` as:
 *
 *     bl List_<T>_reserve(&items, 1)     — growth, exactly push's policy
 *     slot := [items.items.data + length * elem_size]   — spilled to a frame
 *     <call> constructed into slot       — sret via x8, or x0/x1 pair store
 *     items.length += 1
 *
 * versus the hoisted lowering this replaces: the call result into a
 * `_param_N` stack temp, `bl List_<T>_push` whose callee-copies `mv value`
 * memcpys the temp into the slot, then the temp's scope-exit free. The temp
 * home, the struct copy, and the free all disappear; the slot store that
 * remains is the one store Goose's model also performs (the callee writes
 * the caller's memory).
 *
 * Register discipline: every scratch here (x9-x11) dies before the argument
 * build, and the slot address lives in a FRAME SLOT — a `bl` inside the
 * argument call cannot invalidate it, so the store re-derives nothing and
 * the length bump re-derives the receiver from its name. The sret preset
 * rides the existing declaration-initializer protocol (`call_x8_preset`);
 * `call_x8_slot_offset` extends its post-`bl` re-preset to a spilled
 * address, since the destination is not a nameable local.
 */
export function build_in_place_push(
	node: { target: BaseNode },
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): boolean {
	// A `set` stamp re-uses `in_place_push_index` for the value argument —
	// the store lowering claims it first (build_access_node dispatches the
	// store before this), so a kind stamp here means dispatch fell through
	// out of order.
	if (access_func.in_place_store_kind !== undefined) return false;
	const idx = access_func.in_place_push_index;
	if (idx === undefined) return false;
	const elem_type: Type | undefined = type_from_value_node(access_func.params[idx]);
	const recv_type = type_from_value_node(node.target);
	// The receiver's value-node type can still carry the GENERIC name (`List`)
	// at build time — the mono name is what the reserve label, the field
	// offsets and the Buffer element layout are computed against.
	const recv_mono = recv_type ? mono_type_name(recv_type) : undefined;
	const facts = in_place_push_facts(
		access_func,
		node.target,
		recv_mono,
		elem_type,
		status.structs as readonly StructNode[],
		false,
		field_path_root_struct(status, node.target),
	);
	if (!facts?.bump_field) return false;
	emit_in_place_push(facts, status);
	return true;
}

/**
 * `items.push(mv s)` and `items.push(<call held in a temp>)` for strings:
 * the slot takes the local's (ptr, len) and the local is marked moved. The
 * push itself would copy the bytes and leave the original to be freed. False
 * when the local doesn't own its bytes.
 */
export function build_string_take_push(
	node: { target: BaseNode },
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): boolean {
	const idx = access_func.string_take_index;
	if (idx === undefined) return false;
	const arg = access_func.params[idx];
	const name = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
	if (!name || !status.heap_strings?.has(name)) return false;
	const recv_type = type_from_value_node(node.target);
	const facts = in_place_push_facts(
		access_func,
		node.target,
		recv_type ? mono_type_name(recv_type) : undefined,
		type_from_value_node(arg) ?? status.variable_types?.get(name),
		status.structs as readonly StructNode[],
		false,
		field_path_root_struct(status, node.target),
	);
	if (!facts?.bump_field || !facts.elem_is_string) return false;
	const emit_addr = (reg: string) => emit_receiver_address(facts, status, reg);
	const slot = emit_reserve_and_slot(status, emit_addr, facts.list_mono, "string", true);
	build_node(arg, status);
	ensure_newline(status);
	emit_asm(status, `ldr x10, [x29, #${slot}]\n`);
	emit_asm(status, `stp x0, x1, [x10]\n`);
	status.last_result_is_heap = false;
	bump_count(status, emit_addr, facts.list_mono, facts.bump_field);
	transfer_string_donor(status, name);
	return true;
}

function emit_in_place_push(facts: InPlacePushFacts, status: BuildStatus): void {
	const { elem_is_string, list_mono, arg } = facts;
	const emit_addr = (reg: string) => emit_receiver_address(facts, status, reg);
	const slot = emit_reserve_and_slot(status, emit_addr, list_mono, facts.elem_name, elem_is_string);

	// 3. Construct the argument call's result directly into the slot.
	construct_into_frame_slot(arg, elem_is_string, slot, status);

	// 4. The slot is a real element.
	bump_count(status, emit_addr, list_mono, facts.bump_field!);
}

/**
 * The receiver's address into `reg` for a `root.<field>...` path: the
 * root's base plus per-hop addressing. An inline value-struct hop adds its
 * static offset; a class-typed hop LOADS the instance pointer the field
 * slot holds (`ldr` — the summed-offset arithmetic would read the pointer
 * as storage). The path is checker-gated, so re-deriving the hops after
 * any `bl` is exact (a callee cannot rebind a method's `self` or a
 * caller's local). The root resolves through the same base conventions as
 * any read (x19 for the mv-struct method receiver, the spilled struct-param
 * slot for `var self`, the frame slot for a local).
 */
function emit_field_path_address(
	status: BuildStatus,
	root: string,
	fields: readonly string[],
	reg: string,
): boolean {
	emit_var_address(status, reg, root);
	const root_struct = in_place_field_path_root_struct_name(status, root);
	if (!root_struct) return false;
	const walk = in_place_field_path_owners(root_struct, fields, status.structs);
	if (!walk) return false;
	let total = 0;
	for (let i = 0; i < fields.length; i++) {
		const off = get_field_offset(walk.owners[i], fields[i], status);
		if (walk.class_hops[i]) {
			if (total > 0) {
				emit_asm(status, `add ${reg}, ${reg}, #${total}\n`);
				total = 0;
			}
			emit_asm(status, `ldr ${reg}, [${reg}, #${off}]\n`);
		} else {
			total += off;
		}
	}
	if (total > 0) emit_asm(status, `add ${reg}, ${reg}, #${total}\n`);
	return true;
}

/**
 * The receiver's address into `reg`: a bare local by name, or the
 * field-path tranche's base-plus-hops. Returns false when a field path
 * cannot be resolved (the caller keeps the ordinary lowering).
 */
function emit_receiver_address(facts: InPlacePushFacts, status: BuildStatus, reg: string): boolean {
	const fields = facts.receiver_field_path;
	if (!fields?.length) {
		emit_var_address(status, reg, facts.receiver);
		return true;
	}
	return emit_field_path_address(status, facts.receiver, fields, reg);
}

/**
 * Step 3, shared by the push and store splices: construct the argument
 * call's result directly into the frame-spilled slot address — the fat
 * string pair stores raw (x0/x1), a value struct takes the sret preset
 * window (x8 = the spilled address; the argument build re-presets it after
 * every nested `bl`). Clears `last_result_is_heap` for strings: the slot
 * owns the buffer now, no caller-side reclaim may fire.
 */
function construct_into_frame_slot(
	arg: BaseNode,
	elem_is_string: boolean,
	slot: number,
	status: BuildStatus,
): void {
	if (elem_is_string) {
		// Fat strings return in x0/x1 (no sret): store the pair into the slot.
		build_node(arg, status);
		ensure_newline(status);
		// A callee that returns a borrow (a string literal's rodata bytes,
		// say) hands back memory the slot must not own: the container frees
		// its elements, so give the slot its own copy.
		if (!status.last_result_is_heap) emit_asm(status, `bl string_copy\n`);
		emit_asm(status, `ldr x10, [x29, #${slot}]\n`);
		emit_asm(status, `str x0, [x10]\n`);
		emit_asm(status, `str x1, [x10, #8]\n`);
		// The slot owns the buffer now — no caller-side reclaim may fire.
		status.last_result_is_heap = false;
	} else {
		// Value structs return through x8 sret: preset the slot as the
		// destination, exactly like a struct-typed declaration initializer.
		const old_preset = status.call_x8_preset;
		const old_var = status.struct_return_buffer_var;
		const old_slot = status.call_x8_slot_offset;
		emit_asm(status, `ldr x8, [x29, #${slot}]\n`);
		status.call_x8_preset = true;
		status.call_x8_slot_offset = slot;
		build_node(arg, status);
		status.call_x8_preset = old_preset;
		status.struct_return_buffer_var = old_var;
		status.call_x8_slot_offset = old_slot;
	}
}

let fast_reserve_on = true;

/** Kill-switch for the in-place push's inline reserve fast path. */
export function set_in_place_push_fast_reserve_enabled(enabled: boolean): void {
	fast_reserve_on = enabled;
}

/** Offsets for the inline fast path of a library List / StableList push:
 *  the container's `length` and its chunk-0 `items` Buffer's `data` and
 *  `cap` words (the Buffer mono of exactly this element), plus the element
 *  stride. Undefined for any other container (user containers keep their
 *  own reserve / append_slot_ptr calls) or a layout that doesn't match. */
function fast_slot_layout(
	status: BuildStatus,
	list_mono: string,
	elem_name: string,
	elem_is_string: boolean,
): { length: number; data: number; cap: number; stride: number } | undefined {
	if (!fast_reserve_on) return undefined;
	if (!list_mono.startsWith("List_") && !list_mono.startsWith("StableList_")) return undefined;
	const structs = status.structs as readonly StructNode[];
	const list = structs_named(structs, list_mono).at(0);
	const items = list?.fields.find((f) => f.name === "items");
	if (!list || !list.fields.some((f) => f.name === "length") || !items?.type) return undefined;
	const buffer_mono = mono_type_name(items.type);
	if (buffer_mono !== `Buffer_${elem_name}`) return undefined;
	const buffer = structs_named(structs, buffer_mono).at(0);
	if (
		!buffer?.fields.some((f) => f.name === "data") ||
		!buffer.fields.some((f) => f.name === "cap")
	) {
		return undefined;
	}
	const items_off = get_field_offset(list_mono, "items", status);
	const stride = elem_is_string ? 16 : get_struct_size(elem_name, status);
	if (!(stride > 0)) return undefined;
	return {
		length: get_field_offset(list_mono, "length", status),
		data: items_off + get_field_offset(buffer_mono, "data", status),
		cap: items_off + get_field_offset(buffer_mono, "cap", status),
		stride,
	};
}

/** Steps 1–2, shared by the direct form and the donor declaration: reserve
 *  one element of capacity, then spill the append slot's address to a frame
 *  slot (a `bl` in the constructing call cannot invalidate it). Returns the
 *  frame offset of the spilled address. The slot address comes from the
 *  container's own `append_slot_ptr` primitive (the same contract every
 *  container declares — List, StableList, user containers). `emit_addr`
 *  puts the receiver's address into a register (a bare local by name, or
 *  the field-path tranche's base-plus-offsets).
 *
 *  For the library List and StableList the common case runs inline: when
 *  `length < items.cap`, reserve(1) would do nothing (List grows only past
 *  `cap`; StableList's chunk 0 is allocated at its full 256 slots, so a
 *  non-zero cap above `length` means no directory work) and the append
 *  slot is chunk 0's `items.data + length * stride` — both primitives'
 *  own answers. Only the other case calls them. */
function emit_reserve_and_slot(
	status: BuildStatus,
	emit_addr: (reg: string) => void,
	list_mono: string,
	elem_name: string,
	elem_is_string: boolean,
): number {
	const fast = fast_slot_layout(status, list_mono, elem_name, elem_is_string);
	let done: string | undefined;
	if (fast) {
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		const slow = `.Lipp_slow_${id}`;
		done = `.Lipp_slot_${id}`;
		emit_addr("x0");
		ensure_newline(status);
		emit_asm(status, `ldr x9, [x0, #${fast.length}]\n`);
		emit_asm(status, `ldr x10, [x0, #${fast.cap}]\n`);
		emit_asm(status, `cmp x9, x10\n`);
		emit_asm(status, `b.ge ${slow}\n`);
		emit_asm(status, `ldr x10, [x0, #${fast.data}]\n`);
		emit_asm(status, `mov x11, #${fast.stride}\n`);
		emit_asm(status, `madd x0, x9, x11, x10\n`);
		emit_asm(status, `b ${done}\n`);
		emit_asm(status, `${slow}:\n`);
	}

	// 1. Reserve capacity for the new element. `extra` is push's own policy
	// argument; the `out int` result (the new capacity) is discarded.
	emit_addr("x0");
	emit_asm(status, `mov x1, #1\n`);
	emit_asm(status, `bl ${list_mono}_reserve\n`);

	// 2. The destination slot's address — the container's raw append-slot
	// primitive — spilled to the frame.
	emit_addr("x0");
	emit_asm(status, `bl ${list_mono}_append_slot_ptr\n`);
	if (done) emit_asm(status, `${done}:\n`);
	const slot = allocate_stack_space(status, 8);
	emit_asm(status, `str x0, [x29, #${slot}]\n`);
	return slot;
}

/** Step 4: the slot is a real element — bump the count field push's
 *  declared effect names (`out: self.length += 1`). */
function bump_count(
	status: BuildStatus,
	emit_addr: (reg: string) => void,
	list_mono: string,
	field: string,
): void {
	const count_off = get_field_offset(list_mono, field, status);
	emit_addr("x9");
	ensure_newline(status);
	emit_asm(status, `ldr x10, [x9, #${count_off}]\n`);
	emit_asm(status, `add x10, x10, #1\n`);
	emit_asm(status, `str x10, [x9, #${count_off}]\n`);
}

/**
 * The donor form's DECLARATION (`var p = <call of T>` stamped by the
 * checker because the next statement is `items.push(mv p)` — or
 * `self.nodes.push(mv p)` / `t.nodes.push(mv p)`, the field-path
 * tranche): reserve the slot, construct the initializer's result into it,
 * and materialize NOTHING for the binding — no frame home, no anchors, no
 * string-field records, no scope-exit free. The push statement supplies
 * the bump. Returns false when a stamped field path cannot be resolved —
 * the ordinary declaration (and the ordinary push) must run consistently,
 * so the bump performs the same resolution.
 */
export function build_in_place_donor_declaration(
	node: DeclarationNode,
	status: BuildStatus,
): boolean {
	const slot_stamp = node.in_place_push_slot;
	if (!slot_stamp || !node.value || node.value.node_type !== "func_call") return false;
	const elem_type = type_from_value_node(node.value);
	if (!elem_type?.name) return false;
	// The container mono name: the checker's generic container name
	// (`List`/`StableList`) plus the element — the same name the receiver
	// resolves to post-monomorphization.
	const list_mono = `${slot_stamp.container}_${elem_type.name}`;
	const elem_is_string = elem_type.name === "string";
	const fields = slot_stamp.receiver_field_path;
	let emit_addr: (reg: string) => void;
	if (fields?.length) {
		const root_struct = in_place_field_path_root_struct_name(status, slot_stamp.receiver);
		if (!root_struct) return false;
		const walk = in_place_field_path_owners(root_struct, fields, status.structs);
		if (!walk) return false;
		emit_addr = (reg) => emit_field_path_address(status, slot_stamp.receiver, fields, reg);
	} else {
		emit_addr = (reg) => emit_var_address(status, reg, slot_stamp.receiver);
	}
	const slot = emit_reserve_and_slot(status, emit_addr, list_mono, elem_type.name, elem_is_string);
	if (elem_is_string) {
		build_node(node.value, status);
		ensure_newline(status);
		emit_asm(status, `ldr x10, [x29, #${slot}]\n`);
		emit_asm(status, `str x0, [x10]\n`);
		emit_asm(status, `str x1, [x10, #8]\n`);
		status.last_result_is_heap = false;
	} else {
		const old_preset = status.call_x8_preset;
		const old_var = status.struct_return_buffer_var;
		const old_slot = status.call_x8_slot_offset;
		emit_asm(status, `ldr x8, [x29, #${slot}]\n`);
		status.call_x8_preset = true;
		status.call_x8_slot_offset = slot;
		build_node(node.value, status);
		status.call_x8_preset = old_preset;
		status.struct_return_buffer_var = old_var;
		status.call_x8_slot_offset = old_slot;
	}
	return true;
}

/**
 * The donor form's PUSH: the declaration already constructed the element,
 * so this statement is just the length bump. Returns false for a field
 * path that cannot be resolved — the same resolution the declaration
 * performed, so both fall back together (the ordinary declaration +
 * ordinary push).
 */
export function build_in_place_donor_bump(
	node: { target: BaseNode },
	bump_field: string | undefined,
	status: BuildStatus,
): boolean {
	const path = in_place_receiver_path(node.target);
	if (!path || !bump_field) return false;
	if (!path.fields.length) {
		const recv_type = type_from_value_node(node.target);
		const list_mono = recv_type ? mono_type_name(recv_type) : undefined;
		if (!list_mono) return false;
		bump_count(status, (reg) => emit_var_address(status, reg, path.root), list_mono, bump_field);
		return true;
	}
	const root_struct = in_place_field_path_root_struct_name(status, path.root);
	if (!root_struct) return false;
	const walk = in_place_field_path_owners(root_struct, path.fields, status.structs);
	if (!walk) return false;
	bump_count(
		status,
		(reg) => emit_field_path_address(status, path.root, path.fields, reg),
		walk.container_mono,
		bump_field,
	);
	return true;
}

/**
 * The in-place STORE siblings (`lst.set(i, f(x))`, `buf.set(i, f(x))`,
 * `map.set(k, f(x))`): lower a checker-stamped `set` as
 *
 *     slot := <container>.<slot primitive>(<earlier args>)
 *             — List/Buffer `slot_ptr(i)`; Map `set_slot_ptr(key)` runs the
 *               whole set preamble + probe + insert bookkeeping (or the
 *               displaced reclaim via `values.destroy_at`) first
 *     [slot_ptr kind only: reclaim the displaced value through the slot —
 *      string free + pair zero / guarded T_destroy + stamp clear]
 *     <call> constructed into slot        — sret via x8, or x0/x1 pair store
 *
 * versus the hoisted lowering this replaces: the value argument into a
 * `_param_N` stack temp, the `set` callee's `replace` destroy + deep-copy
 * (a strdup per string field) into the slot, then the temp's scope-exit
 * free. The temp home, the deep copy, and the free all disappear; the
 * displaced-value reclaim stays (it is `set`'s documented overwrite
 * semantic). The earlier arguments (index / key) keep their ordinary
 * lowering and precede the value in evaluation order, so the probe sees
 * them: the key precedes the value end to end.
 *
 * Register discipline: as push — the slot address lives in a FRAME SLOT
 * (a `bl` inside the constructing call cannot invalidate it), scratch is
 * x9-x11, and the sret preset rides `call_x8_preset` /
 * `call_x8_slot_offset`.
 */
export function build_in_place_store(
	node: { target: BaseNode },
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): boolean {
	const idx = access_func.in_place_push_index;
	const kind = access_func.in_place_store_kind;
	if (idx === undefined || !kind) return false;
	const elem_type: Type | undefined = type_from_value_node(access_func.params[idx]);
	const recv_type = type_from_value_node(node.target);
	const recv_mono = recv_type ? mono_type_name(recv_type) : undefined;
	const facts = in_place_push_facts(
		access_func,
		node.target,
		recv_mono,
		elem_type,
		status.structs as readonly StructNode[],
		!!recv_type?.is_array,
		field_path_root_struct(status, node.target),
	);
	if (!facts) return false;

	// 1. The destination slot's address: the container's slot primitive
	//    with the earlier arguments (index / key). The receiver's address is
	//    parked in a frame slot while the argument builds run (each build
	//    clobbers x0); each argument's value parks in its own frame slot so
	//    the register loads read them back in call order.
	const recv_slot = allocate_stack_space(status, 8);
	if (facts.receiver_is_array) {
		// A heap Array<T> receiver's ELEMENT BASE: the same computation every
		// Array method call site emits (the local holds the block pointer;
		// the length word precedes the elements).
		emit_array_element_base(status, facts.receiver);
	} else {
		emit_receiver_address(facts, status, "x0");
	}
	emit_asm(status, `str x0, [x29, #${recv_slot}]\n`);
	const arg_slots: { slot: number; kind: "scalar" | "string" | "struct" }[] = [];
	for (const early of access_func.params.slice(0, idx)) {
		const t = type_from_value_node(early);
		const kind_of: "scalar" | "string" | "struct" = !t?.name
			? "scalar"
			: t.name === "string" && !t.is_array
				? "string"
				: structs_named(status.structs, t.name).find((s) => !s.is_simple_type && !s.is_generic)
					? "struct"
					: "scalar";
		const arg_slot = allocate_stack_space(status, kind_of === "string" ? 16 : 8);
		if (kind_of === "struct") {
			// A struct argument crosses by address; a bare value (the only
			// shape the checker admits — everything else is hoisted to a
			// `_param_N`) is a nameable local.
			emit_var_address(status, "x0", (early as ValueNode).value as string);
		} else {
			build_node(early, status);
			ensure_newline(status);
		}
		if (kind_of === "string") {
			emit_asm(status, `str x0, [x29, #${arg_slot}]\n`);
			emit_asm(status, `str x1, [x29, #${arg_slot + 8}]\n`);
		} else {
			emit_asm(status, `str x0, [x29, #${arg_slot}]\n`);
		}
		arg_slots.push({ slot: arg_slot, kind: kind_of });
	}
	emit_asm(status, `ldr x0, [x29, #${recv_slot}]\n`);
	let reg = 1;
	for (const { slot, kind: arg_kind } of arg_slots) {
		if (arg_kind === "string") {
			emit_asm(status, `ldr x${reg}, [x29, #${slot}]\n`);
			emit_asm(status, `ldr x${reg + 1}, [x29, #${slot + 8}]\n`);
			reg += 2;
		} else {
			emit_asm(status, `ldr x${reg}, [x29, #${slot}]\n`);
			reg += 1;
		}
	}
	const slot = allocate_stack_space(status, 8);
	if (facts.receiver_is_array) {
		// Array: the element address inline — x0 holds the element base, x1
		// the index (the only early argument). No core slot method exists for
		// the builtin array types.
		const elem_stride = facts.elem_is_string ? 16 : get_struct_size(facts.elem_name, status);
		emit_asm(status, `mov x3, #${elem_stride}\n`);
		emit_asm(status, `madd x0, x1, x3, x0\n`);
	} else {
		const prim =
			kind === "set_slot_ptr" ? `${facts.list_mono}_set_slot_ptr` : `${facts.list_mono}_slot_ptr`;
		emit_asm(status, `bl ${prim}\n`);
	}
	emit_asm(status, `str x0, [x29, #${slot}]\n`);

	// 2. The displaced-value reclaim (slot_ptr kind only — Map's primitive
	//    already ran it, one probe earlier, through `values.destroy_at`).
	//    The destroy half of Buffer.replace's specialized body: a string
	//    slot's displaced pointer is freed and the pair zeroed; an owning
	//    value struct's displaced value runs T_destroy, guarded on the `_vt`
	//    constructed stamp (grown-but-unwritten and moved-out slots are
	//    zeroed); a trivially-destructible element needs nothing.
	if (kind === "slot_ptr") {
		if (facts.elem_is_string) {
			const skip = `.Lipds_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			emit_asm(status, `ldr x10, [x29, #${slot}]\n`);
			emit_asm(status, `ldr x0, [x10]\n`);
			emit_asm(status, `cbz x0, ${skip}\n`);
			emit_free(status);
			emit_asm(status, `ldr x10, [x29, #${slot}]\n`);
			emit_asm(status, `stp xzr, xzr, [x10]\n`);
			emit_asm(status, `${skip}:\n`);
		} else {
			const elem_struct = structs_named(status.structs, facts.elem_name).at(0);
			if (
				elem_struct &&
				(has_string_fields(elem_struct, status) || struct_needs_destroy(elem_struct, status))
			) {
				const skip = `.Lipds_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `ldr x10, [x29, #${slot}]\n`);
				emit_asm(status, `ldr x9, [x10]\n`);
				emit_asm(status, `cbz x9, ${skip}\n`);
				emit_asm(status, `ldr x0, [x29, #${slot}]\n`);
				emit_asm(status, `bl ${facts.elem_name}_destroy\n`);
				emit_asm(status, `ldr x10, [x29, #${slot}]\n`);
				emit_asm(status, `str xzr, [x10]\n`);
				emit_asm(status, `${skip}:\n`);
			}
		}
	}

	// 3. Construct the value argument's result directly into the slot.
	construct_into_frame_slot(facts.arg, facts.elem_is_string, slot, status);
	return true;
}
