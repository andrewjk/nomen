import {
	box_field_mono,
	enum_copy_is_deep as enum_copy_is_deep_shared,
} from "../../build_common/box_clone.ts";
import {
	enum_payload_deep_copy_struct,
	enum_payload_destroy_struct,
	field_load_deep_copy,
	has_destroy,
	owned_fixed_string_array_length,
	struct_needs_destroy,
} from "../../build_common/destroy_analysis.ts";
import { has_string_fields, owns_strings_uniformly } from "../../build_common/has_string_fields.ts";
import { resolve_struct_type } from "../../build_common/mono_name.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import { needs_full_drop } from "../build_struct_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import { ensure_box_clone } from "./box_clone.ts";

/**
 * Detect whether a monomorphized struct is a `Buffer_<T>` whose element type
 * `T` is a value struct that owns heap data (string fields, mv nested
 * struct fields). Buffer<T> for such elements cannot use the plain
 * shallow-copy primitives (store_T/replace_T/#destroy) — the slot and the
 * source would share owned pointers, so per-element destroy would double-free
 * and omitting it leaks. Instead, the build emits specialized bodies:
 *
 *  - store_T: shallow-copy + strdup per string field (slot owns its copies).
 *  - replace_T: destroy old slot value + shallow-copy + strdup per string.
 *  - #destroy: per-element T_destroy + free slab.
 *
 * Class/trait elements route to HandleBuffer (which handles per-element
 * destroy/frees soundly); trivially-destructible value structs (no mv
 * fields) use the plain Buffer primitives unchanged.
 *
 *
 * `string` elements use a parallel path: `string` is a primitive (not a value
 * struct), so the value-struct specialization above does not apply, but a
 * `Buffer<string>` slot holds a shallow-copied `char*` that may point into
 * rodata (a literal) or the heap (a concatenation). To be sound, the slot must
 * OWN an independent heap copy: `store_T` strdup's the incoming pointer,
 * `replace_T` frees the old slot then strdup's, and `#destroy` frees each slot
 * then the slab. `move_T`/`pop` then return an already-heap pointer directly
 * (no return-site strdup). The caller retains ownership of the ORIGINAL string
 * it pushed (string mv args are not spliced — see check_function_call), so
 * there is a single owner on each side: the buffer owns its strdup'd copies,
 * the caller owns the original. See ROADBLOCKS "List<string> mv
 * extraction".
 */
export function owning_buffer_element(
	node: StructNode,
	status: BuildStatus,
): StructNode | undefined {
	if (!node.name.startsWith("Buffer_")) return undefined;
	const elem_name = node.name.substring("Buffer_".length);
	const elem = status.structs.find(
		(s) => s.name === elem_name && !s.is_simple_type && !s.is_generic,
	);
	if (!elem || elem.is_class) return undefined;
	// Only own-string-field value structs need specialization. A struct with
	// only class fields would already route to HandleBuffer; a struct with no
	// mv fields (trivially destructible) uses the plain primitives.
	if (!has_owning_fields(elem, status)) return undefined;
	return elem;
}

function has_owning_fields(node: StructNode, status: BuildStatus): boolean {
	// `struct_needs_destroy` deliberately ignores `string` fields for struct
	// LOCAL scope-exit (a string-only local's strings are borrowed, not owned).
	// A Buffer element is different: the slot OWNS strdup'd strings (deep-copy
	// store_T), so a string-only struct (e.g. JsonNode with its `text` field)
	// must be recognized as mv too — mirroring the aarch64 backend's
	// `has_string_fields`. Without this the two backends diverge (aarch64
	// deep-copies, C stays shallow → `free` of a literal crashes).
	if (struct_needs_destroy(node, status)) return true;
	return has_string_fields(node, status);
}

/**
 * The names of Buffer methods that get specialized for mv value structs.
 * load_T IS specialized when the element has mv container fields (a
 * `List<T>` member): the returned copy must own independent containers, or
 * the caller's scope-exit destroy would free the slot's buffer (double-free
 * at container teardown). String fields stay BORROWED on load (struct-local
 * teardown only frees RECORDED heap strings, so strdup'ing them would leak);
 * container fields have no such borrow convention — a struct local's
 * container fields are ALWAYS destroyed — so they must be deep-copied.
 * move_T is NOT specialized: it transfers ownership (the slot is zeroed, the
 * caller takes the pointers).
 */
export const OWNING_BUFFER_METHODS = new Set([
	"store",
	"replace",
	"load",
	"modify",
	"shift",
	"destroy",
	"#destroy",
	"alloc",
	"destroy_at",
]);

/**
 * Emit the transfer half of mv store_T/replace_T: the slot bytes were
 * already memcpy'd from the source, so zeroing each owned CONTAINER field
 * of the SOURCE completes the mv — the slot is the sole owner, and the
 * source's own teardown (when it still runs: an unstamped generic-body
 * local) finds zeroed fields and reclaims nothing. Nested value struct
 * fields recurse so their container leaves are zeroed at their own paths;
 * their string fields are untouched (the slot aliases them — the pre-existing
 * nested-string convention). Class/enum payload fields are left alone
 * (recorded in FOLLOWUP.md).
 */
function emit_transfer_owning_fields(
	elem: StructNode,
	src: string,
	status: BuildStatus,
	prefix = "",
): void {
	for (const field of elem.fields) {
		if (field.type.is_ref || field.type.is_view) continue;
		const src_field = `${prefix}${src}${arrow(src)}${field.name}`;
		// A `Box<T>` field TRANSFERS (nullable included — the donor's teardown
		// is null-guarded, so zeroing removes it from that reclaim): the slot
		// took the wrapper pointer's bytes and is the sole owner now.
		const box_mono = box_field_mono(field.type, status);
		if (box_mono) {
			status.code += `memset((void*)&${src_field}, 0, sizeof(${src_field}));\n`;
			continue;
		}
		if (field.type.is_array || field.type.is_nullable) continue;
		const field_struct = resolve_struct_type(field.type, status);
		if (!field_struct || field_struct.is_class) continue;
		if (has_destroy(field_struct)) {
			// A container (List/Buffer/… mono): the slot took the bytes
			// wholesale — zero the source's field.
			status.code += `memset((void*)&${src_field}, 0, sizeof(${src_field}));\n`;
		} else if (struct_needs_destroy(field_struct, status)) {
			// Nested user struct: recurse for its container leaves.
			emit_transfer_owning_fields(field_struct, src_field, status, "");
		}
	}
}

