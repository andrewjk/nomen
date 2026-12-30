import BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import StructNode from "../nodes/StructNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import Type from "../nodes/Type.ts";
import type CompileError from "../types/CompileError.ts";
import type StackValue from "./StackValue.ts";

export default interface CheckStatus {
	/**
	 * The stack of nodes, with the current node being checked on top
	 */
	stack: BaseNode[];
	/**
	 * Current block scope depth (0 at the root, incremented by each nested
	 * block). Used by borrow-lifetime checking: a borrow taken at depth D may
	 * not be assigned/returned to a variable declared at a shallower (outer)
	 * scope.
	 */
	scope_depth: number;
	/**
	 * Nesting depth of enclosing `async { }` nursery blocks (0 = none). A
	 * spawn construction inside a nursery shares class/trait arguments as
	 * pointers: the nursery joins its tasks at block exit, before any
	 * block-scoped donor is destroyed, so an aliased argument whose ROOT is
	 * declared in the block's own scope (or outside it) is provably sound —
	 * the root rule (STRUCT_PLAN_3 N1a R2 / N1b E3) enforces exactly that
	 * via spawn_region.ts. (CLOSURE.md Phase 3d's blanket borrow exception
	 * is retired; this is the checked form.)
	 */
	nursery_depth?: number;
	/**
	 * The scope depth of each enclosing `async` block's BODY (the depth its
	 * locals are declared at, and where the join runs). Pushed by
	 * check_async_block_node; the innermost entry bounds which donors a
	 * shared spawn argument may take (spawn_region.ts).
	 */
	nursery_scope_depths?: number[];
	/**
	 * What each enclosing async block has lent to its tasks (N1a R3): a
	 * variable borrowed into a spawned task is const, and one lent by `ref`
	 * is that task's alone, from the construction until the block exits.
	 * One frame per block, pushed by check_async_block_node. Block clones
	 * (if/while bodies inside the block) share the frames BY REFERENCE — a
	 * lend lasts to the block exit, not to the construction's branch exit —
	 * and a frame dies with the block's cloned status. Enforced by
	 * enforce_root_not_frozen (spawn_region.ts) from every mutation path,
	 * and by task_lends.ts at each spawn and read.
	 */
	nursery_frozen_roots?: import("./utils/task_lends.ts").NurseryFrame[];
	/**
	 * Containers a for-of loop is iterating (`for x of rs` → `rs`, `for x of
	 * self.items` → `self` + `["items"]`). The loop body may read them but
	 * not change them — enforce_root_not_frozen rejects every mutation path.
	 */
	iterated_containers?: { root: string; path: string[]; advice?: string }[];
	/**
	 * Types (values, structs and traits) in scope
	 */
	types: string[];
	/**
	 * For declarations and assignments, store the type if set, for use in
	 * ambiguous nodes such as arrays
	 */
	expected_type?: Type;
	/**
	 * Values (variables, params etc) in scope
	 */
	values: StackValue[];
	/**
	 * Index in `values` below which every entry belongs to an *enclosing*
	 * function rather than the one currently being checked. Set when entering a
	 * function body (see `check_function_node`); top-level functions get 0.
	 * A reference to an entry below this boundary is a capture: legal inside a
	 * closure lambda (recorded on `enclosing_closure.captures`), an error in a
	 * plain nested function.
	 */
	function_value_base: number;
	/**
	 * `values.length` when the innermost loop's body began: the bindings a
	 * `break`/`continue` leaves (utils/must_end.ts). Undefined outside loops.
	 */
	loop_value_base?: number;
	/** `scope_depth` inside the current function's body (its top level). */
	function_body_depth?: number;
	/** The ValueNode being checked as an access's target (`root` of
	 *  `root.field`): a partially moved root may still be read through its
	 *  remaining fields. */
	access_target?: object;
	/** The outermost access around the target being checked (`a.b.c` while
	 *  its `a` is), for the field path a read of the target takes. */
	access_chain?: { target: object; outer: import("../nodes/BaseNode.ts").default };
	/**
	 * The closure lambda whose body is currently being checked, if any
	 * (CLOSURE.md Phase 2). References below `function_value_base`
	 * are recorded on it as captures. Cleared for ordinary functions and for
	 * lambdas nested in a non-closure function.
	 */
	enclosing_closure?: import("../nodes/FunctionNode.ts").default;
	/** The lambdas around `enclosing_closure`, outermost first, each with its
	 *  own `function_value_base`. */
	outer_closures?: {
		closure: import("../nodes/FunctionNode.ts").default;
		value_base: number;
	}[];
	/** (lambda, captured-name) pairs already reported, so the funnel's
	 *  repeated type resolution can't spam duplicate capture errors. */
	reported_capture_errors?: Set<string>;
	/**
	 * Structs in scope
	 */
	structs: StructNode[];
	/**
	 * Enums in scope
	 */
	enums: EnumNode[];
	/**
	 * Bitsets in scope
	 */
	bitsets: BitsetNode[];
	/**
	 * Traits in scope
	 */
	traits: TraitNode[];
	/**
	 * Functions in scope
	 */
	functions: FunctionNode[];
	/** `functions` is still the enclosing scope's list. */
	functions_are_borrowed?: boolean;
	/** Whether `structs` is the enclosing scope's list, not to be added to. */
	structs_are_borrowed?: boolean;
	/**
	 * Declarations that will need to be added before the current node, for
	 * storing paramater values etc that may need auto-freeing
	 */
	allocations: DeclarationNode[];
	/**
	 * Destructuring temps (`_tuple_dst_N`) whose RHS is an ELEMENT load, by what
	 * holds it
	 * (`var [a, b] = pairs.at(i)`): the temp holds a byte copy of the element,
	 * so its owning fields are still co-owned by the array slot — the
	 * inferred-transfer destructuring rule must not apply (it would free the
	 * array's field twice). Populated in check_declaration_node.
	 */
	tuple_dst_from_array?: Map<string, "array" | "container">;
	/**
	 * A counter for making new var names that (hopefully) don't clash. It needs
	 * to be in an object so that it continues to be incremented after the status
	 * is cloned
	 */
	var_name_counter: { value: number };
	/**
	 * Type parameters currently in scope (e.g. T in struct List<T>)
	 */
	type_params: string[];
	allow_null_value?: boolean;

