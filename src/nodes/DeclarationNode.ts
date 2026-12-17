import BaseNode from "./BaseNode.ts";
import ParameterNode from "./ParameterNode.ts";
import Type from "./Type.ts";

export default class DeclarationNode extends BaseNode {
	/**
	 * For a func-typed local: whether it is ever given a closure it owns (a
	 * call result, a capturing lambda, a moved closure) and whether it is
	 * ever given one it only borrows (another binding's, such as a
	 * parameter's). Set by the checker across the declaration and every
	 * assignment; a local that owns and never borrows frees what it holds.
	 */
	closure_owner?: boolean;
	closure_borrower?: boolean;
	/**
	 * Whether the local is given a new closure after its closure was (maybe)
	 * moved out. The move may be conditional and the new store may sit in a
	 * nested block or loop, so ownership is tracked by the runtime flag.
	 */
	closure_reinit?: boolean;
	/**
	 * A capture-free lambda bound to a `var` the function reassigns: it is a
	 * func value (a descriptor local), not the direct function a capture-free
	 * declaration-lambda otherwise becomes.
	 */
	lambda_is_value?: boolean;
	/** Whether the first value is one the local owns. */
	closure_init_owned?: boolean;
	/**
	 * Build-time: on a scope-exit registration of a func local that both
	 * owns and borrows, the runtime flag saying whether it owns what it
	 * holds now (a C variable, or the aarch64 frame-slot name).
	 */
	closure_owned_flag?: string;
	/** An unwrapped payload binding: what still owns the payload (StackValue.case_binding_of). */
	case_binding_of?: string;
	visibility: "pub" | "private" | "internal";
	declaration: "const" | "var" | "mv" | "view" | "ref";
	/**
	 * Source offset and exact spelling of the declaration keyword (`var`,
	 * `const`, `mv`, `view`, `ref`, `readonly`), recorded after any visibility
	 * prefix. Editor quick fixes ("consider using const") replace exactly this
	 * token.
	 */
	keyword_start?: number;
	keyword_text?: string;
	/**
	 * True for a `readonly` field: readable per its visibility, but assignable
	 * only from within the declaring struct/class's own methods (including its
	 * `extend`s and monomorphized clones). Stored as `declaration: "var"` so
	 * every storage/codegen path treats it identically to a plain field; only
	 * the write check in check_assignment_node consults this flag.
	 */
	is_readonly?: boolean;
	/**
	 * True for a declaration written with the `view` keyword (`view T x`).
	 * The checker normalizes `declaration` to `"const"` for view bindings, so
	 * this preserves the original keyword — a `view` field is a re-pointable
	 * view, not an immutable `const` field.
	 */
	is_view_keyword?: boolean;
	/**
	 * True for an object-alias binding written with the `ref` keyword
	 * (`ref T x = y`, STRUCT_PLAN_3 Phase A). The checker normalizes
	 * `declaration` to `"const"` (a ref binding is not reassignable), so this
	 * preserves the original keyword while the alias semantics ride on
	 * `class_alias_of`. Reference types only (classes).
	 */
	is_ref_binding?: boolean;
	/**
	 * True for a field declared in a TRAIT body (check_trait_node stamps it).
	 * The ownership-spelling rules key on it: the field's `mv` is the slot's
	 * declaration, never a transfer marker, so the fresh-initializer rule
	 * must exempt it.
	 */
	is_trait_field?: boolean;
	name: string;
	type: Type;
	/** An opaque token for this declaration, set by the checker and shared by
	 *  every reference to it (ValueNode.decl_key). */
	decl_key?: object;
	value?: BaseNode;
	constraint?: BaseNode;
	name_start?: number;
	/**
	 * A comptime name splice — `var int #{field.name}` inside a struct-scope
	 * `#for` arm (the stage-3 member generation). Holds the dotted binding
	 * path as written (`field.name`); the expansion resolves it through the
	 * binding's comptime members and writes the folded string into `name`.
	 * Empty `name` + set `comptime_name` is the parse-time shape; a
	 * declaration outside an expansion never carries one.
	 */
	comptime_name?: string;
	type_start?: number;
	/** True when this top-level declaration is in the appended System library
	 * source. Set by stamp_file_namespaces (parse.ts); used to route root-scope globals
	 * (e.g. `const MAX_DIM`) to the correct TU in the System-lib split. */
	is_library?: boolean;
	/**
	 * In-place push, donor form: this binding's initializer constructs
	 * directly into the named container's fresh slot (NRVO-to-slot) because
	 * the immediately following statement is `items.push(mv <name>)` and
	 * this binding has no other use — the binding itself never materializes
	 * (no storage, no scope-exit free; the push is just the length bump).
	 * `container` is the generic container name (`List`/`StableList`) — the
	 * mono is `${container}_${elem}` at build time. `receiver_field_path`
	 * carries the field-path tranche (`self.<field>...` / local roots): the
	 * backends re-derive the receiver's address from the root name plus the
	 * hops. Stamped by check_function_call; the push carries the mirror
	 * stamp (`AccessFunctionCallNode.in_place_donor_name`).
	 */
	in_place_push_slot?: {
		receiver: string;
		container: string;
		receiver_field_path?: string[];
	};
	/**
	 * Return-side NRVO: this binding is the sole escape of a
	 * value-struct-returning function (every direct return is bare
	 * `return <name>`, and the name is read nowhere else), so it constructs
	 * directly in the caller's sret buffer — aarch64: the incoming x8
	 * destination; C: the function's `_return_val` slot — and the returns
	 * copy nothing. The binding never materializes. Stamped by
	 * check_function_node's post-body pass; the returns carry the mirror
	 * stamp (`ReturnNode.nrvo_elided`).
	 */
	nrvo_sret?: boolean;
	/**
	 * BASE↔CASE enum conversion (PERF_PLAN item 13(3)) — the declaration
	 * mirror of AssignmentNode.enum_case_conversion: the initializer's type
	 * is the case mono and the declared type is its parent enum
	 * (`case_to_base`), or the reverse (`base_to_case` — runtime tag check,
	 * panic on variant mismatch). The backends emit a temp + prefix copy +
	 * move-zero of the source.
	 */
	enum_case_conversion?: { direction: "case_to_base" | "base_to_case" };
	func_params?: ParameterNode[];
	func_return_type?: Type;
	scope?: BaseNode;
	/** Optional swap replacement for `var X b = mv obj.field swap <expr>`: the
	 *  expression stored back into the moved-out field to revalidate it. */
	swap?: BaseNode;
	/** True for the synthesized loop-iterator binding (`var <item> = arr.at(i)`)
	 *  the for-of desugaring prepends to the loop body. It is rebound every
	 *  iteration by the loop, not by user code, so the `var`-never-changed
	 *  warning must not fire for it. */
	is_loop_iterator?: boolean;
	/** True for the `for ref x of xs` item over a List/StableList: the
	 *  element borrow the desugaring binds is writable (writes land in the
	 *  slot), where the plain `for x of xs` borrow is read-only. */
	writable_loop_borrow?: boolean;
	/** Set by the build's mv-on-last-use pass (STRING_PLAN tranche 4, see
	 *  check/utils/last_use.ts) when this declare is `var u = t` with t an
	 *  owned string local proven never read or written again: the backends
	 *  transfer the pair and the ownership mark instead of strdup'ing a copy.
	 *  Consumers must also honor the live kill-switch. */
	last_use_move?: boolean;
	/** True for a hoisted call-argument temp (`_param_N`) whose initializer is
	 *  an array literal but whose callee parameter is a heap `Array<T>` (the
	 *  monomorphized `Array_<T>` struct exists). The temp must be materialised
	 *  as a heap `Array_<T>` buffer (not a stack array) so the promoted
	 *  `struct Array_<T>*` parameter's `.length`/`.at`/`.set`/iteration see the
	 *  struct layout. Set at check time by check_function_call; consumed by the
	 *  build backends' declaration emitters. */
	is_heap_array_literal?: boolean;
	/** A local `const Array<T> t = [...]` of integer, bool or char constants
	 *  whose every use only reads it (check/utils/static_array_literals.ts):
	 *  the backends lay it out once as static data in the heap-array layout
	 *  (length word, then elements) instead of allocating it per call, and
	 *  never free it. */
	is_static_array_literal?: boolean;
	/** True for a hoisted nested-array inner temp (`_param_N`) whose heap
	 *  buffer is OWNED BY THE OUTER ARRAY it feeds: its scope-exit free is
	 *  skipped (the outer array frees each inner buffer instead), so the
	 *  transfer doesn't double-free. Set at check time by the nested-array
	 *  literal checking; consumed by both backends' auto-free. */
	transferred_to_outer?: boolean;
	/** An owning binding initialized by an element read of a `mv` struct
	 *  (`const s = a.at(0)`): the read is a bitwise image of the slot, so the
	 *  builds replace it with the struct's `copy()` (element_read_copy.ts). */
	copy_on_bind?: boolean;
	/** True for a heap `Array<T>` local or hoisted temp whose buffer moved
	 *  into a new owner (an owning struct's auto-init field). Only its
	 *  scope-exit free is skipped — unlike `transferred_to_outer`, the
	 *  declaration still lowers as a heap array. */
	moved_to_owner?: boolean;
	/** True for a root `const string[] = [...]` declaration: Mach-O arm64
	 *  forbids pointer relocations in data sections, so the file-scope data
	 *  emission lays out only the length word + zeroed element space, and the
	 *  declaration is collected into main's prologue to store the rodata
	 *  label addresses at runtime. Set by the aarch64 build_block_node root
	 *  scan; consumed by build_declaration_node's rebuild inside main. */
	global_runtime_init?: boolean;
	/** True for a root-scope `var` declaration collected into main's prologue
	 *  (module-init statement): its INITIALIZER runs inside main, but its
	 *  STORAGE is a module-scope data symbol — other functions reference it
	 *  by symbol, so a main frame slot would leave them undefined at link
	 *  time. Set by the aarch64 build_block_node root scan; consumed by
	 *  build_declaration_node's storage decision. */
	is_module_init?: boolean;
	/** True for a hoisted call-argument temp (`_param_N`) that is a heap COPY
	 *  of a stack-array local, bound to a heap `Array<T>` param (non-`ref`).
	 *  `value` is the source ValueNode; the temp is materialised as a heap
	 *  `Array_<T>` buffer whose elements are copied from the source's inline
	 *  storage at build time. Set at check time by check_function_call;
	 *  consumed by the build backends' declaration emitters. */
	is_heap_array_copy?: boolean;
	/** An `is_heap_array_literal` / `is_heap_array_copy` call-argument temp
	 *  whose buffer (the `Array_<T>` header plus its elements) lives in the
	 *  caller's frame instead of a `malloc`: the argument is borrowed (not
	 *  `mv`, not `ref`), so it can't outlive the call. The elements' own frees
	 *  still run at scope exit; only the buffer's free is skipped. Set at
	 *  check time by check_function_call (stack_array_arg); consumed by both
	 *  backends' declaration emitters and auto-free. */
	stack_buffer?: boolean;
	/** Trait name for a trait-typed local whose concrete storage is a class
	 *  instance (`var Speaker s = Dog()`): the C backend reclaims it at scope
	 *  exit / reassignment through the `<Trait>_destroy` vtable shim. Carried
	 *  on THIS declaration rather than a body-global name map so a same-named
	 *  variable in a sibling or shadowing scope can never inherit the binding
	 *  (a stale name-keyed entry emitted `<Trait>_destroy(v)` for int/string
	 *  elements — invalid C). Set at build time by the C declaration builder;
	 *  consumed by build_auto_free and the reassignment path. */
	trait_class_trait?: string;
	/** C backend: the lvalue the scope-exit `<Trait>_destroy` + free reads
	 *  instead of this declaration's own name — a trait array literal's
	 *  element box is reclaimed through its array SLOT (`shapes[0]`), so a
	 *  `.set` that replaced the slot's handle frees the current one. */
	trait_slot_lvalue?: string;
	/** Concrete struct name for a trait-typed local whose slot holds INLINE
	 *  value-struct storage (`var Rule r = HeadingV()`): copies of the slot
	 *  (`var Rule r2 = r`) must declare the SAME concrete struct — the trait
	 *  typedef is an empty struct and cannot hold the value. Carried on THIS
	 *  declaration (scope-correct, same rationale as trait_class_trait). Set
	 *  at build time by the C declaration builder; consumed when building
	 *  another declaration initialized from this variable. */
	trait_concrete_struct?: string;
	/** True for a hoisted field-override temp (`_fov_N`) whose `string`
	 *  initializer is a borrow the temp must OWN: the base of the literal
	 *  lands (and may displace/free the source field) before the override
	 *  assignment runs, so an alias would dangle. Both backends' declaration
	 *  paths strdup the initializer and free the temp's copy at scope exit.
	 *  Set at build time by hoist_field_overrides. */
	force_owned_string?: boolean;
	/** C backend: a destructured `string` binding off a tuple-LITERAL temp
	 *  whose element owns no heap (a literal, a borrowed local) — the
	 *  binding is a view and is not freed at scope exit. Without it the
	 *  free hinged on the shared tuple struct's field `is_static`, which
	 *  depends on which function's tuple first created the struct. */
	c_string_view_binding?: boolean;
	/** True for an OWNED value-struct PARAMETER whose string fields the
	 *  callee frees at scope exit: the field accesses (and the record-free
	 *  emitted by free_scoped_declarations) go through the param POINTER
	 *  (`p->field`) instead of value syntax (`p.field`). Set at build time
	 *  when the function builder seeds pass-by-value struct params. */
	string_fields_via_pointer?: boolean;
	/** True alongside string_fields_via_pointer when the caller materialized
	 *  a heap shell for the argument (pass-by-value): the callee frees the
	 *  shell itself at scope exit (`free(p)`) after freeing the fields. */
	owned_heap_shell?: boolean;
	/** True for a `mv` param of a mv VALUE-struct type: the caller
	 *  passed its storage by address, so the callee owns the CONTENTS but not
	 *  the storage. free_scoped_declarations destroys the fields' owned
	 *  resources at `(*param)` at scope exit — never a free. Set at build
	 *  time by the C function/method builders; consumed by
	 *  free_scoped_declarations. */
	moved_value_struct_param?: boolean;
	/** The `self` of a finisher (`final func`): its teardown frees the fields
	 *  but skips the type's user `#destroy` — the finisher replaced it. */
	skip_user_destroy?: boolean;
	/** C: the runtime moved flag this owning mv value-struct local was
	 *  declared with (also in c_mv_owns_flags, which is keyed by name). */
	c_mv_owns_flag?: string;
	/** True for a `mv ...T` param of owning VALUE-struct elements: the
	 *  caller packed the moved values into a temporary array, so the callee
	 *  owns every element's contents. free_scoped_declarations destroys each
	 *  `name[i]` (i < `_name_len`) at scope exit — never a free. */
	moved_variadic_param?: boolean;
	constructor(
		start: number,
		visibility: "pub" | "private" | "internal",
		declaration: "const" | "var" | "mv" | "view" | "ref",
		name: string,
		type?: Type,
		value?: BaseNode,
	) {
		super("declare", start);
		this.visibility = visibility;
		this.declaration = declaration;
		this.name = name;
		this.type = type || new Type("");
		this.value = value;
	}
}

/** A func local that frees the closure it holds (on reassignment, at scope exit). */
export function owns_its_closures(decl: DeclarationNode | undefined): boolean {
	return !!decl?.closure_owner && !decl.closure_borrower;
}

/**
 * A func local that holds owned closures at some points and borrowed ones at
 * others, or that is given a new closure after a move out: which it holds is
 * only known at run time, so it carries a flag. A move out clears the flag.
 */
export function closure_needs_flag(decl: DeclarationNode | undefined): boolean {
	return !!decl?.closure_owner && (!!decl.closure_borrower || !!decl.closure_reinit);
}