/**
 * Emit the deep-copy half of mv load_T: for each field that
 * `field_load_deep_copy` accepts (a `List<T>`/`Buffer<T>`/`Map`/`Set` field
 * whose `<Mono>_copy` deep-copies the slots or member buffers, a nested mv
 * user struct whose auto-derived `copy` is deep, or a `Box<T>` wrapper that
 * is cloned), overwrite the shallow-copied bytes with an owned copy; enum-
 * with-data fields whose payloads are all deep-copyable ride `<E>_copy`.
 * A struct local's CONTAINER fields are reclaimed unconditionally at scope
 * exit, so a shallow return would double-free the slot's slab. Fields
 * without a copyable shape (class fields, nested mv structs that need
 * destroy but have no `copy`) stay shallow — recorded in FOLLOWUP.md.
 */
function emit_load_deep_copy_fields(elem: StructNode, dst: string, status: BuildStatus): void {
	for (const field of elem.fields) {
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		if (field.type.is_nullable) continue;
		// Plain string fields stay BORROWED on load: expression-temp consumers
		// (`a.get(r).label`) never reclaim the loaded temp, so a strdup here
		// would leak per expression use (the pre-B1 convention, still sound —
		// the slot keeps ownership; a BINDING of a load result is given its
		// own strdup at the binding (the B1 repair arm) and frees that at
		// scope exit).
		if (field.type.name === "string") continue;
		// A `Box<T>` field: clone the wrapper (fresh malloc + fresh copies of
		// the pointee's owned fields) so the loaded copy's scope-exit destroy
		// frees its own box, never the slot's shared wrapper.
		const box_mono = box_field_mono(field.type, status);
		if (box_mono) {
			const clone_fn = ensure_box_clone(box_mono, status);
			status.code += `${dst}.${field.name} = ${clone_fn}(${dst}.${field.name});\n`;
			continue;
		}
		// A field with an independent-copy story (a List/Buffer/Map/Set mono,
		// or a nested mv user struct whose every field passed the auto-derive
		// copy gate — see field_load_deep_copy): its `copy` yields an
		// independent value, so the caller's unconditional teardown frees its
		// own, never the slot's.
		const field_struct = resolve_struct_type(field.type, status);
		if (field_struct && field_load_deep_copy(field_struct, status)) {
			status.code += `${dst}.${field.name} = ${field_struct.name}_copy(&${dst}.${field.name});\n`;
			continue;
		}
		// Enum-with-data field whose payloads are all deep-copyable (no
		// class/trait references): `<E>_copy` takes the enum BY VALUE and
		// strdups the active case's string payloads.
		const field_enum = field.type.is_array
			? undefined
			: status.enums.find((e) => e.name === field.type.name && e.has_associated_data);
		if (field_enum && enum_copy_is_deep(field_enum, status)) {
			status.code += `${dst}.${field.name} = ${field_enum.name}_copy(${dst}.${field.name});\n`;
		}
	}
}

/**
 * Reclaim the DEEP-COPIED owned fields an expression-temp borrow-accessor
 * carrier holds. `load_T` deep-copies an element's container / deep-copyable
 * enum fields (`emit_load_deep_copy_fields`) so a BINDING's scope-exit destroy
 * reclaims them; the checker-hoisted `_recv_N` carrier must not run the full
 * struct destroy (that would free the ALIASED string fields), so each
 * expression use leaked the copied containers. Free exactly the fields the
 * load deep-copied — the same predicate — and only those: plain strings and
 * nested structs stay aliased/untouched (freeing them would be an invalid
 * free). Mirrors the aarch64 backend's `emit_borrow_carrier_owned_free`.
 */
export function emit_load_owned_copies_destroy(
	status: BuildStatus,
	elem: StructNode,
	var_expr: string,
): void {
	for (const field of elem.fields) {
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		if (field.type.is_nullable) continue;
		if (field.type.name === "string") continue;
		// The Box clone the load created: reclaim it exactly as the binding
		// teardown would (destroy the pointee, free the wrapper).
		const box_mono = box_field_mono(field.type, status);
		if (box_mono) {
			status.code += `if (${var_expr}.${field.name}) { ${box_mono.name}_destroy(${var_expr}.${field.name}); free(${var_expr}.${field.name}); }\n`;
			continue;
		}
		const field_struct = resolve_struct_type(field.type, status);
		if (field_struct && field_load_deep_copy(field_struct, status)) {
			status.code += `${element_drop(field_struct, status)}(&${var_expr}.${field.name});\n`;
			continue;
		}
		const field_enum = field.type.is_array
			? undefined
			: status.enums.find((e) => e.name === field.type.name && e.has_associated_data);
		if (field_enum && enum_copy_is_deep(field_enum, status)) {
			status.code += `${field_enum.name}_free_payloads(&${var_expr}.${field.name});\n`;
		}
	}
}

/** Whether `<E>_copy` yields a fully independent value: no case payload is a
 *  class/trait reference (those are shared pointers the copy cannot
 *  duplicate — mirroring owning_buffer_enum_element's gate), and no case
 *  payload is a mv struct whose owned state lacks a deep-copy story. The
 *  shared predicate (build_common/box_clone) is the one definition — the
 *  enum copy arm and the destroy arms must agree. */
function enum_copy_is_deep(elem: EnumNode, status: BuildStatus): boolean {
	return enum_copy_is_deep_shared(elem, status);
}

/**
 * A `Buffer<string>` owns an independent heap copy of each slot (strdup on
 * store_T, free+strdup on replace_T, per-slot free on #destroy). The element
 * is a primitive, so this is a separate path from the value-struct
 * specialization above.
 */