	/**
	 * True when checking the left side of an assignment — uninitialized vars
	 * are allowed here since they are about to be set
	 */
	is_assignment_target?: boolean;

	/**
	 * Variables that have been moved via `mv` and can no longer be used
	 */
	moved_variables?: Set<string>;
	/**
	 * The `mv x` initializer that moved each local in moved_variables, so a
	 * later reassignment can stamp it `donor_reinit`. Function-wide.
	 */
	move_donor_nodes?: Map<string, import("../nodes/BaseNode.ts").default>;
	/** The enclosing loop's early-exit moves (utils/moved_variables.ts). */
	loop_exit_moves?: import("./utils/moved_variables.ts").LoopExitMoves;

	/** How many loop trials (utils/loop_induction.ts) this check is inside. */
	loop_trial_depth?: number;
	/** In a loop trial: the state at each `continue` of the loop on trial. */
	/** The loops around this point, outermost first (utils/loop_borrows.ts). */
	loop_borrows?: import("./utils/loop_borrows.ts").LoopBorrows[];
	loop_continues?: CheckStatus[];
	/** In a loop trial: the state at each `break` out of the loop on trial. */
	loop_breaks?: CheckStatus[];
	/** What was known of each value the loop's body stored in a variable. */
	loop_stores?: import("./utils/loop_induction.ts").LoopStore[];

	/**
	 * Dotted access paths (`o.inner`, `box.next`) that MAY BE NULL in the
	 * current flow — assigned/initialized to the `null` literal, or narrowed
	 * to null by an `== null` guard. Mirrors the per-variable `is_null` flag
	 * (a nullable-typed path is not "may be null" until a null value flows
	 * into it). Member access through such a base is rejected. Branch clones
	 * deep-copy the set; check_if_else_node reconciles it across fall-through
	 * branches (union — may-be-null in ANY branch).
	 */
	null_paths?: Set<string>;

