import BaseNode from "./BaseNode.ts";
import type FunctionNode from "./FunctionNode.ts";
import Type from "./Type.ts";

export default class FunctionCallNode extends BaseNode {
	name: string;
	/** The namespace path a qualified reference was written with (`Neon::Sub`
	 *  in `Neon::Sub::Pair`), used to pick among same-named declarations. */
	qualifier?: string;
	type: Type;
	params: BaseNode[];

	is_static?: boolean;
	is_func_param?: boolean;
	type_args?: Type[];
	/**
	 * True when `type_args` was NOT written at the call site — the checker
	 * recovered the arguments from the expected (annotation / return /
	 * parameter) type (check_function_call_node's expected-args branch). The
	 * redundant-type-annotation lint consults this: an annotation that
	 * instantiates the constructor is load-bearing and must never be flagged
	 * as redundant, even though `type_args` is populated after checking.
	 */
	type_args_from_expected?: boolean;
	/**
	 * Names written at the call site (`f(1, timeout = 500)`), one slot per
	 * argument: undefined for a positional argument. Set by the parser and
	 * cleared once the checker has put the arguments in parameter order
	 * (bind_named_args), so passes after the check never see it.
	 */
	param_names?: (string | undefined)[];
	/**
	 * The argument indices in the order they were written, when that isn't
	 * parameter order: named arguments, or an anonymous struct's fields
	 * (sorted by name). The checker visits the arguments in this order, so
	 * their temporaries are built in it. JS builds those in place, so it
	 * reorders at the call (build_js/in_written_order.ts).
	 */
	written_order?: number[];
	ref_param_indices?: number[];
	/** The `ref T?` arguments passed as a wrapper struct (wrap_ref_nullables). */
	ref_nullable_args?: import("../build_common/wrap_ref_nullables.ts").RefNullableArg[];
	move_param_indices?: number[];
	/**
	 * Indices of arguments bound to a `mv T` parameter where T is a
	 * pass-by-value mv struct on a registered free function: ownership
	 * TRANSFERS at the boundary (the callee seeds the param's string-field
	 * records and frees them at its exit), so the caller drops its records
	 * instead of freeing them. The plain `move_param_indices` convention
	 * (callee deep-copies, caller frees the originals) still governs
	 * container stores and every non-transfer shape. Stamped by
	 * check_function_call alongside owned_value_param_indices.
	 */
	move_owned_param_indices?: number[];
	/**
	 * Indices of a `Spawnable` construction's packed arguments that are
	 * region-checked BORROWS (STRUCT_PLAN_3 N1a R1): a mv value struct
	 * passed bare inside an `async { }` block. The env stores the donor's
	 * pointer (no deep copy, no env-side destroy) and the donor is frozen
	 * (R3) until the block exits. Stamped by validate_spawn_args_sendable;
	 * read by both backends' spawn packers. Monomorphized-body clones never
	 * re-run this validation, so they keep the deep-copy packing (safe
	 * fallback).
	 */
	region_borrowed_args?: number[];
	// Indices of parameters that are OWNED value structs with string fields —
	// the call site materializes a normalized (uniformly heap-owned) copy and
	// the callee owns it (see check_function_call / build_function_call_node).
	owned_value_param_indices?: number[];
	/**
	 * Indices of arguments whose corresponding callee parameter is a nullable
	 * struct value type (`T?` where T is a non-class struct). Populated during
	 * the check pass when the callee's signature is resolved. The build uses
	 * this to emit (and forward) the companion `_has` flag alongside the
	 * struct pointer — see ROADBLOCKS "Nullable structs".
	 */
	nullable_param_indices?: number[];
	/**
	 * Indices of arguments whose corresponding callee parameter is a `view T`
	 * (notably `view string`). Populated during the check pass when the
	 * callee's signature is resolved. The build uses this to pass the (ptr,
	 * len) pair at the call boundary: a view-typed argument passes through,
	 * an owned `string` argument is wrapped with its strlen.
	 */
	view_param_indices?: number[];
	swap_params?: Map<number, BaseNode>;
	variadic_param_name?: string;
	variadic_param_index?: number;
	/**
	 * Named-field struct literal overrides that target defaulted fields
	 * (fields not exposed as `#init` params). Each entry is applied as a
	 * post-construction field assignment after the call returns. Populated
	 * by `convert_anon_struct` and consumed by the build backends.
	 */
	field_overrides?: { name: string; value: BaseNode; type?: Type }[];
	/**
	 * Bounds inferred from the call's return contract (`out TYPE: out < X`),
	 * resolved to the caller's receiver path. Populated during checking so that
	 * when this call is used as an argument (e.g. `g.at(g.edge_target(e))`), the
	 * outer call's parameter constraint can verify against the returned value.
	 */
	/**
	 * Stamped by the check pass (apply_length_effects): what this call does
	 * to the caller's length paths — read by the body check of a declared
	 * `out: self.length += k` effect (check_length_effects).
	 */
	length_changes?: import("../check/utils/flow_bounds.ts").LengthChange[];
	/**
	 * The callee's return contract with the arguments substituted and the
	 * result named `_return` (check-time only): lets an enclosing
	 * construction bind it to the field it initializes.
	 */
	return_contract?: BaseNode;
	return_bounds?: {
		upper: string[];
		lower: string[];
		upper_inclusive: string[];
		lower_inclusive: string[];
	};
	/**
	 * A compile-time length derived from the call's return contract
	 * (`out Array<T>: out.length == N`), when N is a literal. Consumed by the
	 * array method-call type transform to set the result type's `.length` so
	 * the build's inline `to_string` paths fire. Stored as a string (the int
	 * literal text), not a ValueNode, to keep this node type-agnostic.
	 */
	inferred_array_length?: string;
	/**
	 * Set when this call was rewritten from a shorthand enum-with-args
	 * constructor `.case(args)` (the parser yields a FunctionCallNode whose
	 * name is `.case`; the checker rewrites it to `Enum_case` and sets this
	 * flag). The build lowers it as an enum case constructor (allocating a
	 * tag+payload temp), mirroring `Enum.case(args)` access calls.
	 */
	is_enum_shorthand?: boolean;
	/**
	 * The in-place construction guarantee, enum-payload tranche (PERF_PLAN
	 * item 7): indices of this enum case construction's arguments that are
	 * direct calls of the payload type — the case store builds each stamped
	 * argument straight into its payload slot (the x0/x1 pair store, or the
	 * sret preset window against the payload's frame address) instead of
	 * hoisting a `_param_N` temp and strdup/struct-copying it in. Stamped by
	 * the checker only when the whole shape is provably lowerable (every
	 * string payload of the case is such a call — the C take-variant claims
	 * all of them; see check/utils/enum_mono.ts,
	 * stamp_in_place_enum_payloads). Both backends re-derive the mechanical
	 * facts at the site, so the stamp and the lowering can't drift.
	 */
	in_place_payload_indices?: number[];
	/**
	 * `Box<T>(make_t(...))`: the single argument is a call returning `T` by
	 * value (sret) that passes the in-place push's argument gates. The checker
	 * skips the `_param_N` hoist, and the backends build the call's result
	 * straight into the fresh box slot instead of a stack temp that the box
	 * init copies in (box_ctor_in_place.ts, box_ctor_direct_call_arg).
	 */
	box_in_place_call?: boolean;
	/**
	 * Per-argument format specs for a `_string_interpolate_N` call
	 * (`\{expr:spec}`): entry `i - 1` corresponds to param `i` (index 0 is
	 * the pattern literal). Null entry = no spec for that argument. Set by
	 * the parser; the checker validates each spec against the argument's
	 * type and rewrites the argument into a `Format.*` rendering call (see
	 * check/utils/format_spec_arg.ts).
	 */
	format_specs?: (import("../types/FormatSpec.ts").default | null)[];
	/**
	 * The checker-stamped mangled label for a call resolved to an overloaded
	 * callee (`Struct_method_int`). For struct constructor calls resolved to
	 * an overloaded `#init`, the backends emit/bl the call through this label
	 * so the right overload's definition is targeted.
	 */
	mangled_name?: string;
	/**
	 * The concrete FunctionNode the checker resolved this call to (plain
	 * function, struct constructor, or monomorphized/specialized copy).
	 * Build-time passes consult it for callee-signature facts that only the
	 * checker can resolve robustly (overloads, monos) — notably the hidden
	 * string-length companion params (`ParameterNode.hidden_len`).
	 */
	resolved_function?: FunctionNode;
	/**
	 * A string `+` chain the checker flattened into one interpolation call
	 * (check/utils/flatten_string_concat.ts): a further `+` extends it.
	 */
	concat_chain?: boolean;
	/** Set when the callee is declared `ref out T`: the result is a borrow. */
	borrow_return?: boolean;
	/**
	 * The synthesized `copy` body's shell-constructor call (`var c =
	 * Person(self.name)` — build_copy). The checker exempts it from the
	 * field-copy rule ("cannot copy field X into parameter Y by value"):
	 * the ctor seeds the FRESH instance's fields from the arguments (string
	 * fields strdup, struct/container fields byte-copy an alias the
	 * per-field stores below immediately overwrite via `displaced_is_alias`)
	 * — no displaced value is freed and no source field loses ownership, so
	 * the rule's double-free hazard doesn't apply to this generated shape.
	 * Mirrors `synthesized_copy_store` on AssignmentNode.
	 */
	synthesized_copy_ctor?: boolean;
	/**
	 * Set during checking when this is the compiler-special `Thread(fn(args))`
	 * constructor — the surface form of a spawn (see ASYNC.md). The
	 * single parameter is the call expression to launch. The construction is
	 * consumed by `.start()` on it (direct spawn, check_access_node) or by
	 * passing it to a nursery's `.start(...)` (the escape hatch, which
	 * registers the future with that nursery). A user-declared function or
	 * struct named `Thread` shadows the special form.
	 */
	is_thread_ctor?: boolean;
	/** WeakHandle construction flavor (`WeakHandle<T>(obj)` — STRUCT_PLAN_3
	 *  N3): registers the object in the process-wide (pointer, generation)
	 *  registry and yields the 16-byte handle VALUE (not a heap instance). */
	is_weak_ctor?: boolean;
	/** Coroutine flavor of the magic spawn constructor (see is_thread_ctor). */
	is_fiber_ctor?: boolean;
	/**
	 * The catch-all spawn-constructor flavor: a `Spawnable` conformer that
	 * is neither Thread nor Coroutine (a user launcher — ASYNC.md). The
	 * construction is keyed on `Spawnable` conformance, never on Awaitable
	 * conformance (the old
	 * field-contract sugar retired; see docs/ASYNC.md, "Design decisions"). `X(fn(args))` packs the
	 * wrapped call eagerly and yields a heap `X` instance (monomorphized
	 * `X<T>` when generic) whose fields carry the launch machinery (the
	 * uint64 task / result_slot / cancel_flag / future contract the
	 * TaskRuntime hooks drive); the class's own launch methods consume them.
	 * Typed/stamped by check_magic_ctor exactly like the Thread/Coroutine
	 * flavors.
	 */
	is_awaitable_ctor?: boolean;
	/**
	 * The construction's single parameter is a zero-argument FUNCTION VALUE
	 * (a lambda literal or a func-typed local, moved) rather than an
	 * unevaluated call — CLOSURE.md Phase 3c, the user-defined
	 * spawnables form: `Thread(() => work(x))`. The task closure wraps the
	 * given closure through a per-site adapter; its CAPTURES are the eager
	 * arguments (Sendable-validated).
	 */
	is_func_value_ctor?: boolean;
	/**
	 * For `Thread(fn(args))`: the wrapped function's return type, captured
	 * during checking. Consumed by the `.start()` / nursery `.start()` build
	 * paths to decide whether the trampoline captures a result.
	 */
	function_return_type?: Type;

	constructor(start: number, name: string, type?: Type, params?: BaseNode[], is_static?: boolean) {
		super("func_call", start);
		this.name = name;
		this.type = type || new Type("");
		this.params = params || [];

		// HACK: For testing
		this.is_static = !!is_static;
	}
}