export function owning_buffer_is_string_elem(node: StructNode): boolean {
	return node.name === "Buffer_string";
}

/**
 * Detect a `Buffer_<E>` whose element is an enum-with-data carrying OWNED
 * payloads with an independent-copy story (string payloads — always heap —
 * or mv-struct payloads whose `copy` deep-copies). Such a slot owns heap
 * state exactly like a `Buffer<string>` / mv value struct: `<E>_copy`
 * deep-copies the active case's payloads, `<E>_free_payloads` reclaims them.
 * Enums whose mv payloads include a class/trait reference — or an owning
 * struct WITHOUT a copy story (the copy would share state both deaths
 * destroy) — are NOT specialized; such programs retain the pre-existing
 * shallow behaviour.
 */
export function owning_buffer_enum_element(
	node: StructNode,
	status: BuildStatus,
): EnumNode | undefined {
	if (!node.name.startsWith("Buffer_")) return undefined;
	const elem_name = node.name.substring("Buffer_".length);
	const elem = status.enums.find((e) => e.name === elem_name && !e.is_generic);
	if (!elem?.has_associated_data) return undefined;
	let has_owned = false;
	for (const c of elem.cases) {
		for (const p of c.params) {
			if (p.type.name === "string" && !p.type.is_array) {
				has_owned = true;
				continue;
			}
			const ps = status.structs.find((s) => s.name === p.type.name);
			if (ps?.is_class || status.traits.find((t) => t.name === p.type.name)) return undefined;
			if (enum_payload_destroy_struct(p, status)) {
				if (!enum_payload_deep_copy_struct(p, status)) return undefined;
				has_owned = true;
			}
		}
	}
	return has_owned ? elem : undefined;
}

/**
 * Emit a specialized C body for a Buffer method whose element is an
 * enum-with-data mv string payloads. Returns true if the body was
 * emitted. The signature + opening brace have already been emitted by
 * build_struct_functions; `val` is a by-value enum (enums are not classified
 * as value structs, so they are passed by value — see classify_param).
 */
export function emit_owning_buffer_enum_body(
	func_name: string,
	elem: EnumNode,
	status: BuildStatus,
): boolean {
	if (func_name === "#destroy") func_name = "destroy";
	const E = elem.name;
	const slots = `(${E}*)(unsigned long long)self->data`;

	if (func_name === "store") {
		// Fresh-slot deep copy: slot owns its own payload copies. The source
		// (a by-value arg) is reclaimed by its own scope — a `mv` arg is NOT
		// spliced for enums (see build_function_call_node), so the caller's
		// auto-free releases it.
		status.code += `${E}* _slots = ${slots};\n`;
		status.code += `_slots[i] = ${E}_copy(val);\n`;
		return true;
	}

	if (func_name === "load") {
		// Owned read: the caller (local / match temp) reclaims the result, so
		// it must not alias the slot's copy.
		status.code += `${E}* _slots = ${slots};\n`;
		status.code += `return ${E}_copy(_slots[i]);\n`;
		return true;
	}

	if (func_name === "replace") {
		status.code += `${E}* _slots = ${slots};\n`;
		status.code += `${E}_free_payloads(&_slots[i]);\n`;
		status.code += `_slots[i] = ${E}_copy(val);\n`;
		return true;
	}

	if (func_name === "destroy_at") {
		// destroy_at(self, i): the destroy half of replace, without the
		// copy — reclaim the displaced payload and zero the slot (the
		// in-place store lowering constructs the new value into the slot
		// afterwards).
		status.code += `${E}* _slots = ${slots};\n`;
		status.code += `${E}_free_payloads(&_slots[i]);\n`;
		status.code += `memset((void*)&_slots[i], 0, sizeof(${E}));\n`;
		return true;
	}

	if (func_name === "shift") {
		status.code += `${E}* _slots = ${slots};\n`;
		status.code += `if (dst != src) {\n`;
		status.code += `${E}_free_payloads(&_slots[dst]);\n`;
		status.code += `_slots[dst] = _slots[src];\n`;
		status.code += `memset((void*)&_slots[src], 0, sizeof(${E}));\n`;
		status.code += `}\n`;
		return true;
	}

	if (func_name === "modify") {
		// Apply the fn in place: free the displaced payload unless the fn
		// returned an aliasing pointer (round-trip identity).
		status.code += `${E}* _slots = ${slots};\n`;
		status.code += `${E} _old = _slots[i];\n`;
		status.code += `${E} _new = ((${E} (*)(void *, ${E}))f->code)(f->env, _old);\n`;
		status.code += `_slots[i] = _new;\n`;
		for (const c of elem.cases) {
			for (const p of c.params) {
				if (p.type.name !== "string" || p.type.is_array) continue;
				const old_ref = `_old._data._${c.name}.${p.name}.ptr`;
				const new_ref = `_new._data._${c.name}.${p.name}.ptr`;
				status.code += `if (_old.tag == ${E}_${c.name} && (_new.tag != ${E}_${c.name} || ${new_ref} != ${old_ref})) { free(${old_ref}); }\n`;
			}
		}
		return true;
	}

	if (func_name === "alloc") {
		// alloc_T(self, size): free each old slot's payloads (the payload
		// helper is zero-safe), then the slab, then calloc the exact fresh
		// slab (the raw body dropped the old pointer — the second Buffer
		// hole in FOLLOWUP.md).
		status.code += `if (self->data) {\n`;
		status.code += `${E}* _old_slots = ${slots};\n`;
		status.code += `for (int _i = 0; _i < self->cap; _i++) { ${E}_free_payloads(&_old_slots[_i]); }\n`;
		status.code += `free(_old_slots);\n`;
		status.code += `}\n`;
		status.code += `self->cap = size;\n`;
		status.code += `self->data = (unsigned long long)calloc(size, sizeof(${E}));\n`;
		status.code += `return self->cap;\n`;
		return true;
	}

	if (func_name === "destroy") {
		status.code += `if (self->data) {\n`;
		status.code += `${E}* _slots = ${slots};\n`;
		status.code += `for (int _i = 0; _i < self->cap; _i++) { ${E}_free_payloads(&_slots[_i]); }\n`;
		status.code += `free(_slots);\n`;
		status.code += `}\n`;
		status.code += `self->data = 0;\n`;
		status.code += `self->cap = 0;\n`;
		return true;
	}

	return false;
}