	/**
	 * Devirtualization (PERF_PLAN item 11): names this function's body REBINDS
	 * anywhere — assigned (`s = ...`), swapped (`f(mv a swap b)`), or passed
	 * as a `ref` argument (the callee can reassign through the alias). Scanned
	 * once at function entry (check_function_node) because statement-order
	 * tracking cannot see loop back-edges: a rebinding LATER in a loop body
	 * retypes EARLIER trait calls on the next iteration. A trait-typed local
	 * whose name is in this set never carries a known concrete conformer.
	 * Shared by reference into block clones (the scan is immutable after
	 * entry); reset per function (a nested lambda gets its own scan).
	 */
	devirt_rebound_names?: Set<string>;
	/** The current function's local `const Array<T>` literals that may become
	 *  static data (check/utils/static_array_literals.ts); undefined where
	 *  none may (a function with closures or spawned tasks). */
	static_array_candidates?: import("../nodes/DeclarationNode.ts").default[];
	/** Arguments naming a candidate that the call only borrows (a plain,
	 *  non-`mv`, non-`ref` parameter of a non-constructor), stamped by
	 *  check_function_call. */
	static_array_borrows?: Set<import("../nodes/BaseNode.ts").default>;

	/**
	 * Errors that have been encountered
	 */
	errors: CompileError[];

	/**
	 * Warnings (e.g. unused declarations, var never changed) collected by the
	 * post-check analysis pass. Only populated on the root status.
	 */
	warnings?: CompileError[];

	/**
	 * Return-contract bounds (canonical bound expression trees) awaiting the
	 * LHS variable to be pushed into scope. When a call's result initializes a
	 * declaration, the variable isn't in `values` yet during the initializer
	 * check, so the return contract can't bind directly. It is stashed here
	 * keyed by the variable name and applied by `check_declaration_node` once
	 * the variable is pushed.
	 */
	pending_return_bounds?: Map<string, BaseNode[]>;

	/**
	 * Names of locals/params that cannot safely be `const` — either the
	 * receiver of a mutating (`ref self`) method call, or passed as a `ref`
	 * argument a callee may mutate. Populated during checking so the post-check
	 * warning pass avoids recommending `const` for them: even when the binding
	 * itself is never reassigned, `const` would fail ("Update to const" /
	 * "Cannot pass const to ref parameter").
	 */
	mutated_local_names?: Set<string>;

	/**
	 * True while checking inside an `unsafe func` body or an `unsafe { }`
	 * block — the only places `ptr T` values, `p[i]` indexing and
	 * integer↔pointer casts are legal. Not cloned through: block-scoped
	 * forms set/restore it explicitly.
	 */
	in_unsafe?: boolean;

	/**
	 * Struct variables whose `view T` fields were invalidated by a mutation
	 * (reassignment or ref-mutation) of a source they borrow from. Reading a
	 * view field of one is rejected until the field is re-pointed. Shared by
	 * block clones so branch-local invalidations propagate to the parent.
	 *
	 * The WHOLESALE tier: a struct lands here when the mutated owner's
	 * dependency could not be attributed to a field (unattributed merges —
	 * see `view_field_unattributed_owners`). The precise tier lives in
	 * `invalidated_view_fields`.
	 */
	invalidated_view_structs?: Set<string>;

	/**
	 * Per-field companion of `invalidated_view_structs`: root variable → the
	 * view field names whose recorded SOURCE was mutated. Only fields in the
	 * set are rejected on read; sibling fields sourced from untouched
	 * variables stay readable (view_fields.ts `view_field_source_of`). Shared
	 * by reference through clones, mirroring `invalidated_view_structs`.
	 */
	invalidated_view_fields?: Map<string, Set<string>>;

	/**
	 * The targets (as written) of the enclosing `with` blocks, innermost
	 * last — a nested `with` on one of them would deadlock.
	 */
	with_targets?: string[];
	/** Those an enclosing `with` holds while the innermost `async` block waits. */
	locks_held_by_async?: string[];
	/** The `Thread(…)` that the `.start()` being checked starts. */
	started_task?: import("../nodes/BaseNode.ts").default;
	/** The call a `Thread(f(x))` wraps, while it is checked: it runs later. */
	spawned_call?: import("../nodes/BaseNode.ts").default;
	/**
	 * Live hoisted ELEMENT-BORROW receiver temps (`_recv_N` hoisted as a slot
	 * alias instead of an owning copy — the expression-temp half of the
	 * PERF_PLAN item-4 element borrow), keyed by temp name. `owner` is the
	 * container the alias is rooted in. Consulted at mutation sites: a
	 * `ref self` call rooted at the alias or at its container reverts the
	 * alias to the owning temp, so a mutation through (or after) the temp
	 * keeps the copy semantics an owning read had. Shared by reference
	 * through clones so a mutation inside a branch or a lambda body (whose
	 * status derives from clone_status) reaches it.
	 */
	hoisted_element_borrows?: Map<
		string,
		{ decl: import("../nodes/DeclarationNode.ts").default; owner: string }
	>;
	/**
	 * Hoisted receiver temps that hold an owning COPY of a container
	 * element (an element read with no slot alias), keyed by temp name →
	 * the accessor's name. A chained mutation through one is an error: the
	 * write would land in the copy and be lost.
	 */
	hoisted_element_copies?: Map<string, string>;

