import BaseNode from "./BaseNode.ts";
import type BlockNode from "./BlockNode.ts";
import IfElseNode from "./IfElseNode.ts";
import ParameterNode from "./ParameterNode.ts";
import type ReturningNode from "./ReturningNode.ts";
import Type from "./Type.ts";

function branch_has_return(statements: BaseNode[]): boolean {
	for (const s of statements) {
		if (s.node_type === "return") return true;
		if (s.node_type === "if") {
			const if_else = s as IfElseNode;
			const if_ret = if_else.if_branch && branch_has_return(if_else.if_branch.statements);
			const else_ret = if_else.else_branch && branch_has_return(if_else.else_branch.statements);
			if (if_ret && else_ret) return true;
		}
	}
	return false;
}

export default class FunctionNode extends BaseNode implements BlockNode, ReturningNode {
	visibility: "pub" | "private" | "internal";
	name: string;
	return_type: Type;
	params: ParameterNode[];
	statements: BaseNode[];
	has_body?: boolean;
	has_return?: boolean;
	is_arrow_body?: boolean;
	return_type_start?: number;
	/**
	 * Source offsets for signature edits (quick fixes): `params_end` is the
	 * parameter list's `)`; `out_end` the end of the `out` slot (its return
	 * type, or its contract when it has one, `out_has_contract`).
	 */
	params_end?: number;
	out_end?: number;
	out_has_contract?: boolean;
	is_static?: boolean;
	/**
	 * A consuming method (`func commit = (mv self, …)`): the parser lowers it to
	 * a static whose first parameter is an ordinary `mv` parameter named
	 * `self`, and the checker rewrites `t.commit(x)` to `T.commit(mv t, x)` —
	 * so the receiver moves into the call exactly as an `mv` argument does.
	 */
	consumes_self?: boolean;
	/**
	 * A finisher (`final func commit = (self, …)`): a consuming method that
	 * ENDS the value — the value's `#destroy` doesn't run after it (fields it
	 * didn't move out are still freed). A type with finishers and no
	 * `#destroy` has no implicit ending, so each value must reach one.
	 */
	is_final?: boolean;
	/** Set on a function hoisted from (or derived for) an enum's body: the
	 *  enum's name, with `method_name` the name it is called by
	 *  (`e.area()` → `Shape__area(e)`, enum_methods.ts). */
	enum_method_of?: string;
	method_name?: string;
	/** A method the compiler derived (an enum's `copy`, `to_string`,
	 *  `hash`) rather than one the user wrote. */
	is_derived?: boolean;
	/** The program's own `main`, which a generated one calls because it can fail
	 *  (check/utils/fallible_main.ts). */
	is_main_body?: boolean;
	is_generic?: boolean;
	checked?: boolean;
	/**
	 * True for a monomorphization clone (specialize_function). The clone
	 * keeps its generic's `is_library` stamp — the checker's library TRUST
	 * (constraint skipping) must survive — but its EMISSION routing follows
	 * the concrete types it mentions (see is_system_definition): a
	 * specialization over user types is per-program code and belongs in the
	 * user TU even when the generic lives in the library.
	 */
	is_specialization?: boolean;
	/**
	 * For a generic METHOD's specialization (specialize_method): whether any
	 * System library code calls it ("library") or only the program does
	 * ("user"). The precompiled system.o holds the library's; a System
	 * struct's "user" ones are per-program code, emitted into the user TU
	 * (the struct itself and its other methods stay in system.o).
	 */
	method_specialization?: "library" | "user";
	/**
	 * A method an `extend` in another package adds (a program's `extend struct
	 * List<T>`): it is outside code, so it can't write the type's `readonly`
	 * fields. A System struct's are per-program code, emitted like its "user"
	 * specializations.
	 */
	is_extension?: boolean;
	/**
	 * A method that has overloads only because another package's `extend` adds
	 * some: it keeps its plain label, which the prebuilt library and raw
	 * bodies call it by.
	 */
	keeps_plain_label?: boolean;
	/**
	 * For a specialization: its generic's `name@start`, so a backend can emit
	 * the clone in the generic's own scope (the JS backend nests a function's
	 * local structs and functions inside it).
	 */
	specialization_of?: string;
	is_inline?: boolean;
	/**
	 * A System library function nothing live names
	 * (check/utils/dead_library.ts): its body is not checked and the
	 * backends emit nothing for it.
	 */
	body_skipped?: boolean;
	/**
	 * A System library generic's instance method (`List_int.push`) that is
	 * checked only once something calls it (monomorphize): most of an
	 * instance's methods are never called. Never demanded by the end of the
	 * check, it is skipped like a dead body (`body_skipped`).
	 */
	checked_on_demand?: boolean;
	/** A call or function value resolved to this `checked_on_demand` method. */
	body_demanded?: boolean;
	/** Where a `checked_on_demand` method waits in the queue of generic methods. */
	queue_place?: number;
	/**
	 * COMPTIME.md stage 5: how many raw statements were folded away from
	 * this function's body because their `#if` arm did not hold for the
	 * target (stamped by fold_pragma_ifs). With `has_body` and an empty
	 * statement list it means the function has no implementation for this
	 * target — rejected in check_function_node.
	 */
	folded_away_raws?: number;
	/** On a specialization: what its `Copyable` type parameters are bound to
	 *  (check/utils/copyable_bound.ts). */
	copyable_types?: string[];
	/**
	 * True for an `foreign func` declaration: a body-less function whose body
	 * is a C-library symbol call. The backends emit a marshalling adapter
	 * under the function's emission label (free externs are stamped
	 * `foreign_<name>` so the adapter can never collide with the C symbol it
	 * wraps); the symbol itself defaults to the declared name. Library-only:
	 * the checker rejects `foreign` outside the System library.
	 */
	is_foreign?: boolean;
	/**
	 * True for an `unsafe func`: the whole body is an unsafe context, so
	 * `ptr T` values, `p[i]` indexing and integer↔pointer casts are legal
	 * in it without a nested `unsafe { }` block. Library-only (the parser
	 * rejects the keyword outside the System library source).
	 */
	is_unsafe?: boolean;
	/** True when this function is defined in the appended System library source. */
	is_library?: boolean;
	/**
	 * True for an anonymous lambda (CLOSURE.md): its definition
	 * carries the hidden env parameter and value positions materialize a
	 * closure descriptor. Stamped at parse (parse_anonymous_function), so it
	 * is set for both unnamed value-lambdas and declaration-named ones (which
	 * are dual-natured: called under their own name AND passed as values).
	 */
	is_closure?: boolean;
	/** Registered with `.on_<event>(self.<method>)`, which fixes its signature. */
	is_handler?: boolean;
	/** The function's address escapes into a func-typed value (bound to a
	 *  `var func …` variable/field, passed as a func value, …) — so it may be
	 *  invoked through a pointer with a BORROWED argument: pass-by-value
	 *  normalization (owned-param record seeding / call-site shell
	 *  materialization) must not apply. Set during check. */
	address_escaped?: boolean;
	/**
	 * Captured outer locals (CLOSURE.md Phase 2). One entry per variable the
	 * lambda body references from an enclosing function; the backends emit an
	 * env struct with one field per entry and rewrite the body's references
	 * through it. A capture-free lambda has no entry and never materializes an
	 * env.
	 */
	captures?: { name: string; type: Type; is_move?: boolean; by_address?: boolean }[];
	/**
	 * True for a `mv out T` return: the method transfers ownership of the
	 * returned value to the caller (which must then free it), rather than
	 * lending a borrow. The canonical example is `List.pop`. Symmetric to a
	 * `mv T` parameter (ownership in), this is ownership out.
	 */
	returns_move?: boolean;
	/**
	 * True for a `ref out T` return: the function lends the caller a borrow
	 * of storage its `self` (or a `ref` parameter) owns, which the caller
	 * must not free. The counterpart of `mv out T`: a plain `out T` is
	 * always an owned value (a borrowed return path is copied).
	 */
	returns_borrow?: boolean;
	/**
	 * On a System generic struct method's mono clone: the template's return
	 * type is one of the struct's type parameters, so a `return 0` in the
	 * body is that type's zero value (Map.get's miss), whatever the
	 * instantiation.
	 */
	returns_type_param_zero?: boolean;
	/** Source offset of the return slot's `out` keyword (quick fixes). */
	out_start?: number;
	/** Source offset of the return slot's first token (`mv`/`ref`/`out`). */
	return_slot_start?: number;
	/**
	 * A `foreign func` declared `out string` (not `mv out string`): the
	 * result is the C symbol's own memory, so the adapter copies it. Such a
	 * function is also marked `returns_move`, since the copy is the caller's.
	 */
	foreign_copies_return?: boolean;
	/**
	 * True for a string-returning function whose return expressions hand
	 * back a BORROW (a parameter pass-through, a borrow-initialized local,
	 * a literal, a field, or a borrow accessor like `.at`) rather than a
	 * fresh heap allocation. On backends that pass borrows through raw
	 * (aarch64), the caller must NOT free such a result; the C backend
	 * normalizes at the return site (strdup) instead, so every string
	 * return there is owned regardless. Stamped once by the shared
	 * string-return analysis (build_common/string_return_analysis.ts).
	 */
	returns_string_borrow?: boolean;
	/**
	 * Stamped on a per-conformer clone of a trait's reflection default
	 * (the derive traits' `#for` bodies — utils/trait_defaults.ts). The
	 * clone's nodes keep their trait-source positions, so a compile error
	 * inside the derived body points into the library file; this marker
	 * lets the checker's diagnostics say what the generated code was
	 * doing instead.
	 */
	is_trait_default_binding?: boolean;
	/**
	 * Stamped on the compiler-synthesized auto `#init` (build_auto_init in
	 * check_struct_node) — the marker lets the post-expansion refresh find
	 * and replace it when `#if`/`#for` members changed the field shape. A
	 * user-written `#init` never carries it.
	 */
	is_synthesized_init?: boolean;
	/**
	 * Stamped on the private field-wise `#init` a synthesized `copy()` builds
	 * its value with when every written `#init` takes other parameters
	 * (copy_synthesis). Only that copy may call it.
	 */
	is_copy_shell_init?: boolean;
	/**
	 * True for the auto-synthesized deep-copy method (`struct_is_copyable` →
	 * `build_copy` in check/utils/copy_synthesis.ts). A user-written `copy`
	 * method never carries the marker, so build-time passes can tell "a
	 * `.copy()` whose semantics are exactly a fresh deep copy" from an
	 * arbitrary method that happens to be named `copy`.
	 */
	is_synthesized_copy?: boolean;
	type_params: string[] = [];
	/** Each type parameter's trait bounds (`<T: Equatable>`), parallel to
	 *  `type_params` (see StructNode.type_param_bounds). */
	type_param_bounds: string[][] = [];
	/** The source offset where each type parameter's name ends, for adding a
	 *  bound (-1 for a `type T` parameter, which can't have one). */
	type_param_ends: number[] = [];
	/** The body was checked against those bounds (type_bounds.ts), and whether
	 *  that found errors: an instantiation's own then only repeat them. */
	bounds_checked?: boolean;
	bounds_failed?: boolean;
	/**
	 * A generic METHOD copied onto a monomorphized struct keeps its pristine
	 * template and the struct's own bindings (`T -> int`), so each call can
	 * specialize the template over both (check_function_call_node's
	 * specialize_method).
	 */
	method_template?: { func: FunctionNode; substitution: Map<string, string> };
	scope?: BaseNode;
	/**
	 * Unique backend label for a function declared NESTED inside another
	 * function body. Call resolution is parent-scoped during checking (each
	 * body's cloned function table), but both backends hoist nested funcs to
	 * file scope — a bare name would collide across siblings sharing it, or
	 * across monomorphized clones of the same generic parent. Assigned by the
	 * checker's block gather as `<parent>_<name>` ( uniquified against every
	 * other function emission name); `name` stays the source name so
	 * resolution keeps working. Undefined for top-level functions (they emit
	 * under their own name).
	 */
	label_name?: string;
	/**
	 * A library function whose label was qualified only because a user function
	 * shares its name: the label it has in the prebuilt System object, which
	 * was compiled without that user function.
	 */
	prebuilt_label?: string;
	/**
	 * A comptime name splice — `func #{field.name} = ...` inside a struct- or
	 * file-scope `#for` arm (member/type generation). Same shape as
	 * DeclarationNode.comptime_name: the dotted binding path as written;
	 * expansion folds it and writes `name`.
	 */
	comptime_name?: string;
	/**
	 * Optional contract on the return value, parsed from `out TYPE: constraint`.
	 * The placeholder `out` refers to the return value; other identifiers refer
	 * to the function's parameters. Used by check_function_call to propagate
	 * bounds to the caller's LHS variable.
	 */
	return_constraint?: BaseNode;
	/**
	 * Declared length effects, parsed from the assignment-shaped terms of an
	 * `out` contract: `out: self.length += 1`, `out T: self.length -= 1`,
	 * `out: self.length = n`, `out: xs.length -= 1` (a `ref` parameter).
	 * `+= k` / `-= k` promise a FLOOR (after >= before + k); `= e` sets the
	 * value. Callers apply them to the receiver/argument's length facts
	 * (apply_length_effects); an undeclared `ref` call drops those facts.
	 */
	length_effects?: import("./AssignmentNode.ts").default[];
	/**
	 * ERRORS_PLAN: the return type was written with the `!` form
	 * (`out string ! FetchError`). Set by parse_function; gates (a) the
	 * bare-return LIFT in check_return_node (`return expr` becomes
	 * `Result.ok(expr)` / `Result.fail(expr)` by the value's type, with
	 * shorthand cases resolving against the error enum first), (b) the
	 * checker gate that only `error` enums may appear after `!`, and
	 * (c) composition set widening for postfix `!`. An explicit
	 * `out Result<T, E>` does NOT set this — the `!` spelling means
	 * "this function deals in results".
	 */
	returns_result?: boolean;
	/**
	 * ERRORS_PLAN: the function was declared with the UNIT result form
	 * (`out ! E`) — it returns nothing but may fail. Desugars to the core
	 * `UnitResult<E>`; the checker/builder treat fall-through and a bare
	 * `return` as success. Set by parse_function alongside returns_result.
	 */
	unit_result?: boolean;
	/**
	 * ERRORS_PLAN: the error set as written after `!` — one entry for the
	 * single form, several for a composed set (`out T ! E1, E2`). Raw parse
	 * types (pre-materialization), used by the E gate, the return lifting,
	 * and postfix `!` widening.
	 */
	result_error_types?: Type[];

	constructor(
		start: number,
		visibility: "pub" | "private" | "internal",
		name: string,
		return_type: Type,
		params?: ParameterNode[],
		statements?: BaseNode[],
	) {
		super("func", start);
		this.visibility = visibility;
		this.name = name;
		this.return_type = return_type || new Type("");
		this.params = params || [];
		this.is_static = !params || !params[0]?.is_self_param;
		this.statements = statements || [];
		if (statements) {
			this.has_body = true;
			if (branch_has_return(statements)) {
				this.has_return = true;
			}
		}
	}
}

/** The `specialization_of` key of a generic function (see FunctionNode). */
export function specialization_key(func: { name: string; start: number }): string {
	return `${func.name}@${func.start}`;
}