/**
 * Emit a specialized C body for a `Buffer<string>` method. Returns true if the
 * body was emitted. `self` is `struct Buffer_string*`, `i` is the index, and
 * `val` is the incoming `char*` (string is 8-byte, passed by value). The
 * signature + opening brace have already been emitted by
 * build_struct_functions.
 */
export function emit_owning_buffer_string_body(func_name: string, status: BuildStatus): boolean {
	if (func_name === "#destroy") func_name = "destroy";
	if (!OWNING_BUFFER_METHODS.has(func_name)) return false;

	if (func_name === "store") {
		// store_T(self, i, val): deep-copy the incoming fat string into the
		// slot so the slot owns an independent heap buffer. The round-trip
		// guard (val.ptr == old slot ptr) keeps the existing copy instead of
		// orphaning it — a load-modify-store round-trip must not strdup over
		// its own alias.
		status.code += `nomen_string* _slots = (nomen_string*)self->data;\n`;
		status.code += `nomen_string _old = _slots[i];\n`;
		status.code += `_slots[i] = (val.ptr && val.ptr != _old.ptr) ? nomen_str_dup(val) : val;\n`;
		return true;
	}

	if (func_name === "replace") {
		// replace_T(self, i, val): free the old slot's heap buffer, then
		// deep-copy the new value. When val aliases the old slot
		// (round-trip), keep it.
		status.code += `nomen_string* _slots = (nomen_string*)self->data;\n`;
		status.code += `nomen_string _old = _slots[i];\n`;
		status.code += `if (val.ptr != _old.ptr) { free(_old.ptr); _slots[i] = val.ptr ? nomen_str_dup(val) : (nomen_string){0,0}; }\n`;
		return true;
	}

	if (func_name === "destroy_at") {
		// destroy_at(self, i): the destroy half of replace, without the
		// copy — free the displaced heap buffer and zero the pair (the
		// in-place store lowering reclaims the displaced value, then
		// CONSTRUCTS the new one into the slot; Map.set_slot_ptr's replace
		// path is the same dance one probe earlier).
		status.code += `nomen_string* _slots = (nomen_string*)self->data;\n`;
		status.code += `free(_slots[i].ptr);\n`;
		status.code += `_slots[i] = (nomen_string){0,0};\n`;
		return true;
	}

	if (func_name === "modify") {
		// modify_T(self, i, f): apply the function to the slot in place —
		// the encoded load→modify→store dance. Free the old slot's heap
		// buffer and take over the returned one, unless the fn handed the
		// slot's own string back (round-trip identity → keep, no free).
		status.code += `nomen_string* _slots = (nomen_string*)self->data;\n`;
		status.code += `nomen_string _old = _slots[i];\n`;
		status.code += `nomen_string _new = ((nomen_string (*)(void *, nomen_string))f->code)(f->env, _old);\n`;
		status.code += `if (_new.ptr != _old.ptr) { free(_old.ptr); _slots[i] = _new; }\n`;
		return true;
	}

	if (func_name === "shift") {
		// shift_T(self, dst, src): mv slot src into slot dst — free dst's
		// heap buffer, take over src's {ptr, len} wholesale, zero src.
		// Exactly one slot owns the string afterwards (Map/Set.remove's
		// backward-shift).
		status.code += `nomen_string* _slots = (nomen_string*)self->data;\n`;
		status.code += `if (dst != src) {\n`;
		status.code += `free(_slots[dst].ptr);\n`;
		status.code += `_slots[dst] = _slots[src];\n`;
		status.code += `_slots[src] = (nomen_string){0,0};\n`;
		status.code += `}\n`;
		return true;
	}

	if (func_name === "alloc") {
		// alloc_T(self, size): free each old slot's heap buffer (zeroed
		// slots free NULL — a no-op), then the slab, then calloc the exact
		// fresh slab (the raw body dropped the old pointer — the second
		// Buffer hole in FOLLOWUP.md).
		status.code += `if (self->data) {\n`;
		status.code += `nomen_string* _old_slots = (nomen_string*)self->data;\n`;
		status.code += `for (int _i = 0; _i < self->cap; _i++) { free(_old_slots[_i].ptr); }\n`;
		status.code += `free(_old_slots);\n`;
		status.code += `}\n`;
		status.code += `self->cap = size;\n`;
		status.code += `self->data = (unsigned long long)calloc(size, sizeof(nomen_string));\n`;
		status.code += `return self->cap;\n`;
		return true;
	}

	if (func_name === "destroy") {
		// #destroy(self): free each slot's heap buffer, then free the slab.
		// Unused/moved slots are zeroed (calloc'd or cleared by move_T), and
		// free(NULL) is a no-op, so iterating cap is safe.
		status.code += `if (self->data) {\n`;
		status.code += `nomen_string* _slots = (nomen_string*)self->data;\n`;
		status.code += `for (int _i = 0; _i < self->cap; _i++) { free(_slots[_i].ptr); }\n`;
		status.code += `free(_slots);\n`;
		status.code += `}\n`;
		status.code += `self->data = 0;\n`;
		status.code += `self->cap = 0;\n`;
		return true;
	}

	return false;
}

/**
 * Emit a specialized C body for a Buffer method whose element type owns heap
 * data. Returns true if the body was emitted (the caller should skip the raw
 * block); false if the raw block should be used as-is.
 *
 * The signature + opening brace have already been emitted by
 * build_struct_functions; this function only emits the body statements.
 */
