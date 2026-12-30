import add_error from "../../add_error.ts";
import { element_load_aliases_destroy_state } from "../../build_common/destroy_analysis.ts";
import { mono_type_name } from "../../build_common/mono_name.ts";
import {
	call_returns_borrow,
	is_owned_scrutinee,
} from "../../build_common/string_return_analysis.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { edges_of, set_edges, type BorrowEdge } from "./borrow_edges.ts";
import { is_box_type } from "./box.ts";
import { is_indexable } from "./indexable.ts";
import { note_invalidation } from "./loop_borrows.ts";
import { is_class_type, is_owning_ref_type } from "./ownership.ts";
import { returned_field } from "./returned_field.ts";
import type_from_value_node from "./type_from_value_node.ts";
import value_from_value_node from "./value_from_value_node.ts";

/**
 * Whether `node` is a `ref out` call that may lend a TEMPORARY: a `ref out`
 * function may lend any of its arguments (`at_or` lends its fallback), and a
 * temporary argument (a concatenation, an owned call result) is freed at the
 * end of the scope the call is in.
 */
export function lends_temporary(node: BaseNode | undefined): boolean {
	if (!node) return false;
	if (node.node_type === "grouped") {
		return lends_temporary((node as unknown as { value: BaseNode }).value);
	}
	const call =
		node.node_type === "func_call"
			? node
			: node.node_type === "access" && (node as AccessNode).access.node_type === "access_func"
				? (node as AccessNode).access
				: undefined;
	if (!call || !call_returns_borrow(node)) return false;
	// The receiver is lent too: an element of a temporary container
	// (`make_list().at(0)`) dies with it.
	if (node.node_type === "access" && rooted_at_temporary((node as AccessNode).target)) return true;
	const params = (call as { params?: BaseNode[] }).params ?? [];
	return params.some(is_temporary_value);
}

/** Whether a place (`t.items`, `t.rows[0]`) reads through a temporary root. */
function rooted_at_temporary(node: BaseNode): boolean {
	let root = node;
	for (;;) {
		if (root.node_type === "grouped") {
			root = (root as unknown as { value: BaseNode }).value;
		} else if (root.node_type === "index") {
			root = (root as unknown as { target: BaseNode }).target;
		} else if (
			root.node_type === "access" &&
			(root as AccessNode).access.node_type === "access_field"
		) {
			root = (root as AccessNode).target;
		} else {
			break;
		}
	}
	return is_temporary_value(root);
}

/** A non-scalar value that is freshly made (not a place, literal or borrow). */
export function is_temporary_value(node: BaseNode): boolean {
	const t = (node as { type?: Type }).type;
	if (t?.name && !t.is_array && SCALAR_NAMES.has(t.name)) return false;
	switch (node.node_type) {
		case "value":
			// The checker hoists a non-trivial argument into a `_param_N`
			// temp, and an owned call-result receiver into a `_recv_N` one;
			// both are freed when the hoisting scope exits.
			return /^_(param|recv)_\d/.test((node as ValueNode).value);
		case "index":
			return rooted_at_temporary((node as unknown as { target: BaseNode }).target);
		case "grouped":
			return is_temporary_value((node as unknown as { value: BaseNode }).value);
		case "access": {
			const access = node as AccessNode;
			if (access.access.node_type === "access_field") return rooted_at_temporary(access.target);
			if (access.access.node_type === "access_func") {
				if (SCALAR_NAMES.has(access.access.type?.name ?? "")) return false;
				return !call_returns_borrow(access) || lends_temporary(access);
			}
			return false;
		}
		case "func_call":
			return !call_returns_borrow(node) || lends_temporary(node);
		default:
			return true;
	}
}

const SCALAR_NAMES = new Set([
	"bool",
	"char",
	"int",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
	"float",
	"float32",
	"float64",
	"byte",
]);

/**
 * The scope depth a value's lifetime is rooted at, when the value is a borrow
 * whose validity depends on some owner. Returns undefined for owned values.
 *
 * Borrows arise from:
 *  - class field access (`p.a`) — borrow of `p`, taken in the current scope;
 *  - an instance method call returning a class (`list.pop()`, `arr.first()`)
 *    — borrow of the receiver, rooted at the receiver's lifetime;
 *  - an instance method call returning a `view T` (e.g. `s.slice(0, 3)`)
 *    — a non-mv slice that borrows from the receiver;
 *  - a variable that already holds one of the above.
 *
 * Constructors and static factories (`Box(1)`, `Array.with(...)`) produce owned
 * values (not borrows). A borrow may not be assigned/returned to a variable
 * declared at a shallower (outer) scope than its root depth.
 */