	/**
	 * Every function EMISSION name seen so far (top-level source names,
	 * monomorphized specialized names, and assigned nested-function labels).
	 * Shared by reference through clones and sub-statuses so nested-label
	 * uniquification sees the whole program, not just the current scope.
	 */
	function_emission_names?: Set<string>;

	/**
	 * How many times each declared type name (struct/class/enum/bitset/trait)
	 * occurs in the program. Only names with a count > 1 get a scope-unique
	 * emission label for their NESTED declarations, so the build's flat type
	 * table can't be poisoned by a same-named type in another function scope.
	 * Computed once by `check()`.
	 */
	type_name_counts?: Map<string, number>;

	/**
	 * Per-namespace type tables: for each top-level type name, the namespaces
	 * that declare one. A user type whose name is declared in more than one
	 * namespace gets a namespace-qualified emission name (`Neon_Sub__Pair`,
	 * keeping its `source_name`), and lookups pick the nearest namespace.
	 * Computed once by `check()`.
	 */
	root_type_namespaces?: Map<string, Set<string>>;

	/**
	 * Scope-unique emission labels assigned to nested type declarations that
	 * collide with another type name in the program. Shared by reference
	 * through clones so two function scopes can't pick the same label.
	 */
	type_emission_names?: Set<string>;

	/**
	 * Trusted-mode opt-in: when true, `internal` items are visible everywhere,
	 * as if the compiled program were itself part of the declaring library.
	 * Set only by the test/benchmark harnesses that drive System-library
	 * internals directly (mirrors `allow_user_raw`); never for real user code.
	 */
	allow_internal?: boolean;

	/**
	 * Source offset where the appended System library begins (0 when the file
	 * being checked is itself library source). A type reference at/after this
	 * offset is library code, so it may name `internal` library types; a
	 * reference before it is user code and may not. Undefined with no library.
	 */
	library_boundary?: number;

	/**
	 * Library types whose declaration spells `mv` (`mv struct List<T>`) —
	 * the generated-slot spelling rule consults it while a generic
	 * instantiation is still unregistered (declares_mv_shallow in
	 * mv_rule.ts). Undefined with no library.
	 */
	owning_library_types?: Set<string>;

	/**
	 * COMPTIME.md stage 4: `type` parameter bindings visible while
	 * re-checking a free-function specialization clone (parameter name ->
	 * bound type name, e.g. T -> "Point"). A call inside the clone may pass
	 * the parameter on to another generic's `type` parameter (`decode(T, s)`
	 * inside `outer<T>` specialized over Point); the callee's specialization
	 * resolves the forwarded name here. Set only on the re-check status
	 * built by `specialize_function`.
	 */
	comptime_type_bindings?: Map<string, string>;

	/**
	 * Compile target this check runs for (`#if META.arch` folding and the
	 * raw-block dialect defaults key off it — stage 5, docs/
	 * docs/COMPTIME.md). Defaults to the C backend's target, matching
	 * check()'s fold consts. Callers that build for another target MUST
	 * check with the same one.
	 */
	arch?: string;

	/** The compile platform (`#if META.platform` folding inside generated
	 *  types' member pragmas — the main fold runs at check() start, before
	 *  any generation, so expansions re-fold with these consts). */
	platform?: string;

	/**
	 * COMPTIME.md stage 5: how many raw statements were folded away
	 * from this function's body because their `#if` arm did not hold for
	 * the target (stamped by fold_pragma_ifs). The stage-5 replacement for
	 * the tag-era coverage error: a raw-only implementation whose every arm
	 * folded away has an empty body on this target — callers would `bl`
	 * into nothing — rejected in check_function_node.
	 */
	folded_away_raws?: number;