export function emit_owning_buffer_body(
	func_name: string,
	elem: StructNode,
	status: BuildStatus,
): boolean {
	if (func_name === "#destroy") func_name = "destroy";
	if (!OWNING_BUFFER_METHODS.has(func_name)) return false;

	const Tptr = `struct ${elem.name} *`;
	const Tcast = `(struct ${elem.name} *)`;

	if (func_name === "store") {
		// store_T(self, i, val): shallow-copy the struct into the slot, then
		// strdup each string field so the slot owns an independent copy.
		// `emit_deep_copy_fields`'s round-trip guard (the captured `_old`
		// value) skips the strdup when the slot already owns the exact copy —
		// a load-modify-store round-trip re-store must not orphan its string.
		// Then transfer every owned container/class/enum field: the slot
		// took the source's bytes, so the source's field is zeroed (its own
		// teardown — when it still runs — reclaims nothing).
		// B1 cutover: the donor's plain string fields owned heap copies
		// (uniform-heap contract), and the slot took FRESH strdups — free
		// the donor's originals and zero the fields (the donor is a moved
		// arg: spliced from teardown, or a temp that never had one).
		status.code += `${Tptr}_slots = ${Tcast}(unsigned long long)self->data;\n`;
		// Only the string-field guards read `_old`: an element without plain
		// string fields leaves it unread (`unused`: no -Wunused-variable).
		status.code += `struct ${elem.name} _old __attribute__((unused)) = _slots[i];\n`;
		// Residual Buffer hole (FOLLOWUP.md): reclaim the displaced slot
		// value's owned POINTER state (containers, boxes, classes, closures,
		// enum payloads) before the overwrite — guarded per leaf on pointer
		// identity against the incoming value, so the aliased round-trip
		// keeps the slot's own state. The plain string fields are handled by
		// emit_deep_copy_fields' displaced-old free below.
		emit_reclaim_displaced_owned(elem, "_slots[i]", "val", status);
		status.code += `_slots[i] = (*val);\n`;
		emit_deep_copy_fields(elem, "_slots[i]", "val", status, "_old");
		emit_transfer_owning_fields(elem, "val", status);
		emit_reclaim_donor_strings(elem, "val", status, "_old");
		return true;
	}

	if (func_name === "load") {
		// load_T(self, i): the caller's scope-exit destroy ALWAYS reclaims a
		// struct local's container fields, so the returned copy must own
		// independent containers — a shallow return would double-free the
		// slot's buffer at the caller's teardown. B1 cutover: an OWNING
		// element's string fields are freed unconditionally at that teardown
		// too, so they are strdup'd as well (emit_load_deep_copy_fields) —
		// the loaded copy owns independent bytes, the slot keeps its own.
		status.code += `struct ${elem.name} _loaded = ((struct ${elem.name} *)(unsigned long long)self->data)[i];\n`;
		emit_load_deep_copy_fields(elem, "_loaded", status);
		status.code += `return _loaded;\n`;
		return true;
	}

	if (func_name === "alloc") {
		// alloc_T(self, size): reclaim the OLD slab first — per-element
		// destroy (guarded on the constructed stamp: grown-but-unwritten and
		// moved-out slots are zeroed) then the slab itself. The raw body
		// dropped the old pointer, leaking every live element's owned state
		// plus the slab (the second Buffer hole in FOLLOWUP.md). Exact-cap
		// semantics preserved: the fresh slab is calloc'd at exactly `size`.
		status.code += `if (self->data) {\n`;
		status.code += `${Tptr}_old_slots = ${Tcast}(unsigned long long)self->data;\n`;
		status.code += `for (int _i = 0; _i < self->cap; _i++) { if (_old_slots[_i]._vt) { ${element_drop(elem, status)}(&_old_slots[_i]); } }\n`;
		status.code += `free(_old_slots);\n`;
		status.code += `}\n`;
		status.code += `self->cap = size;\n`;
		status.code += `self->data = (unsigned long long)calloc(size, sizeof(struct ${elem.name}));\n`;
		status.code += `return self->cap;\n`;
		return true;
	}

	if (func_name === "modify") {
		// modify_T(self, i, f): apply the function to the slot in place.
		// Per mv field, free the slot's displaced copy and take over the
		// fn's returned pointer — unless the fn handed the slot's own copy
		// back (round-trip identity → keep, no free, no re-copy). Scalar and
		// non-mv struct fields are plain-copied from the returned value.
		// The fn's returned mv fields must be fresh, null, or identical
		// to the corresponding input fields (no cross-field aliasing) — the
		// same contract `store_T`'s round-trip guard assumes for the dance.
		status.code += `${Tptr}_slots = ${Tcast}(unsigned long long)self->data;\n`;
		status.code += `struct ${elem.name} _old = _slots[i];\n`;
		status.code += `struct ${elem.name} _new = ((struct ${elem.name} (*)(void *, struct ${elem.name} *))f->code)(f->env, &_old);\n`;
		// NOTE: the displaced-owned reclaim pass (store_T's) is deliberately
		// NOT used here. The fn receives a BYTE COPY of the slot whose
		// container words alias the slot's slabs; an in-place mutation
		// through the copy (`h.items.push(x)` → grow → realloc) leaves the
		// slot's data pointer dangling-but-different from the returned value
		// — indistinguishable from an intact non-aliased slab, so the
		// identity guard would free an already-realloc-released block. See
		// FOLLOWUP.md "modify_T displaced containers".
		emit_take_over_fields(elem, "_slots[i]", "_new", "_old", status);
		return true;
	}

	if (func_name === "replace") {
		// replace_T(self, i, val): destroy the old slot value (it owned
		// heap memory) — guarded on the constructed stamp (`_vt`), since
		// the slot may be empty (grown-but-unwritten, or emptied by
		// mv/pop) — then shallow-copy + strdup the new value, and
		// transfer the new value's owned container fields (zeroed at the
		// source — the slot took its bytes). B1 cutover: the donor's string
		// originals are reclaimed too (see store_T).
		status.code += `${Tptr}_slots = ${Tcast}(unsigned long long)self->data;\n`;
		status.code += `if (_slots[i]._vt) { ${element_drop(elem, status)}(&_slots[i]); }\n`;
		status.code += `_slots[i] = (*val);\n`;
		emit_deep_copy_fields(elem, "_slots[i]", "val", status);
		emit_transfer_owning_fields(elem, "val", status);
		emit_reclaim_donor_strings(elem, "val", status);
		return true;
	}

	if (func_name === "destroy_at") {
		// destroy_at(self, i): the destroy half of replace, without the
		// copy — reclaim the displaced slot value's owned state (guarded on
		// the `_vt` constructed stamp: grown-but-unwritten and moved-out
		// slots are zeroed) and clear the stamp. The in-place store lowering
		// reclaims the displaced value, then CONSTRUCTS the new one straight
		// into the slot; Map.set_slot_ptr's replace path is the same dance
		// one probe earlier.
		status.code += `${Tptr}_slots = ${Tcast}(unsigned long long)self->data;\n`;
		status.code += `if (_slots[i]._vt) { ${element_drop(elem, status)}(&_slots[i]); _slots[i]._vt = 0; }\n`;
		return true;
	}

	if (func_name === "shift") {
		// shift_T(self, dst, src): mv slot src into slot dst — destroy dst's
		// old value (constructed-stamp guarded: dst may be an empty slot), take
		// over src's bytes wholesale (no deep copy: the moved struct's owned
		// pointers transfer), and zero src. Exactly one slot owns each heap
		// pointer afterwards.
		status.code += `${Tptr}_slots = ${Tcast}(unsigned long long)self->data;\n`;
		status.code += `if (dst != src) {\n`;
		status.code += `if (_slots[dst]._vt) { ${element_drop(elem, status)}(&_slots[dst]); }\n`;
		status.code += `_slots[dst] = _slots[src];\n`;
		status.code += `memset((void*)&_slots[src], 0, sizeof(struct ${elem.name}));\n`;
		status.code += `}\n`;
		return true;
	}

	if (func_name === "destroy") {
		// #destroy(self): per-element T_destroy — guarded on the slot's
		// constructed stamp so a user `#destroy` body never fires on the
		// zeroed (unconstructed / moved-out) tail slots — then free the slab.
		status.code += `if (self->data) {\n`;
		status.code += `${Tptr}_slots = ${Tcast}(unsigned long long)self->data;\n`;
		status.code += `for (int _i = 0; _i < self->cap; _i++) {\n`;
		status.code += `if (_slots[_i]._vt) {\n`;
		status.code += `${element_drop(elem, status)}(&_slots[_i]);\n`;
		status.code += `}\n`;
		status.code += `}\n`;
		status.code += `free(_slots);\n`;
		status.code += `}\n`;
		status.code += `self->data = 0;\n`;
		status.code += `self->cap = 0;\n`;
		return true;
	}

	return false;
}