export function borrow_depth_of(node: BaseNode, status: CheckStatus): number | undefined {
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_field") {
			const t = type_from_value_node(access, status);
			if (t?.name && is_owning_ref_type(t.name, status)) {
				return status.scope_depth;
			}
			// Reading a `view T` FIELD yields a non-mv slice whose validity
			// is rooted at the struct instance it was read from (the instance's
			// own borrow depth covers its fields' sources).
			if (t?.is_view && access.target.node_type === "value") {
				const base = status.values.findLast((v) => v.name === (access.target as ValueNode).value);
				return Math.max(base?.borrow_depth ?? 0, status.scope_depth);
			}
		} else if (access.access.node_type === "access_func") {
			const t = type_from_value_node(access, status);
			const borrows_from_receiver =
				// A `mv out T` method transfers ownership — the result is an
				// owned value, not a borrow.
				(is_borrowed_return(t, status) &&
					!(access.access as AccessFunctionCallNode).owned_return) ||
				is_element_load_pure_borrow(access, status);
			if (borrows_from_receiver) {
				// Instance method returning a class/view (or an element-load
				// pure borrow) borrows from its receiver. Static calls (receiver
				// is a type name, not a variable in scope) and constructors
				// produce owned values.
				if (access.target.node_type === "value") {
					const recv = status.values.findLast((v) => v.name === (access.target as ValueNode).value);
					if (recv) {
						return recv.borrow_depth ?? recv.decl_depth ?? status.scope_depth;
					}
					return undefined;
				}
				return status.scope_depth;
			}
		}
	}
	if (node.node_type === "value") {
		const decl = status.values.findLast((v) => v.name === (node as ValueNode).value);
		return decl?.borrow_depth;
	}
	return undefined;
}

/**
 * The ultimate owner variable a child-group borrow is rooted in, or undefined
 * for owned values. Mirrors `borrow_depth_of`'s classification:
 *  - class field access (`p.a`) → owner is `p` (or p's own owner, transitively);
 *  - instance method returning a class (`list.pop()`) → owner is the receiver
 *    (or its owner, transitively);
 *  - a variable holding a borrow → that variable's owner.
 *
 * Constructors / static calls produce owned values (undefined). This is the
 * reverse index that `borrow_depth` lacks: it records *which* owner a borrow
 * depends on, so the borrow can be invalidated when that owner is mutated.
 */
export function borrow_owner_of(node: BaseNode, status: CheckStatus): string | undefined {
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_field") {
			const t = type_from_value_node(access, status);
			if (t?.name && is_owning_ref_type(t.name, status)) {
				return ultimate_owner(access.target, status);
			}
			// A `view T` field read roots at the struct variable it was read
			// from (mirroring borrow_depth_of's field case).
			if (t?.is_view) {
				return ultimate_owner(access.target, status);
			}
		} else if (access.access.node_type === "access_func") {
			const t = type_from_value_node(access, status);
			const call = access.access as AccessFunctionCallNode;
			const borrows_from_receiver =
				// A `mv out T` method returns an owned value — no owner to root
				// a borrow at (and it must not be invalidated by receiver
				// mutation). The element-load pure borrow joins the class case.
				(is_borrowed_return(t, status) && !call.owned_return) ||
				is_element_load_pure_borrow(access, status) ||
				// A `ref out string` result lends the receiver's bytes: a
				// mutation of the receiver may free them.
				(call_returns_borrow(call) && t?.name === "string" && !t.is_array && !t.is_view) ||
				// The checker-rewritten ELEMENT BORROW (`ref x = c.at(i)` /
				// `ref v = m.get_or_panic(k)` → slot_ptr/get_ptr) names the
				// container's slot for EVERY element type — scalars included —
				// so a `ref self` call on the container must invalidate it.
				call.is_element_slot_load === true;
			if (borrows_from_receiver) {
				if (access.target.node_type === "value") {
					const recv = status.values.findLast((v) => v.name === (access.target as ValueNode).value);
					if (recv) {
						// A static call (receiver is a type name, not a variable)
						// returns undefined above; only a tracked receiver borrows.
						return recv.borrowed_from ?? recv.name;
					}
					return undefined;
				}
				// Access-path receiver (e.g. z.animals.pop()): an instance method
				// on a field path — root the borrow at the ultimate mv var.
				return ultimate_owner(access.target, status);
			}
		}
	}
	if (node.node_type === "value") {
		const decl = status.values.findLast((v) => v.name === (node as ValueNode).value);
		return decl?.borrowed_from;
	}
	return undefined;
}

