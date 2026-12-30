import { has_copy_protocol } from "../../build_common/copy_protocol.ts";
import { owned_fixed_string_array_length } from "../../build_common/destroy_analysis.ts";
import { element_copy_struct } from "../../build_common/element_copy.ts";
import { direct_string_fields } from "../../build_common/has_string_fields.ts";
import { mono_struct_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { is_built_in_type } from "../../built_in_types.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import AssignmentNode from "../../nodes/AssignmentNode.ts";
import BaseNode from "../../nodes/BaseNode.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import ReturnNode from "../../nodes/ReturnNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_box_referable, is_box_type } from "./box.ts";
import { destroy_releases, type_owns_heap } from "./ownership.ts";

/** Whether `type` is an `Array<T>` field that `Array.copy()` can copy: its
 *  elements are plain values or strings (mirrors the checker's `copy()`
 *  element gate in check_function_call — nested arrays and heap-owning
 *  elements would be shared). */
function heap_array_copyable(
	type: Type,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	if (type.storage_kind !== "heap_array" || type.is_ref || type.is_view || type.is_nullable) {
		return false;
	}
	return array_elements_copyable(type, status, visited);
}

/** Whether `Array.copy()` on an array of `type` gives the copy its own
 *  memory: plain values byte-copy, strings get their own bytes, nested rows
 *  are copied level by level, and a value struct copies through its own
 *  `copy()` (present or synthesizable). Classes, traits, boxes, and structs
 *  with no copy story would be shared. */
export function array_elements_copyable(
	type: Type,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	const name = type.name;
	if (!name || name === "string") return true;
	const elem = new Type(name);
	elem.type_args = type.type_args;
	if (!type_owns_heap(elem, status)) return true;
	// A `Box<T>` clones its wrapper and the pointee's owned state
	// (`<Box_T>_box_clone`, the helper List's load_T uses).
	if (is_box_referable(name, status.structs)) return true;
	// A `mv enum` with payloads deep-copies them (the enum copy convention:
	// `<E>_copy` / `nomen_enum_copy_<E>`).
	const en = status.enums.find((e) => e.name === name && e.has_associated_data);
	if (en) return !!(en as { is_owning?: boolean }).is_owning;
	const st = structs_named(status.structs, name).at(0);
	if (!st || st.is_class || st.is_generic || st.is_simple_type) return false;
	if (element_copy_struct(name, status.structs)) return true;
	// A self-referential element (`Array<Node>` inside `Node`): the walk
	// is already deciding this struct.
	if (visited.has(name)) return false;
	return struct_is_copyable(st, status, new Set([...visited, name]));
}

function struct_has_function(struct: StructNode, name: string): boolean {
	return struct.functions.some((f) => f.name === name);
}

// --- AST builders for the synthesized `copy` body ---

function field_access(receiver: string, field_name: string): AccessNode {
	return new AccessNode(-1, new ValueNode(-1, receiver), new AccessFieldNode(-1, field_name));
}

function method_call(target: BaseNode, method_name: string): AccessNode {
	return new AccessNode(-1, target, new AccessFunctionCallNode(-1, method_name));
}

function self_param(struct: StructNode): ParameterNode {
	const param = new ParameterNode(-1, "self", new Type(struct.name));
	param.is_self_param = true;
	return param;
}

/**
 * Synthesize `pub func copy(self) -> Struct` for every eligible mv value
 * struct — the only remaining compiler-synthesized method (the trait-keyed
 * `to_string`/`eq`/`hash` derivations migrated onto `#for` reflection
 * defaults in core/System — see utils/trait_defaults.ts and the derive
 * traits' default bodies). `copy` is NOT trait-keyed: the declaration/
 * assignment copy-discipline errors direct users to `.copy()`, so it must
 * exist wherever it is sound (see struct_is_copyable).
 */
export function synthesize_copy_methods(status: CheckStatus): void {
	for (const struct of status.structs) {
		if (struct.is_generic || struct.is_simple_type || no_copy.has(struct)) continue;
		met_unknown_type = false;
		synthesize_copy_method(struct, status);
		// Every scope with types of its own asks again. The answer only
		// changes when a type the walk couldn't find turns up.
		if (!met_unknown_type) no_copy.add(struct);
	}
}

/** Structs already given a `copy`, or that can't have one. */
const no_copy = new WeakSet<StructNode>();
/** Whether the last walk met a field whose type isn't declared (yet, or here). */
let met_unknown_type = false;