/**
 * The container monos whose `<T>_destroy` reclaims the whole container
 * (slab + per-element owned state): the core value-slot containers. A user
 * mv struct must NOT take this path (its destroy would free its string
 * fields too — the string machinery owns those) — such fields recurse.
 */
const CONTAINER_MONO_PREFIXES = ["Buffer_", "List_", "Map_", "Set_", "Array_"];

let c_disp_closure_counter = 0;

function is_container_mono_name(name: string): boolean {
	return CONTAINER_MONO_PREFIXES.some((p) => name.startsWith(p));
}

/**
 * Member paths (relative to the container struct start) of every owned slab
 * pointer inside a container mono: the `data` words of the Buffer-shaped
 * structs reachable through nested struct fields (`Buffer` → `.data`,
 * `List` → `.items.data`, `Map` → `.keys.data` / `.values.data` / …). The
 * store_T displaced-reclaim guard compares ALL of them: the incoming value
 * aliases the displaced container only when every slab pointer is shared
 * (a byte-copy round-trip); any differing pointer means the displaced
 * container's slabs are exclusively owned and can be reclaimed.
 */
function container_data_paths(struct: StructNode, status: BuildStatus, prefix = ""): string[] {
	const paths: string[] = [];
	for (const field of struct.fields) {
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		if (field.type.name === "string" && !field.type.is_array) continue;
		if (field.name === "data") {
			paths.push(`${prefix}.${field.name}`);
			continue;
		}
		const fs = resolve_struct_type(field.type, status);
		if (fs && !fs.is_class && is_container_mono_name(fs.name)) {
			paths.push(...container_data_paths(fs, status, `${prefix}.${field.name}`));
		}
	}
	return paths;
}

/**
 * Reclaim the DISPLACED slot value's owned pointer state on a store onto an
 * occupied slot — the residual Buffer hole (FOLLOWUP.md): store_T's
 * fresh-slot contract leaked every owned field of the previous occupant
 * except the plain string fields the B1 displaced-old reclaim already
 * handles. Runs BEFORE the slot overwrite (the guard reads both the slot's
 * and the incoming value's identity pointers live), per owned leaf:
 *
 *  - container fields: `<T>_destroy` in place when NO slab pointer aliases
 *    the incoming value's (a byte-copy round-trip keeps the slot's own);
 *  - Box / class fields: destroy + free the displaced wrapper when the
 *    incoming pointer differs;
 *  - func fields: the free-if-owned arm when the descriptor differs;
 *  - enum-with-data fields: `<E>_free_payloads` when the tag differs, or
 *    the same case's payload pointers all differ;
 *  - nested mv struct fields: recurse (their strings stay out — the string
 *    machinery owns them).
 */