/**
 * Whether a method-call result type is a borrow of its receiver (rather than an
 * owned value). True for class-/trait-typed returns and for `view T` returns;
 * false for primitives, constructors, and `mv out T` (owned) returns. Traits
 * are reference types just like classes (a trait-typed value is a heap pointer
 * into someone else's HandleBuffer<Trait> slot), so an instance method returning
 * a trait borrows from its receiver the same way a class-typed return does.
 */
function is_borrowed_return(t: Type | undefined, status: CheckStatus): boolean {
	if (!t) return false;
	if (t.is_view) return true;
	// A heap `Array<Box<T>>` result (`xs.copy()`) is a fresh buffer: the
	// array is named by its element, which is not what it is.
	if (t.storage_kind === "heap_array" && !t.is_ref) return false;
	return !!t.name && is_owning_ref_type(t.name, status);
}

/**
 * The `List<Own>.at()` pure borrow (FOLLOWUP.md): a container borrow accessor
 * (`list.at(i)` — the accessor family, non-`mv out`) whose value-struct
 * element aliases destroy-worthy state the load cannot privatize. The result
 * is a borrow of the slot's resources — rooted at the container exactly like
 * a class-typed method return, so a `ref self` call on the container
 * invalidates it, it cannot escape its scope, and it cannot transfer through
 * `mv`. Deliberately name-scoped to the accessor family: any method may
 * return a `#destroy`-bearing struct by value as an OWNED transfer.
 */
function is_element_load_pure_borrow(access: AccessNode, status: CheckStatus): boolean {
	const func_access = access.access as AccessFunctionCallNode;
	if (func_access.owned_return) return false;
	if (!call_returns_borrow(func_access)) return false;
	return loads_alias(type_from_value_node(access, status), status);
}

/** Whether a value of this struct type, read out of its owner, still shares its memory. */
function loads_alias(t: Type | undefined, status: CheckStatus): boolean {
	if (!t?.name || t.is_view || t.is_array) return false;
	const elem = structs_named(status.structs, t.name).find(
		(s) => !s.is_simple_type && !s.is_generic,
	);
	if (!elem || elem.is_class) return false;
	return element_load_aliases_destroy_state(elem, status);
}

/** Whether a `ref out` call hands out its owner's memory rather than a copy of the value. */
export function lends_storage(
	node: BaseNode,
	type: Type | undefined,
	status: CheckStatus,
): boolean {
	if (!type?.name || !call_returns_borrow(node)) return false;
	if (type.name === "string") return !type.is_array;
	return is_borrowed_return(type, status) || loads_alias(type, status);
}

/**
 * The field path (excluding the owner root) a borrow-expression was taken
 * through — the via-half of the (`borrowed_from`, `borrowed_via`) borrow key
 * (FIELD_EFFECTS.md). Mirrors `borrow_owner_of`'s classification:
 *  - field access (`h.data`) → "data"; deeper paths keep the full tail
 *    (`a.b.c` → "b.c");
 *  - a borrow-returning method call roots at its receiver's path
 *    (`z.animals.at(i)` → "animals"); a bare-variable receiver has no field
 *    in its path → undefined (the borrow points at the owner as a whole);
 *  - a variable holding a borrow → that variable's own path.
 *
 * Declared-effect invalidation (`invalidate_borrows_of`'s `fields`) matches
 * a declared field F against this path by exact match or path prefix
 * (`data` covers `data.items`).
 */
export function borrowed_via_of(node: BaseNode, status: CheckStatus): string | undefined {
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_field") {
			const tail = borrowed_via_of(access.target, status);
			if (is_partial_path(access.target, status)) return tail;
			const field = (access.access as { name?: string }).name ?? "";
			return field ? (tail ? `${tail}.${field}` : field) : tail;
		}
		if (access.access.node_type === "access_func") {
			// A borrow-returning method roots at its receiver's path, and at the
			// field below it that its body returns, if it is always the same one.
			// With neither, the borrow stays unstamped (conservatively
			// invalidated by every mutator).
			const tail = borrowed_via_of(access.target, status);
			const field = is_partial_path(access.target, status)
				? undefined
				: returned_field(access, status);
			return tail && field ? `${tail}.${field}` : (field ?? tail);
		}
		return undefined;
	}
	if (node.node_type === "value") {
		const decl = status.values.findLast((v) => v.name === (node as ValueNode).value);
		return decl?.borrowed_via;
	}
	return undefined;
}

/**
 * Whether the path to `node` skips a step: a call's result is somewhere below
 * its receiver, but not where (`h.nested()` may be `h.inner`), so a field
 * after it can't be added to the path. (Unless its body shows where.)
 */
export function is_partial_path(node: BaseNode, status: CheckStatus): boolean {
	if (node.node_type === "value") {
		const decl = status.values.findLast((v) => v.name === (node as ValueNode).value);
		return !!decl?.borrowed_from && !decl.borrowed_via;
	}
	if (node.node_type !== "access") return node.node_type === "func_call";
	const { target, access } = node as AccessNode;
	if (is_partial_path(target, status)) return true;
	return access.node_type === "access_func" && !returned_field(node as AccessNode, status);
}