/**
 * Whether `struct` is eligible for a synthesized `copy` method: a value
 * struct whose every field is independently deep-copyable — direct string
 * fields (strdup'd), scalars/arrays (byte copies), `List<T>` fields whose
 * element is itself deep-copyable (the library `List.copy` deep-copies slots
 * via the mv store contract), and nested copyable structs (recursing
 * through their own `copy`). Class fields, enum-with-data fields (their
 * stores transfer payload ownership), class/trait-carrying `List` elements,
 * and resource-releasing `#destroy`s cannot be deep-copied by synthesis —
 * the copy stays unwritten (mv/swap remains the escape hatch). A plain
 * struct with nothing to deep-copy (no string, `List`, or nested-copyable
 * field) is already soundly byte-copyable, so it needs no method; one
 * declared `mv` gets it anyway (is_plain_struct).
 */
export function struct_is_copyable(
	struct: StructNode,
	status: CheckStatus,
	visited?: Set<string>,
): boolean {
	if (struct.is_class || struct.is_generic || struct.is_simple_type) return false;
	// A list of nested arrays can't be copied (List.copy reports it), so the
	// struct that wraps one of its elements has no copy either.
	if (struct.name.startsWith("_Wrap_") && struct.fields[0]?.type.elem) return false;
	// The visited set threads through the whole walk: a self-referential
	// inline field (illegal per B2's cycle detector, but the synthesis
	// pre-pass runs BEFORE that detector) would otherwise recurse forever.
	const seen = visited ?? new Set<string>();
	if (struct.fields.some((f) => !f.type.name)) met_unknown_type = true;
	if (struct.is_owning && !struct.is_synthetic && is_plain_struct(struct, status)) {
		return struct_copy_ctor_args(struct) !== null;
	}
	if (struct_owns_resource(struct, status, seen)) return false;
	if (!struct_needs_copy(struct, status, seen)) return false;
	return struct_copy_ctor_args(struct) !== null;
}

/**
 * Whether `struct` holds only plain values: numbers, payload-free enums, bitsets,
 * and structs of those. Declared `mv`, it moves because of how it's declared, so
 * only a `copy()` can duplicate it. One with a `#destroy` or finishers has an
 * ending that must happen once (a file descriptor, a transaction), so it isn't
 * plain. Stricter than `struct_owns_resource`, whose cycle guard answers "owns
 * nothing" for a struct it is already inside.
 */
function is_plain_struct(struct: StructNode, status: CheckStatus, outer: string[] = []): boolean {
	if (struct.is_class || struct.is_generic || outer.includes(struct.name)) return false;
	// Its fields aren't known until its `#for`s expand.
	if (struct.member_pragmas?.length) return false;
	if (struct.functions.some((f) => f.name === "#destroy" || f.is_final)) return false;
	return struct.fields.every(({ type, func_params }) => {
		if (func_params || !type.name || type.name === "string" || type.type_args?.length) return false;
		if (type.is_array || type.is_ref || type.is_view || type.is_nullable) return false;
		if (type.storage_kind === "heap_array") return false;
		const nested = status.structs.find((s) => s.name === type.name);
		if (nested) {
			return nested.is_simple_type || is_plain_struct(nested, status, [...outer, struct.name]);
		}
		const en = status.enums.find((e) => e.name === type.name);
		if (en) return !en.has_associated_data && !en.is_owning;
		return has_plain_copy(type.name, status);
	});
}

/** Whether any field of `struct` actually needs the synthesized deep copy:
 *  a direct string field, a deep-copyable `List<T>` field, or a nested
 *  copyable struct field. A struct of flat values byte-copies soundly
 *  without a method. */
function struct_needs_copy(
	struct: StructNode,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	if (direct_string_fields(struct).length > 0) return true;
	for (const field of struct.fields) {
		// An owned `string[N]` field: the copy gets its own elements.
		if (owned_fixed_string_array_length(struct, field.type) > 0) return true;
		// The visited set breaks an `Array<Self>` field's cycle.
		if (heap_array_copyable(field.type, status, visited)) return true;
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		if (field_copy_call(field.type, status, visited)) return true;
	}
	return false;
}