	/**
	 * True while re-checking a MONOMORPHIZED generic body (the clone pass in
	 * check_function_call_node, where substituted concrete types replace the
	 * type params and `type_params` is empty). Memory-model gates that rely
	 * on establishing records at construction must stand down here: the
	 * generic flow's soundness is established by its own machinery (e.g. the
	 * variadic tuple seeding + mv-destructure downgrade behind `Map(["a", 1])`),
	 * which the clone re-check replays against concrete types.
	 */
	is_mono_body_recheck?: boolean;

	/**
	 * True while checking a System generic struct's method for one
	 * instantiation (check_mono_method). The template is trusted about its
	 * signatures: rules on how a declaration must be SPELLED (a Box
	 * parameter needs `mv`, a struct with `view` fields can't cross a call,
	 * a data enum has no `?`) stand down, since one spelling serves every
	 * `T`. The rules apply at the user's calls instead.
	 */
	is_library_instance?: boolean;
	/**
	 * Set while proving that a call kept the constraints on what it was given:
	 * what those say of a part of it isn't a fact until then.
	 */
	owner_constraints_in_doubt?: boolean;

	/**
	 * True while checking an argument to a VARIADIC-TUPLE parameter
	 * (`...[T1, T2] pairs`) — the variadic packing owns the argument's
	 * element records, so construction gates that assume a plain declared
	 * destination stand down (Map(["a", 1]) seeding).
	 */
	checking_variadic_arg?: boolean;

	/**
	 * The function whose body is currently being checked (FIELD_EFFECTS.md).
	 * Set by check_function_node and shared through block clones (an if/while
	 * body stays in the same function); a nested function's check overwrites
	 * it. The declared-effect verification resolves the current `ref`
	 * parameters through it.
	 */
	current_function?: FunctionNode;
	/** Set while the guarded member read of a `?.` hop is checked: its base
	 *  may be null by construction (the hop tests it first). */
	in_null_chain_guard?: boolean;

	/**
	 * The struct/trait/enum/bitset whose members are currently being checked
	 * (docs/SCOPING.md): field types, defaults and method signatures resolve
	 * their accessor namespace through it, because the checker's scope stack
	 * carries only roots during type-level checks. Set/restored by
	 * check_struct_node (and the trait/enum/bitset checks).
	 */
	current_scope_decl?: BaseNode;

	/**
	 * Undeclared field mutations recorded while checking (FIELD_EFFECTS.md):
	 * writes and mutator calls through an un-annotated `ref` parameter.
	 * Shared by reference through clones so records made inside branch
	 * bodies reach the warning pass, which turns each entry into a lint
	 * warning carrying a field-set quick fix.
	 */
	ref_param_writes?: import("./utils/field_effects.ts").RefParamWrites;
	/**
	 * The names each user function changes through (assigns, calls a mutating
	 * method on, or passes by `ref`), by the function's start offset. Feeds the
	 * "only read" parameter warning (utils/plain_parameters.ts).
	 */
	mutated_names?: Map<number, Set<string>>;

	/**
	 * Namespace per file id (docs/SCOPING.md) — RootNode.file_namespaces,
	 * stamped by parse from the `// file://` markers. Undefined for inline
	 * parses without markers: every declaration then shares namespace `""`
	 * and the pre-scoping (everything visible) behavior applies.
	 */
	file_namespaces?: string[];

	/**
	 * Granted namespaces per file id (docs/SCOPING.md), built from the
	 * stamped import declarations (`import System::Controls` grants
	 * `"System::Controls"`).
	 */
	namespace_imports?: Map<number, Set<string>>;

	/**
	 * Root namespaces of the project's dependencies (RootNode
	 * .package_namespaces): package boundaries the ancestor chain stops at,
	 * like `System` (see ns_chain).
	 */
	package_roots?: ReadonlySet<string>;

	/**
	 * Scope-gate errors already reported (`name@namespace` keys), so the
	 * same invisible name resolved through several paths (annotation,
	 * constructor, generic re-check) reports once instead of cascading.
	 */
	reported_scope_errors?: Set<string>;
}