/**
 * Whether a declared field set poisons a borrow taken via `path`. The set
 * holds top-level field names; a declared field kills the borrow when the
 * borrow's path IS that field or lives under it (`data` covers `data.x` —
 * displacing `data` displaces everything through it). Unstamped borrows are
 * poisoned regardless (conservative default).
 */
export function declared_fields_cover_path(
	fields: string[] | undefined,
	path: string | undefined,
): boolean {
	if (!path) return true;
	if (!fields?.length) return false;
	// `[0].tag` is in the owner's own storage, which any field may be about.
	if (path.startsWith("[")) return true;
	// `[` continues a path too: a declared field `items` covers borrows taken
	// through `items[0]` (displacing the container displaces every slot).
	return fields.some((f) => path === f || path.startsWith(`${f}.`) || path.startsWith(`${f}[`));
}

/** Serialize a borrow's place suffix: `[3]` for an int literal, `[i]` for a plain tracked name, nothing otherwise. */
function place_index_suffix(index: BaseNode | undefined, status: CheckStatus): string {
	if (!index || index.node_type !== "value") return "";
	const v = (index as ValueNode).value;
	if (/^[+-]?\d+$/.test(v)) return `[${parseInt(v, 10)}]`;
	if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v) && status.values.findLast((d) => d.name === v)) {
		return `[${v}]`;
	}
	return "";
}

/**
 * The via for an ELEMENT BORROW of an `Indexable<T>` slot, qualified with its PLACE:
 * `ref Ship s = list.at(0)` stamps `[0]`, `h.items.at(2)` stamps
 * `items[2]` — the (field path, index) place key the place-scoped
 * invalidation matches against (borrow.ts `invalidate_borrows_of`'s `place`).
 * Returns undefined (→ the caller keeps the unqualified via) for every other
 * shape: non-element initializers, non-Indexable containers (a Map's `get_ptr`
 * slot is keyed, not indexed), and indexes that are not literals or plain
 * tracked names — those stay whole-field (conservative).
 */
export function element_borrow_place_via(
	value: BaseNode | undefined,
	status: CheckStatus,
): string | undefined {
	if (!value || !is_element_borrow_value(value, status)) return undefined;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_func") return undefined;
	const call = access.access as AccessFunctionCallNode;
	const container = type_from_value_node(access.target, status);
	if (!is_indexable(container?.name, status)) return undefined;
	const suffix = place_index_suffix(call.params[0], status);
	if (!suffix) return undefined;
	return `${borrowed_via_of(value, status) ?? ""}${suffix}`;
}

/**
 * The index of the slot of the container at `path` that a borrow points into:
 * `0` for `items[0]` or `items[0].tag` and the path `items` (`""` is the owner
 * itself). Undefined when the borrow isn't known to be in one slot of it.
 */
function slot_index(via: string | undefined, path: string): string | undefined {
	if (!via?.startsWith(`${path}[`)) return undefined;
	return via.slice(path.length + 1, via.indexOf("]", path.length));
}

/**
 * Whether a `list.set(i, …)` call's index is PROVABLY disjoint from the
 * place an element borrow stamped: literals compare numerically; two plain
 * names discharge through recorded `!=` guard facts
 * (`StackValue.disjoint_with`). Unprovable → false → the borrow is poisoned
 * (the conservative default, identical to today's behavior).
 */
function place_index_disjoint(
	stamped: string,
	index: BaseNode | undefined,
	status: CheckStatus,
): boolean {
	if (!index) return false;
	if (/^-?\d+$/.test(stamped)) {
		if (index.node_type === "value") {
			const v = (index as ValueNode).value;
			return /^[+-]?\d+$/.test(v) ? parseInt(v, 10) !== parseInt(stamped, 10) : false;
		}
		return false;
	}
	if (index.node_type !== "value") return false;
	const call_name = (index as ValueNode).value;
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(call_name)) return false;
	if (call_name === stamped) return false; // same name → same slot (unless proven otherwise)
	// Different names: a recorded `!=` guard fact between them is the proof.
	const decl = status.values.findLast((v) => v.name === stamped);
	return !!decl?.disjoint_with?.has(call_name);
}

/**
 * Strip the place index from every borrow stamp naming `name` (and drop
 * `name` from every disjointness fact): the variable was reassigned (or
 * passed as a mutable ref argument), so a stamped `items[i]` no longer
 * describes which slot the borrow points into. The stamp downgrades to the
 * unqualified via — whole-field, today's conservative behavior.
 */