/**
 * Whether `struct` owns a resource a synthesized copy CANNOT duplicate: a
 * `#destroy` that releases something (a raw block / foreign free), or a field
 * whose type has no deep-copy story (a class instance, a `List` of
 * class/trait elements, a nested struct with such a field). Fields that DO
 * have a deep-copy story (strings, nested copyables, copyable `List`s,
 * payload-copyable enums) don't block synthesis. Mirrors the old
 * `struct_owns_non_string_heap` gate but understands container deep copies.
 */
function struct_owns_resource(
	struct: StructNode,
	status: CheckStatus,
	visited: Set<string>,
): boolean {
	if (visited.has(struct.name)) return false;
	visited.add(struct.name);
	const destroy = struct.functions.find((f) => f.name === "#destroy");
	if (destroy && destroy_releases(destroy)) return true;
	for (const field of struct.fields) {
		if (field.type.is_ref || field.type.is_view) continue;
		if (field.type.name === "string" && !field.type.is_array) continue;
		// An owned `string[N]` field copies element by element (the field
		// store below becomes per-element `set`s, which copy each one in).
		if (owned_fixed_string_array_length(struct, field.type) > 0) continue;
		// An `Array<T>` field of plain values or strings copies through
		// `Array.copy()`.
		if (heap_array_copyable(field.type, status, visited)) continue;
		if (field.type.is_nullable) return true;
		// STRUCT_PLAN_3 B2: a `Box<T>` field OWNS its pointee — the wrapper
		// destroy reclaims it — so the struct owns a resource and is never
		// auto-copyable. The Box_* mono is a CLASS: recursing into it would
		// walk the pointee type and (for a self-referential Box field, the
		// whole reason Box exists) never terminate.
		if (is_box_type(field.type.name, status.structs)) return true;
		if (!field_copyable(field.type, status, new Set([...visited, struct.name]))) return true;
	}
	return false;
}

/**
 * How a synthesized `copy` constructs the fresh value: the zero-argument
 * `#init` overload when one exists (auto or user), else the bodyless AUTO
 * `#init` whose params map 1:1 onto non-defaulted fields (pass
 * `self.<param>` for each). Null when neither shape exists — a user #init
 * with params only cannot be invoked without re-running its custom logic,
 * so no `copy` is synthesized.
 */
function struct_copy_ctor_args(struct: StructNode): string[] | null {
	const inits = struct.functions.filter((f) => f.name === "#init");
	if (inits.some((f) => f.params.filter((p) => !p.is_self_param).length === 0)) {
		return [];
	}
	const auto = inits.find((f) => !f.has_body);
	if (!auto) return null;
	return auto.params.filter((p) => !p.is_self_param).map((p) => p.name);
}

/**
 * The type args of an instantiated library container whose template declares
 * `Copyable` (List, StableList, Buffer, Set, Map...): its `copy` deep-copies
 * every stored value through that value's own copy, so the container copies
 * exactly when each argument does. Either spelling: the generic annotation
 * (`Map<string, int>` — type_args on the type, the shape seen by the derive
 * pre-pass which runs before per-field mono rewriting) or the monomorphized
 * name (`Map_string_int` — the registered mono carries the flattened args).
 * The template is read, not the mono: a mono drops `Copyable` when an
 * argument blocks the copy, and that argument is what decides here.
 * Undefined for any other type.
 */
function container_element_args(type: Type, status: CheckStatus): Type[] | undefined {
	if (!type.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) {
		return undefined;
	}
	const generic = (name: string | undefined): StructNode | undefined =>
		name ? structs_named(status.structs, name).find((s) => s.is_generic) : undefined;
	let template: StructNode | undefined;
	let args: Type[] | undefined;
	if (type.type_args?.length) {
		template = generic(type.name);
		args = type.type_args;
	} else {
		const mono = structs_named(status.structs, type.name).find((s) => !s.is_generic);
		template = generic(mono?.generic_name);
		args = mono?.source_type_args;
	}
	if (!template?.is_library || !template.traits.includes("Copyable") || !args?.length) {
		return undefined;
	}
	return args;
}

/**
 * Whether a mv-container `type` (List/Buffer/Set/Map, either spelling) has a
 * deep-copy story; undefined for any other type. The library `copy`
 * deep-copies via the per-element contract (Map gates BOTH its key and value
 * args; class/trait elements are rejected — their stored instances would be
 * shared). `Box<T>` elements are the exception: `List.copy()` and
 * `Buffer.copy()` (which `Map` and `Set` copy through) clone each wrapper
 * (`box_clone_at`).
 */