function emit_reclaim_displaced_owned(
	elem: StructNode,
	slot_path: string,
	val_path: string,
	status: BuildStatus,
): void {
	for (const field of elem.fields) {
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		if (field.type.name === "string" && !field.type.is_array) continue;
		const slot_f = `${slot_path}.${field.name}`;
		// `val` is a pointer at the top level (`val->field`); nested hops are
		// values (`.`) — the same convention emit_transfer_owning_fields uses.
		const val_f = `${val_path}${arrow(val_path)}${field.name}`;
		const box_mono = box_field_mono(field.type, status);
		if (box_mono) {
			status.code += `if (${slot_f} && ${slot_f} != ${val_f}) { ${box_mono.name}_destroy(${slot_f}); free(${slot_f}); }\n`;
			continue;
		}
		const fs = resolve_struct_type(field.type, status);
		if (fs?.is_class) {
			status.code += `if (${slot_f} && ${slot_f} != ${val_f}) { ${fs.name}_destroy(${slot_f}); free(${slot_f}); }\n`;
			continue;
		}
		if (field.type.name === "func") {
			const c = `_disp_closure_${c_disp_closure_counter++}`;
			status.code += `if (${slot_f} && ${slot_f} != ${val_f}) {\n`;
			status.code += `struct nomen_closure *${c} = (struct nomen_closure *)${slot_f};\n`;
			status.code += `if (${c}->owned) { if (${c}->destroy_env) ${c}->destroy_env(${c}->env); free(${c}->env); free(${c}); }\n`;
			status.code += `}\n`;
			continue;
		}
		const field_enum = field.type.is_array
			? undefined
			: status.enums.find((e) => e.name === field.type.name && e.has_associated_data);
		if (field_enum) {
			emit_displaced_enum_reclaim(field_enum, slot_f, val_f, status);
			continue;
		}
		if (fs && !fs.is_class) {
			if (is_container_mono_name(fs.name)) {
				const data_paths = container_data_paths(fs, status);
				if (!data_paths.length) continue;
				// A fresh (zeroed) slot owns nothing — the first slab pointer
				// doubles as the emptiness check, sparing the destroy call on
				// the fresh-store hot path.
				const guard = [
					`${slot_f}${data_paths[0]}`,
					...data_paths.map((p) => `${slot_f}${p} != ${val_f}${p}`),
				].join(" && ");
				status.code += `if (${guard}) { ${fs.name}_destroy(&${slot_f}); }\n`;
			} else if (struct_needs_destroy(fs, status) || has_string_fields(fs, status)) {
				emit_reclaim_displaced_owned(fs, slot_f, val_f, status);
			}
		}
	}
}

/**
 * The enum-with-data arm of the displaced reclaim: the payload compare must
 * be tag-scoped (payloads of different cases never alias — distinct
 * allocations), so per owning case: a differing tag reclaims outright; the
 * same tag reclaims only when every payload pointer differs (the round-trip
 * identity keeps the slot's payloads).
 */
function emit_displaced_enum_reclaim(
	elem: EnumNode,
	slot_f: string,
	val_f: string,
	status: BuildStatus,
): void {
	const owning_cases = elem.cases.filter((c) =>
		c.params.some((p) => p.type.name === "string" || payload_is_reference(p.type, status)),
	);
	if (!owning_cases.length) return;
	const reclaim = `${elem.name}_free_payloads(&${slot_f});`;
	const guards = owning_cases.map((c) => {
		const compares = c.params
			.filter((p) => p.type.name === "string" || payload_is_reference(p.type, status))
			.map((p) => {
				const slot_p = `${slot_f}._data._${c.name}.${p.name}`;
				const val_p = `${val_f}._data._${c.name}.${p.name}`;
				return p.type.name === "string" ? `${slot_p}.ptr != ${val_p}.ptr` : `${slot_p} != ${val_p}`;
			});
		return `else if (${slot_f}.tag == ${elem.name}_${c.name}) { if (${compares.join(" && ")}) { ${reclaim} } }`;
	});
	status.code += `if (${slot_f}.tag != ${val_f}.tag) { ${reclaim} }\n`;
	status.code += `${guards.join(" ")}\n`;
}

/** The C-side payload reference check (mirrors the enum reclaim's shape). */
function payload_is_reference(type: { name: string }, status: BuildStatus): boolean {
	return (
		status.structs.some((s) => s.name === type.name && s.is_class) ||
		status.traits.some((t) => t.name === type.name)
	);
}

/**
 * For each DIRECT string field on the element struct, overwrite the
 * shallow-copied pointer in `dst` with a fresh strdup of `src`'s field. This
 * breaks the pointer aliasing between the source and the slot so each can be
 * destroyed independently. Nested value struct fields are NOT walked: their
 * string fields stay aliased (the pre-existing convention — a spliced
 * `mv` donor has no teardown, so the slot is the sole owner), and their
 * container leaves are transferred by `emit_transfer_owning_fields`.
 *
 * `old_expr` (optional) is the slot's PRE-copy value expression. When the
 * source field pointer equals the old slot field pointer, the slot already
 * owns that exact copy — a load-modify-store round-trip (`var n =
 * load_T(i); n.f = x; store_T(i, n)`, where `n` aliases the slot's string) —
 * so the strdup is skipped and the slot keeps its existing copy instead of
 * orphaning it. A NULL source field stays NULL (JsonTree's "no text"
 * sentinel) — strdup(NULL) would crash.
 */
function emit_deep_copy_fields(
	elem: StructNode,
	dst: string,
	src: string,
	status: BuildStatus,
	old_expr?: string,
): void {
	for (const field of string_slot_fields(elem)) {
		if (field.type.is_ref) continue;
		// A `view T` field owns nothing — the memcpy'd byte copy IS the value
		// (a non-mv pair); no strdup, no destroy.
		if (field.type.is_view) continue;
		if (field.type.name === "string" && !field.type.is_array) {
			const src_field = `${src}${arrow(src)}${field.name}`;
			if (old_expr) {
				status.code += `${dst}.${field.name} = (${src_field}.ptr && ${src_field}.ptr != ${old_expr}.${field.name}.ptr) ? nomen_str_dup(${src_field}) : ${src_field};\n`;
				// STRUCT_PLAN_3 B1 cutover: when the pointers differ, the
				// slot's displaced old value is orphaned — free it. Every
				// writer of a slot text is heap-tracked now (the ctor seed
				// strdup, a previous store's strdup, and unsafe writes through
				// foreign_malloc), so the free is always valid; pre-B1 slots
				// could hold raw rodata borrows, which is why the old pointer
				// was left alone. Mirrors the aarch64 store_T's displaced-old
				// reclaim. The free follows the audit-routing convention (the
				// audit wrapper only exists when the runtime is linked).
				const free_fn = status.audit ? "nomen_free_wrap" : "free";
				status.code += `if (${src_field}.ptr && ${src_field}.ptr != ${old_expr}.${field.name}.ptr && ${old_expr}.${field.name}.ptr) { ${free_fn}(${old_expr}.${field.name}.ptr); }\n`;
			} else {
				status.code += `${dst}.${field.name} = ${src_field}.ptr ? nomen_str_dup(${src_field}) : ${src_field};\n`;
			}
		}
	}
}