export function downgrade_place_stamps(name: string, status: CheckStatus) {
	for (const v of status.values) {
		const edges = edges_of(v);
		if (edges.some((e) => e.via?.includes(`[${name}]`))) {
			set_edges(
				v,
				edges.map((e) => ({ ...e, via: e.via?.split(`[${name}]`)[0] || undefined })),
			);
		}
		if (v.disjoint_with?.delete(name) && v.disjoint_with.size === 0) {
			v.disjoint_with = undefined;
		}
	}
}

/**
 * Resolve an access target down to its ultimate mv variable name. Recurses
 * through field paths so `z.animals` → `z` (and `a.b.c` → `a`).
 */
function ultimate_owner(target: BaseNode, status: CheckStatus): string | undefined {
	if (target.node_type === "value") {
		const name = (target as ValueNode).value;
		const decl = status.values.findLast((v) => v.name === name);
		return decl?.borrowed_from ?? name;
	}
	if (target.node_type === "access") {
		return ultimate_owner((target as AccessNode).target, status);
	}
	return value_from_value_node(target) ?? undefined;
}

/**
 * The owner whose child-group borrows a method-call receiver mutation
 * invalidates. A bare variable receiver (`list`, or a borrow `x`) resolves to
 * itself — mutating it threatens its own subtree, not its owner's siblings. A
 * field-path receiver (`z.animals`) has no name of its own, so it roots at the
 * base variable (`z`). Returns undefined for `self` and for static calls.
 */
export function receiver_owner_of(target: BaseNode, status: CheckStatus): string | undefined {
	if (target.node_type === "value") {
		const name = (target as ValueNode).value;
		if (name === "self") return undefined;
		// Static call (type name, not a tracked variable) → nothing to invalidate.
		if (!status.values.findLast((v) => v.name === name)) return undefined;
		return name;
	}
	if (target.node_type === "access") {
		const owner = ultimate_owner(target, status);
		if (!owner || owner === "self") return undefined;
		return owner;
	}
	return undefined;
}

/**
 * What the payload of `match value { case .x(b) … }` points into. `case_path`
 * (`some.node`) goes on the end of the path to the matched value.
 */
export function payload_edges(
	value: BaseNode,
	case_path: string,
	status: CheckStatus,
): BorrowEdge[] {
	const owner = is_owned_scrutinee(value) ? undefined : ultimate_owner(value, status);
	if (!owner) return [];
	const via = is_partial_path(value, status) ? undefined : borrowed_via_of(value, status);
	return [{ owner, via: via ? `${via}.${case_path}` : case_path, is_element: true }];
}

/**
 * Whether a declaration/assignment initializer is an ELEMENT BORROW shape: a
 * value that aliases the CONTAINER's storage rather than a deferred-reclaimed
 * class instance. Two spellings:
 *  - the checker-rewritten slot load (`ref x = c.at(i)` → `slot_ptr` /
 *    `ref v = m.get_or_panic(k)` → `get_ptr`), stamped `is_element_slot_load`;
 *  - a pure element-borrow accessor read (`is_element_load_pure_borrow` —
 *    the `List<Own>.at()` family whose load cannot privatize the element's
 *    destroy-worthy state).
 * Stamped as StackValue.is_element_borrow so the owner's REASSIGNMENT — which
 * frees the old slab eagerly (the displaced destroy) — can poison exactly
 * these, while class child-group borrows stay valid under deferred
 * reclamation.
 */
export function is_element_borrow_value(value: BaseNode | undefined, status: CheckStatus): boolean {
	if (!value || value.node_type !== "access") return false;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_func") return false;
	if ((access.access as AccessFunctionCallNode).is_element_slot_load === true) return true;
	return is_element_load_pure_borrow(access, status);
}

/**
 * Mark every live ELEMENT borrow rooted at `owner` as invalidated. An element
 * borrow points INTO the owner's slab; unlike a class child-group borrow —
 * which owner reassignment keeps valid through deferred reclamation
 * (`has_live_borrow`) — the displaced mv container is destroyed eagerly at the
 * reassignment, so the borrow's storage is gone immediately. The narrower
 * companion of `invalidate_borrows_of` for the reassignment path (the `ref
 * self` receiver path keeps poisoning everything).
 */
export function invalidate_element_borrows_of(status: CheckStatus, owner: string) {
	const decl = status.values.findLast((v) => v.name === owner);
	// (A class instance outlives the reassignment, and so do its strings.)
	const frees_strings = !decl?.type?.name || !is_class_type(decl.type.name, status);
	const hits = (v: StackValue) => {
		const is_lent_string = v.type?.name === "string" && !v.type.is_array && !v.type.is_view;
		const dies = (e: BorrowEdge) => !!e.is_element || (is_lent_string && frees_strings);
		return edges_of(v).some((e) => e.owner === owner && dies(e));
	};
	invalidate(hits, owner, status);
}