function container_copyable(
	type: Type,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean | undefined {
	const elem_args = container_element_args(type, status);
	if (!elem_args) return undefined;
	return elem_args.every(
		(arg) => is_box_referable(arg.name, status.structs) || element_copyable(arg, status, visited),
	);
}

/** Whether `type` has (or will get) a deep-copy story: a struct with a
 *  synthesized `copy`, a `List<T>` whose element is deep-copyable (the
 *  library `List.copy` deep-copies slots via the mv store contract), or
 *  a primitive / plain (payload-free) enum. Order-independent: it
 *  re-evaluates the eligibility predicate instead of looking for an
 *  already-synthesized method, so an outer struct nested in the same
 *  pre-pass resolves a later-declared field struct. */
function field_copyable(type: Type, status: CheckStatus, visited?: Set<string>): boolean {
	if (!type.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) return false;
	// A self-referential inline field: the B2 cycle detector rejects it, but
	// this walk runs first — cut the recursion here.
	if (visited?.has(type.name)) return false;
	// STRUCT_PLAN_3 B2: a `Box<T>` (a CLASS mono) has no deep-copy story —
	// treat it like the class instance it is. Checked BEFORE the struct
	// lookup: recursing into the wrapper would walk the pointee type and
	// (for a self-referential Box field — the whole reason Box exists) never
	// terminate.
	if (is_box_type(type.name, status.structs)) return false;
	const container = container_copyable(type, status, visited);
	if (container !== undefined) return container;
	const nested_struct = structs_named(status.structs, type.name).at(0);
	if (nested_struct) {
		// A simple type (int/float/bool/char-sized) is a flat value.
		if (nested_struct.is_simple_type || is_plain_struct(nested_struct, status)) return true;
		const seen = visited ?? new Set<string>();
		if (seen.has(type.name)) return false;
		seen.add(type.name);
		return struct_is_copyable(nested_struct, status, seen);
	}
	// Enum-with-data fields BLOCK synthesis: the enum-field store path
	// transfers payload ownership (`c.e = self.e` moves the payloads out),
	// and there is no Nomen-level `.copy()` on enums to deep-copy them.
	const en = status.enums.find((e) => e.name === type.name);
	if (en) return !en.has_associated_data;
	return has_plain_copy(type.name, status);
}

/** Whether a `List<T>` element type is deep-copyable (see
 *  `field_copyable`). */
function element_copyable(
	type: Type,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	if (!type.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) return false;
	if (type.name === "string") return true;
	// A nested container copies when each of its own arguments does.
	const elem_args = container_element_args(type, status);
	if (elem_args) return elem_args.every((arg) => element_copyable(arg, status, visited));
	const nested = structs_named(status.structs, type.name).at(0);
	if (nested) {
		if (nested.is_simple_type || is_plain_struct(nested, status)) return true;
		if (nested.is_class) return false;
		// A struct reached again through a container (`mv struct Value {
		// mv items = List<Value>() }`) is the one being decided: its elements
		// copy through that same synthesized `copy`, so the recursion holds
		// if everything else does. Re-entering it walked forever.
		if (visited.has(nested.name)) return true;
		return struct_is_copyable(nested, status, new Set(visited));
	}
	const en = status.enums.find((e) => e.name === type.name);
	if (en) return !en.has_associated_data;
	return has_plain_copy(type.name, status);
}

/**
 * Whether a name that is neither a struct nor an enum copies as plain bytes:
 * a built-in scalar or a bitset. A trait has no copy story (its stored
 * instance would be shared), and neither does a name this scope cannot see:
 * the copy pre-pass re-runs while a library body is checked, where a user
 * trait is out of scope, and an unknown name there is never a primitive.
 */
function has_plain_copy(name: string, status: CheckStatus): boolean {
	if (status.traits.some((t) => t.name === name)) return false;
	if (is_built_in_type(name) || status.bitsets.some((b) => b.name === name)) return true;
	met_unknown_type = true;
	return false;
}

/** Whether `build_copy` must route the field through a `.copy()` call (a
 *  nested copyable struct, or a `List<T>` field): everything else byte
 *  copies through plain field assignment (strings strdup via the field-write
 *  path, primitives/plain enums are flat values). */
function field_copy_call(
	type: Type,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	if (!type.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) return false;
	// Container fields route the synthesized body through their library `copy`.
	const container = container_copyable(type, status, visited);
	if (container !== undefined) return container;
	const nested_struct = structs_named(status.structs, type.name).at(0);
	return (
		!!nested_struct &&
		!nested_struct.is_simple_type &&
		struct_is_copyable(nested_struct, status, new Set(visited))
	);
}

/** Whether a REQUIRED field's shell-ctor argument must be an OWNED deep
 *  copy (`self.<field>.copy()` — the sanctioned spelling the "cannot copy
 *  field ... by value" diagnostics prescribe) instead of the raw
 *  `self.<field>` borrow: a nested copyable STRUCT. The ctor seed
 *  byte-copies the argument's bytes (the documented mv-transfer convention
 *  — the fresh temp's own cleanup is suppressed), so `c.<field>` ends up
 *  owning fresh independent state and never aliases `self.<field>`; the
 *  per-field rewrite below is then unnecessary for these fields.
 *  Containers are excluded: their `.copy()` is legal only as a
 *  container-store RHS (the mv store contract), never in argument
 *  position — they keep the field-store route with the displaced-alias
 *  stamp. Tuples/anon monos are excluded too (their generated shape has no
 *  user-spellable copy story); Box fields are class-shaped and never
 *  copyable. */
function ctor_arg_deep_copy(type: Type, status: CheckStatus): boolean {
	if (!type.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) return false;
	if (type.name === "string") return false;
	if (is_box_type(type.name, status.structs)) return false;
	const mono_name = mono_struct_name(type, status);
	if (container_element_args(type, status)) return false;
	const nested = structs_named(status.structs, mono_name).find(
		(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
	);
	if (!nested) return false;
	if (nested.name.startsWith("_Tuple_") || nested.name.startsWith("_Anon_")) return false;
	return has_copy_protocol(nested) || struct_is_copyable(nested, status);
}

/**
 * Synthesize `pub func copy(self) -> Struct` for mv value structs: a
 * fresh `Struct()` whose every field is rewritten from `self` — string
 * field writes strdup the source (the backends' field-write path), nested
 * copyable structs recurse through their own `copy`, everything else byte
 * copies. A required nested-copyable-struct field passes an OWNED
 * `.copy()` temp as the shell-ctor argument instead of the borrow (see
 * ctor_arg_deep_copy), so its seed owns independent state and the store
 * below is skipped. `return c` hits the return-boundary normalization (all
 * fields recorded → transfer raw), so the caller receives a uniformly
 * heap-owned value with no extra copies.
 */
function build_copy(struct: StructNode, status: CheckStatus): FunctionNode {
	const ctor_args = struct_copy_ctor_args(struct) ?? [];
	const arg_copy_fields = new Set<string>();
	const call_args = ctor_args.map((name) => {
		const field = struct.fields.find((f) => f.name === name);
		if (
			field &&
			!field.value &&
			(ctor_arg_deep_copy(field.type, status) || heap_array_copyable(field.type, status))
		) {
			arg_copy_fields.add(name);
			return method_call(field_access("self", name), "copy");
		}
		return field_access("self", name);
	});
	// The shell constructor's field arguments are raw `self.<field>` borrows
	// for the shapes ctor_arg_deep_copy doesn't route through `.copy()`
	// (string fields strdup at the ctor, containers alias until the per-field
	// stores below overwrite them). The checker's field-copy rule must not
	// reject this generated shape — stamp it (mirrors the per-field store
	// stamps below).
	const ctor = new FunctionCallNode(-1, struct.name, new Type(struct.name), call_args);
	ctor.synthesized_copy_ctor = true;
	const statements: BaseNode[] = [
		new DeclarationNode(-1, "private", "var", "c", new Type(struct.name), ctor),
	];
	for (const field of struct.fields) {
		if (arg_copy_fields.has(field.name)) continue;
		if (heap_array_copyable(field.type, status)) {
			// A defaulted `Array<T>` field: the shell ctor seeded a fresh
			// default buffer, which the field store frees (no alias stamp).
			const assign = new AssignmentNode(
				-1,
				field_access("c", field.name),
				method_call(field_access("self", field.name), "copy"),
			);
			assign.synthesized_copy_store = true;
			statements.push(assign);
			continue;
		}
		const right = field_copy_call(field.type, status)
			? method_call(field_access("self", field.name), "copy")
			: field_access("self", field.name);
		const assign = new AssignmentNode(-1, field_access("c", field.name), right);
		assign.synthesized_copy_store = true;
		if (field_copy_call(field.type, status)) {
			// The shell constructor took this field as a byte-copied borrow
			// (`Mid(self.inner)` — struct/container ctor params alias their
			// argument), so the displaced seed shares `self.<field>`'s heap
			// state: the field-store paths must drop the alias, not reclaim
			// it (only string ctor params strdup — their displaced free is
			// valid and stays unstamped). Required nested-copyable-struct
			// fields no longer ride this path — their shell-ctor argument is
			// an owned `.copy()` temp (ctor_arg_deep_copy) — but container
			// and tuple/anon fields still do.
			assign.displaced_is_alias = true;
		}
		// A tuple's constructor keeps the string it's given, so the seed is `self`'s.
		if (struct.name.startsWith("_Tuple_")) assign.displaced_is_alias = true;
		statements.push(assign);
	}
	statements.push(new ReturnNode(-1, new ValueNode(-1, "c")));
	const fn = new FunctionNode(
		-1,
		"pub",
		"copy",
		new Type(struct.name),
		[self_param(struct)],
		statements,
	);
	// Move-on-last-use for structs: the marker tells the build-time last-use
	// pass this `copy` is EXACTLY a fresh deep copy, so a call site that is
	// the receiver's last use may be rewritten to a transfer (`mv`).
	fn.is_synthesized_copy = true;
	// The struct's namespace and file: names in the body (the struct's own
	// type among them) resolve from where the struct is declared — without
	// it, a program `HttpRequest` beside System's resolved to System's.
	fn.namespace = struct.namespace;
	fn.file_id = struct.file_id;
	return fn;
}

/**
 * Synthesize the `copy` method on `struct` when eligible and not already
 * present. Called from the block-level copy pre-pass (which runs before the
 * struct is checked, so the method's body is checked with it) AND from
 * `monomorphize` — a mono struct materializes mid-check, after that pre-pass
 * ran, so without this hook `Box<string>.copy()` — advertised by the
 * copy-discipline error messages — would resolve to "Function not found".
 * The caller is responsible for checking the synthesized body when no later
 * struct check will (see monomorphize).
 */
export function synthesize_copy_method(struct: StructNode, status: CheckStatus): void {
	if (struct_has_function(struct, "copy")) return;
	const shell = copy_shell_init(struct);
	if (shell) struct.functions.push(shell);
	if (!struct_is_copyable(struct, status)) {
		if (shell) struct.functions.splice(struct.functions.indexOf(shell), 1);
		return;
	}
	struct.functions.push(build_copy(struct, status));
}

/**
 * The constructor a synthesized `copy` builds its fresh value with when the
 * struct's own `#init`s all take other parameters (running them would re-run
 * custom logic with arguments the copy doesn't have): a private, bodyless
 * field-wise `#init` — the auto constructor's shape, which every backend
 * already lowers — stamped `is_copy_shell_init` so only the synthesized copy
 * may call it (overload resolution skips it, and it has its own label, so
 * its parameter types may match a written `#init`'s). Undefined when the
 * struct already has a usable constructor shape.
 */
function copy_shell_init(struct: StructNode): FunctionNode | undefined {
	if (struct.is_class || struct.is_generic || struct.is_simple_type) return undefined;
	if (struct.name.startsWith("_Tuple_") || struct.name.startsWith("_Anon_")) return undefined;
	const inits = struct.functions.filter((f) => f.name === "#init");
	if (!inits.length || struct_copy_ctor_args(struct) !== null) return undefined;
	// The backends' auto constructor takes every field without a default.
	const fields = struct.fields.filter((f) => !f.value);
	if (fields.some((f) => f.visibility === "private")) return undefined;
	if (fields.some((f) => f.func_params || f.type.is_ref || f.type.is_view)) return undefined;
	const func = new FunctionNode(-1, "private", "#init", new Type(struct.name));
	func.is_copy_shell_init = true;
	func.namespace = struct.namespace;
	func.file_id = struct.file_id;
	func.params = fields.map((f) => {
		const param = new ParameterNode(-1, f.name, f.type);
		if (f.declaration === "mv") param.is_moved = true;
		return param;
	});
	func.is_static = true;
	return func;
}