/**
 * The element's fields with each owned fixed `string[N]` field spread into
 * N plain string fields named `names[0]` … `names[N-1]` (a valid C path), so
 * the per-string-field arms copy, reclaim and take over every element. A
 * whole-array `a.names = b.names` would not even compile.
 */
function string_slot_fields(elem: StructNode): StructNode["fields"] {
	return elem.fields.flatMap((field) => {
		const length = owned_fixed_string_array_length(elem, field.type);
		if (length === 0) return [field];
		return Array.from({ length }, (_, i) =>
			Object.assign(Object.create(Object.getPrototypeOf(field)), field, {
				name: `${field.name}[${i}]`,
				type: new Type("string"),
			}),
		);
	});
}

/** A struct value uses `.`; a struct pointer uses `->`. `val` is a pointer. */
function arrow(src: string): string {
	return src === "val" ? "->" : ".";
}

/**
 * B1 cutover: reclaim the DONOR's plain string fields after a mv
 * store_T/replace_T. The slot took fresh strdups of `val`'s fields, and the
 * donor is a moved argument (spliced from teardown, or a construction temp
 * that never had one) — its uniformly-heap originals would otherwise be
 * abandoned. `view`/`ref`/array fields are borrows and stay untouched.
 * `old_expr` (store_T) guards the round-trip identity: a donor field that
 * IS the slot's own copy stays owned by the slot — freeing it would kill
 * the slot's bytes.
 */
function emit_reclaim_donor_strings(
	elem: StructNode,
	val: string,
	status: BuildStatus,
	old_expr?: string,
): void {
	if (!owns_strings_uniformly(elem)) return;
	for (const field of string_slot_fields(elem)) {
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		if (field.type.name !== "string") continue;
		const f = `${val}${arrow(val)}${field.name}`;
		if (old_expr) {
			status.code += `if (${f}.ptr != ${old_expr}.${field.name}.ptr) {\n`;
			status.code += `free(${f}.ptr);\n`;
			status.code += `${f} = (nomen_string){0, 0};\n`;
			status.code += `}\n`;
		} else {
			status.code += `free(${f}.ptr);\n`;
			status.code += `${f} = (nomen_string){0, 0};\n`;
		}
	}
}

/**
 * modify_T's field pass: for each field of the element struct, mv the
 * function's returned value into the slot, reclaiming the displaced heap
 * copy. String fields compare pointer identity against the slot's pre-call
 * value (`old`): equal means the fn handed the slot's own copy back (the
 * load→modify→store round-trip) — keep it, freeing nothing; different means
 * the slot's copy was displaced — free it, take over the returned pointer
 * (no strdup: with no closures, a lambda's return is fresh heap, a
 * boundary-normalized literal, or derived from its input, so the returned
 * pointer is either uniquely owned or the identity case). Nested mv
 * struct fields recurse; every other field is a plain copy.
 */
function emit_take_over_fields(
	elem: StructNode,
	dst: string,
	src_new: string,
	src_old: string,
	status: BuildStatus,
): void {
	for (const field of string_slot_fields(elem)) {
		if (field.type.is_ref) continue;
		if (field.type.is_view) {
			status.code += `${dst}.${field.name} = ${src_new}.${field.name};\n`;
			continue;
		}
		if (field.type.name === "string" && !field.type.is_array) {
			status.code += `if (${src_new}.${field.name}.ptr != ${src_old}.${field.name}.ptr) {\n`;
			status.code += `free(${src_old}.${field.name}.ptr);\n`;
			status.code += `${dst}.${field.name} = ${src_new}.${field.name};\n`;
			status.code += `}\n`;
		} else if (field.type.name && !field.type.is_array) {
			const field_struct = status.structs.find(
				(s) => s.name === field.type.name && !s.is_simple_type && !s.is_generic,
			);
			if (field_struct && !field_struct.is_class && struct_needs_destroy(field_struct, status)) {
				emit_take_over_fields(
					field_struct,
					`${dst}.${field.name}`,
					`${src_new}.${field.name}`,
					`${src_old}.${field.name}`,
					status,
				);
			} else {
				status.code += `${dst}.${field.name} = ${src_new}.${field.name};\n`;
			}
		} else {
			status.code += `${dst}.${field.name} = ${src_new}.${field.name};\n`;
		}
	}
}

/**
 * modify_T for a Buffer whose element is a TRIVIALLY-copyable value struct
 * (no mv fields — the mv case is handled by emit_owning_buffer_body).
 * The generic raw body assumes a scalar ABI; a struct element passes the slot
 * by pointer and returns the replacement by value, so the build emits this
 * instead. Returns true if the body was emitted.
 */
export function emit_trivial_struct_modify_T(node: StructNode, status: BuildStatus): boolean {
	const elem_name = node.name.substring("Buffer_".length);
	const elem = status.structs.find(
		(s) => s.name === elem_name && !s.is_simple_type && !s.is_generic,
	);
	if (!elem || elem.is_class || elem.is_generic) return false;
	if (has_owning_fields(elem, status)) return false;
	status.code += `struct ${elem.name}* _slots = (struct ${elem.name}*)(unsigned long long)self->data;\n`;
	status.code += `_slots[i] = ((struct ${elem.name} (*)(void *, struct ${elem.name} *))f->code)(f->env, &_slots[i]);\n`;
	return true;
}

/** The symbol that destroys a whole element: `<T>_drop` when the struct has a
 *  user `#destroy` (`<T>_destroy` is then that body alone, without freeing
 *  the fields), else `<T>_destroy`. */
function element_drop(elem: StructNode, status: BuildStatus): string {
	return needs_full_drop(elem, status) ? `${elem.name}_drop` : `${elem.name}_destroy`;
}