/**
 * What `invalidate_borrows_of` tells the loops around it, for an owner that
 * nothing here borrows from: a later pass may have borrowed from it.
 */
export function note_owner_changed(status: CheckStatus, owner: string, fields?: string[]) {
	if (!status.loop_borrows?.length) return;
	const dies = (e: BorrowEdge) =>
		e.owner === owner && (fields === undefined || declared_fields_cover_path(fields, e.via));
	note_invalidation(
		(v) => (!v.has_view_borrows || !!v.type?.is_view) && edges_of(v).some(dies),
		status,
		owner,
	);
}

function invalidate(hits: (v: StackValue) => boolean, owner: string, status: CheckStatus) {
	for (const v of status.values) {
		if (!hits(v)) continue;
		// (A second change doesn't alter what ended it.)
		if (!v.borrow_invalidated) v.invalidated_in_wait = undefined;
		v.borrow_invalidated = true;
		v.invalidated_by = owner;
	}
	note_invalidation(hits, status, owner);
}

/**
 * Mark every live VIEW borrow rooted at `owner` as invalidated. Used when a
 * bare variable is reassigned: a `view string`/`view T[]` slice points into
 * the old buffer, which is freed at the reassignment, so the view dangles.
 * Struct variables whose `view T` fields borrow from `owner` (see
 * StackValue.view_field_owners) are poisoned so reading one of those fields
 * afterwards is rejected — without poisoning the whole struct value (its
 * non-view fields stay usable).
 *
 * Per-field precision (the declared-effect plumbing applied to view fields):
 * when the struct's field→owner attribution is known
 * (`view_field_source_of`), only the fields recorded with THIS owner are
 * poisoned (CheckStatus.invalidated_view_fields) — sibling fields sourced
 * from other variables stay readable. An owner with unattributed
 * dependencies (`view_field_unattributed_owners`) or no attribution at all
 * keeps the whole-struct poison (invalidated_view_structs) — today's
 * behavior, conservative default.
 *
 * This is intentionally NARROWER than `invalidate_borrows_of`: class
 * child-group borrows are kept valid across owner reassignment by deferred
 * reclamation (the old instance is freed at scope exit, after the borrow's
 * own scope ends), so they must NOT be invalidated here. Only views — whose
 * backing buffer is reclaimed immediately on reassignment — need this.
 */
export function invalidate_view_borrows_of(status: CheckStatus, owner: string, fields?: string[]) {
	// With a declared field-effect set (FIELD_EFFECTS.md), only the
	// borrows taken through a declared field die; a view slice
	// borrowed from another field of the same owner survives.
	const dies = (e: BorrowEdge) =>
		e.owner === owner && (fields === undefined || declared_fields_cover_path(fields, e.via));
	invalidate((v) => !!v.type?.is_view && edges_of(v).some(dies), owner, status);
	for (const v of status.values) {
		if (!v.type?.is_view) invalidate_view_fields_of(v, owner, status);
	}
}

/** Whether `v` names a string that something else owns (`const s = xs.at(0)`). */
export function is_string_borrow(v: StackValue): boolean {
	const { type } = v;
	return type?.name === "string" && !type.is_view && !type.is_array && !!v.borrowed_from;
}

/** `owner` was moved: its new owner may free the strings borrowed from it. */
export function invalidate_string_borrows_of(status: CheckStatus, owner: string): void {
	invalidate(
		(v) => is_string_borrow(v) && edges_of(v).some((e) => e.owner === owner),
		owner,
		status,
	);
}

/** Reject later reads of the `view` fields of `v` that point into `owner`. */
function invalidate_view_fields_of(v: StackValue, owner: string, status: CheckStatus) {
	if (!v.has_view_borrows || !v.view_field_owners?.has(owner)) return;
	const attributed = [...(v.view_field_source_of ?? [])].filter(([, src]) => src === owner);
	if (attributed.length > 0 && !v.view_field_unattributed_owners?.has(owner)) {
		// Precise: only the fields sourced from this owner die.
		status.invalidated_view_fields ??= new Map();
		const stale = status.invalidated_view_fields.get(v.name) ?? new Set();
		for (const [field] of attributed) stale.add(field);
		status.invalidated_view_fields.set(v.name, stale);
	} else {
		// A dependency no field is known to hold: every view field is rejected.
		(status.invalidated_view_structs ??= new Set()).add(v.name);
	}
}

/**
 * A store to a field (`h.name = "x"`) frees what the field held: invalidate
 * the borrows that point into it. One taken from another field stays valid; one
 * whose path isn't known (`h.label()`) doesn't. Callers skip fields that own
 * nothing, and pass the binding that took the old value out in `taken_by`: it
 * owns that now.
 */
export function invalidate_borrows_of_store(
	status: CheckStatus,
	stored: AccessNode,
	taken_by?: string,
) {
	const owner = ultimate_owner(stored, status);
	if (!owner) return;
	const via = borrowed_via_of(stored, status);
	const path = via && !is_partial_path(stored.target, status) ? path_steps(via) : [];
	let base: BaseNode = stored;
	while (base.node_type === "access") base = (base as AccessNode).target;
	// `ref e = xs.at(0); e.name = "x"`: `e` is what was written through.
	const written = base.node_type === "value" ? (base as ValueNode).value : undefined;

	const overlaps = (borrowed: string | undefined) => {
		if (!borrowed || !path.length) return true;
		const steps = path_steps(borrowed);
		const shared = Math.min(steps.length, path.length);
		return steps.slice(0, shared).every((step, i) => step === path[i]);
	};
	const hits = (v: StackValue): boolean => {
		if (v.name === written || v.name === taken_by || v.has_view_borrows) return false;
		const is_text = v.type?.is_view || (v.type?.name === "string" && !v.type.is_array);
		return edges_of(v).some((e) => {
			if (e.owner !== owner) return false;
			if (is_text) return overlaps(e.via);
			if (!e.via || !path.length) return false;
			const steps = path_steps(e.via);
			if (steps.length < path.length || !overlaps(e.via)) return false;
			// An element moves only when what holds it is replaced, and what a
			// box holds is freed with the box. A plain field stays where it is.
			return !!e.is_element || passes_box(owner, steps, path.length, status);
		});
	};
	invalidate(hits, owner, status);
	for (const v of status.values) {
		if (v.name === written || v.name === taken_by) continue;
		const paths = v.view_field_paths?.get(owner);
		if (!paths || paths.some(overlaps)) invalidate_view_fields_of(v, owner, status);
	}
}

/** Whether one of the fields `owner.<steps>` goes through, from the `from`th on, is a `Box`. */
function passes_box(owner: string, steps: string[], from: number, status: CheckStatus): boolean {
	let type = status.values.findLast((v) => v.name === owner)?.type;
	for (const [i, step] of steps.entries()) {
		type = field_type_of(type, step, status);
		if (!type) return false;
		if (i + 1 >= from && is_box_type(mono_type_name(type), status.structs)) return true;
	}
	return false;
}

/** The type of field `name` of a struct, or of the one a `Box` holds. */
function field_type_of(
	type: Type | undefined,
	name: string,
	status: CheckStatus,
): Type | undefined {
	if (!type?.name || type.is_array) return undefined;
	const mono = mono_type_name(type);
	const struct = structs_named(status.structs, mono).at(0);
	const held = is_box_type(mono, status.structs) ? struct!.fields[0].type : undefined;
	if (held) return field_type_of(held, name, status);
	return struct?.fields.find((f) => f.name === name)?.type;
}

/** `items[0].name` → items, name: a store through one index may be to any. */
export function path_steps(via: string): string[] {
	return via
		.replace(/\[[^\]]*\]/g, "")
		.split(".")
		.filter((step) => step && step !== "__value");
}

/**
 * Mark every live child-group borrow rooted at `owner` as invalidated, because
 * a `ref self` / `var self` call on (or mv-field assignment to) `owner` may
 * free or displace the contents those borrows point into. Reading an
 * invalidated borrow is rejected later in check_value_node. View-field borrows
 * (struct values with view_field_owners) are handled by the view-specific
 * invalidator above — this pass must not poison the whole struct variable for
 * uses of its non-view fields.
 */
/**
 * Mark every live child-group borrow rooted at `owner` as invalidated, because
 * a `ref self` / `var self` call on (or mv-field assignment to) `owner` may
 * free or displace the contents those borrows point into. Reading an
 * invalidated borrow is rejected later in check_value_node. View-field borrows
 * (struct values with view_field_owners) are handled by the view-specific
 * invalidator above — this pass must not poison the whole struct variable for
 * uses of its non-view fields.
 *
 * With a declared field set (FIELD_EFFECTS.md — the callee's
 * `{ … }` set), only the borrows taken through a declared field
 * die; sibling-field borrows stay live. Borrows with no stamped path are
 * still poisoned conservatively. `undefined` keeps today's whole-owner
 * behavior (un-annotated mutators are wildcards).
 *
 * `place` refines ELEMENT borrows for the modeled single-slot mutators
 * (List's `set` family — the length-effect model's sibling): the callee
 * displaces exactly the slot `items[i]`, so an element borrow whose stamped
 * place (`element_borrow_place_via`) is PROVABLY disjoint from the call's
 * index survives — literals compare numerically, plain names discharge
 * through recorded `!=` guard facts. Unprovable (or unindexed) → poisoned,
 * identical to today. Non-element borrows ignore `place` and keep the
 * declared-set rule (writing one slot doesn't move the container, but the
 * conservative default stands for this tranche).
 *
 * `through` names the borrow the change is made through (`x.kids.push(1)`): the
 * change is below what `x` points at, so `x` itself stays valid.
 */
export function invalidate_borrows_of(
	status: CheckStatus,
	owner: string,
	fields?: string[],
	place?: { via_prefix: string; index?: BaseNode },
	through?: string,
) {
	const dies = (e: BorrowEdge): boolean => {
		if (e.owner !== owner) return false;
		const slot = place && e.is_element ? slot_index(e.via, place.via_prefix) : undefined;
		// Place-scoped: survive only when the slot written is provably a
		// different one.
		if (slot !== undefined) return !place_index_disjoint(slot, place!.index, status);
		return fields === undefined || declared_fields_cover_path(fields, e.via);
	};
	invalidate(
		(v) => !v.has_view_borrows && v.name !== through && edges_of(v).some(dies),
		owner,
		status,
	);
	// A ref-mutation of an owner also invalidates struct view-field borrows.
	invalidate_view_borrows_of(status, owner, fields);
}

/**
 * Revert every live hoisted ELEMENT-BORROW receiver temp rooted at `owner`
 * (or the alias `name` itself) back to the owning temp the `_recv_N` hoist
 * would have made. The element borrow is a perf elision: the alias reads the
 * container's slot directly, which stays invisible to the program only while
 * nothing mutates through (or around) it. A mutation reverts the hoist — the
 * decl goes back to the owning copy (`is_ref_binding` cleared, the call back
 * to `at`/`get_or_panic`), so the build emits the deep copy an owning read
 * made and the mutation writes the temp, exactly the pre-change semantics.
 * Reads already checked against the alias stay valid: both forms share the
 * temp's name and type, so no re-check is needed.
 *
 * The hoisted temps never enter `status.values` (they resolve through their
 * stamped ValueNode type), so there is no StackValue to unmark here.
 */
export function revert_hoisted_element_borrows(status: CheckStatus, owner: string, name?: string) {
	const hoisted = status.hoisted_element_borrows;
	if (!hoisted?.size) return;
	for (const [temp_name, entry] of hoisted) {
		if (name !== undefined && temp_name !== name) continue;
		if (name === undefined && entry.owner !== owner) continue;
		revert_element_borrow_decl(entry.decl);
		hoisted.delete(temp_name);
	}
}

/**
 * The read spelling a slot-borrow primitive was rewritten from (the reverse
 * of check_declaration_node's slot_load_primitive).
 */
function slot_load_spelling(name: string): string {
	switch (name) {
		case "slot_ptr":
			return "at";
		case "insert_ptr":
			return "get_or_insert";
		default:
			return "get_or_panic";
	}
}

/** Restore a hoisted borrow decl to the owning-temp form (idempotent). */
export function revert_element_borrow_decl(decl: import("../../nodes/DeclarationNode.ts").default) {
	if (!decl.is_ref_binding) return;
	decl.is_ref_binding = false;
	const value = decl.value;
	if (value?.node_type === "access") {
		const call = (value as import("../../nodes/AccessNode.ts").default)
			.access as import("../../nodes/AccessFunctionCallNode.ts").default;
		if (call.node_type === "access_func") {
			// Reverse of the slot-load rewrite: the primitive name back to the
			// read spelling the call was checked as.
			call.name = slot_load_spelling(call.name);
			call.is_element_slot_load = false;
		}
	}
}

/** `value` is read at `start`, after a change to what it points into. */
export function report_invalidated_borrow(
	value: StackValue,
	start: number,
	status: CheckStatus,
): void {
	const changed = value.invalidated_by ?? value.borrowed_from;
	const owner = changed ? ` of '${changed}'` : "";
	if (value.invalidated_in_wait) {
		add_error(
			status,
			"borrow_invalidated_mutation",
			`Borrow '${value.name}' points into the global '${changed}', which another task may have changed during a wait --> fetch it again after the wait, or copy it before`,
			start,
		);
		return;
	}
	const again = value.case_binding_of
		? "read it before the mutation, or match again"
		: "re-fetch it after the mutation";
	add_error(
		status,
		"borrow_invalidated_mutation",
		`Borrow '${value.name}' was invalidated by a mutation of its owner${owner}; ${again}`,
		start,
	);
}
