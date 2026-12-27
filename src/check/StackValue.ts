import BaseNode from "../nodes/BaseNode.ts";
import Type from "../nodes/Type.ts";
import type { BorrowEdge } from "./utils/borrow_edges.ts";
import type { DeclaredTerm } from "./utils/declared_facts.ts";

/**
 * Flow-sensitive bounds for one dotted access path on a StackValue (see
 * `StackValue.path_bounds`). Mirrors the shared bound fields, but scoped to
 * the exact path a contract or guard established them for.
 */
export interface PathBounds {
	upper?: string[];
	lower?: string[];
	upper_inclusive?: string[];
	lower_inclusive?: string[];
	range_lower?: number;
	range_upper?: number;
}

/**
 * A value (declaration, param etc) that is accessible at the current point
 */
export default interface StackValue {
	declaration: "const" | "var" | "mv";
	name: string;
	type: Type;
	/**
	 * Whether the value has been set, which is used to ensure that consts are set
	 * exactly once
	 */
	is_set?: boolean;
	/** `const t = xs ?? fallback` on arrays: borrows whichever side is live,
	 *  so returning or yielding it copies (copy_borrowed_coalesce). */
	is_borrowed_coalesce?: boolean;
	/**
	 * A `match` case binding (`case .ok(res)`): what it borrows its payload
	 * from — the scrutinee's name, or "the matched value" for a temporary.
	 * The scrutinee still owns (and frees) the payload, so `mv res` is refused.
	 */
	case_binding_of?: string;
	/**
	 * A payload that owns no memory (`case .at(point)`) may be read after the
	 * matched variable is replaced, unless the arm changes it: only then is it
	 * bound to the payload itself and not a copy. The reads to report if so.
	 */
	late_payload_reads?: number[];
	start?: number;
	is_null?: boolean;
	/**
	 * For const declarations with a literal value, the compile-time value
	 * (number, string, or boolean). Used for constant condition evaluation.
	 */
	const_value?: number | string | boolean;
	/**
	 * For a `const` local initialized from an integer constant (a literal or
	 * an all-literal expression, see fold_int_constant), its exact value: a
	 * reference converts implicitly to any integer type the value fits in,
	 * as the constant itself would.
	 */
	const_int?: bigint;
	/**
	 * The declaration's identity (DeclarationNode.decl_key): an opaque token,
	 * not the node, so generic AST walks never follow it. Copies of this
	 * entry (clone_status) share it.
	 */
	decl_key?: object;
	/**
	 * For a `const` initialized from a literal (utils/literal_const.ts), the
	 * literal's source text: a nested function reads it inlined, since the
	 * value is no closure capture.
	 */
	literal?: string;
	/**
	 * On the entry a constraint is evaluated against (value_facts): the string,
	 * char or enum case it is given, as text.
	 */
	literal_text?: string;
	/**
	 * Constraint expression from the declaration (e.g. `var int x: x > 5`)
	 */
	constraint?: BaseNode;
	/**
	 * Comparisons with a number that hold for as long as this does: for a
	 * parameter that can't be written, its constraint, and for a `const`, what
	 * its value was declared to be (utils/declared_facts.ts).
	 */
	known_terms?: DeclaredTerm[];
	/**
	 * A global whose first value takes running code (`var x = f()`): what runs
	 * before that reads 0, whatever its constraint says.
	 */
	is_set_late?: boolean;
	/**
	 * For for-loop variables from a range (e.g. `for i of 0 .. n`),
	 * the evaluated lower and upper bounds (upper is exclusive).
	 */
	range_lower?: number;
	range_upper?: number;
	/**
	 * On the entry a constraint is evaluated against (value_facts): the least and
	 * greatest it can be. They only prove: a `uint8` may be 0, which says nothing
	 * of whether this one is.
	 */
	known_limits?: { lower?: number; upper?: number };
	/** The same for the length of a string. */
	known_length?: { lower?: number; upper?: number };
	/**
	 * A 64-bit integer that started near zero and has only taken small steps
	 * since: it can't have wrapped, though nothing says how big it is
	 * (utils/overflow.ts).
	 */
	is_counter?: boolean;
	/**
	 * Flow-sensitive bounds established by enclosing if/while conditions or
	 * propagated from a function's return contract. Each entry is a canonical
	 * expression string (e.g. "list.length", "self.keys.cap") that the
	 * variable is known to be strictly less than (or ≤ / ≥ / > for the lower
	 * variants). Multiple bounds can be active simultaneously — verification
	 * succeeds if ANY active bound satisfies the constraint being checked.
	 */
	upper_bound_exprs?: string[];
	lower_bound_exprs?: string[];
	/**
	 * Inclusive variants: the variable is known to be `<= expr` (upper) or
	 * `>= expr` (lower). Unlike `upper_bound_exprs` (strict `<`) these do
	 * NOT satisfy a strict constraint (`x < expr`) on their own, since
	 * `x <= expr` allows `x == expr`. They only satisfy the matching
	 * inclusive constraint (`x <= expr`).
	 */
	upper_bound_inclusive_exprs?: string[];
	lower_bound_inclusive_exprs?: string[];
	/**
	 * Non-zero facts: canonical paths of THIS variable that a `!= 0` guard
	 * (`if n != 0 { ... }`, a `while n != 0` body) proved non-zero for the
	 * guarded scope. Each entry is the variable's own canonical path (e.g.
	 * "n", "self.count") — membership of the current path discharges a
	 * `path != 0` constraint (the divisor contract on `/` and `%`). These
	 * are NOT derivable from the bound lists above: `n != 0` means
	 * `n >= 1 || n <= -1`, which no single bound expresses soundly.
	 */
	nonzero_exprs?: string[];
	/**
	 * Pairwise disjointness facts: plain variable names this variable is
	 * provably NOT equal to, established by `!=` guards between two names
	 * (`if i != j { ... }` records `j` on `i` and `i` on `j` for the guarded
	 * scope). Queried by place-scoped element-borrow invalidation (borrow.ts
	 * `place_index_disjoint`): a `list.set(j, …)` may write slot `j` while an
	 * element borrow of slot `i` stays live only when `i != j` is provable.
	 * Scoped like the bounds (branch clones + the snapshot machinery) — the
	 * fact dies with the guard's scope, and a reassignment of either name
	 * drops the entries mentioning it (`downgrade_place_stamps`).
	 */
	disjoint_with?: Set<string>;
	/**
	 * @deprecated use upper_bound_exprs / lower_bound_exprs
	 */
	upper_bound_expr?: string;
	lower_bound_expr?: string;
	/**
	 * For `self` pushed during constraint evaluation: the actual variable name
	 * this refers to (e.g. "list"), so self.length can be resolved to list.length.
	 */
	alias_of?: string;
	/**
	 * A const int bound to `x + k` / `x - k` (`const len = m + 1`): its
	 * definition, so a bound written against the name also holds against the
	 * expression (`i < len` gives `i < m + 1`).
	 */
	defined_as?: string;
	/**
	 * For an object-level alias (`var Box b = a`): the owner variable whose
	 * instance b currently shares. Unlike `borrowed_from` (field/method borrows)
	 * this does NOT trigger borrow-invalidation when the owner is mutated — the
	 * alias and owner are the same object, so a mutation through one is visible
	 * through the other and the alias stays valid. It only signals that the
	 * owner's old instance must not be eagerly freed on reassignment (it would
	 * dangle the alias); the build then defers it.
	 */
	class_alias_of?: string;
	/**
	 * True for an object-alias binding declared with the `ref` keyword
	 * (`ref Box q = p`, STRUCT_PLAN_3 Phase A). A ref binding is not
	 * reassignable and cannot be moved; mutation through it requires the
	 * source binding to be `var`.
	 */
	is_ref_binding?: boolean;
	/**
	 * For a `ref` binding, the name of the source variable it aliases
	 * (`p` in `ref Box q = p`). Used to enforce the A3 mutation rule: a
	 * mutation through the alias requires the source to be `var`.
	 */
	ref_source?: string;
	/**
	 * A `ref` binding to a container or lock SLOT (`ref x = list.at(i)`,
	 * a `with` binding): the alias addresses storage another value owns, so
	 * an assignment through it — a scalar, a string or a whole struct —
	 * replaces the value in the slot, and the binding keeps naming the slot.
	 */
	is_slot_borrow?: boolean;
	/** The binding a `with(x) (ref v)` block lends (parse_with). */
	is_with_binding?: boolean;
	/**
	 * Scope depth of the `with` block whose locked value this binding points
	 * into: the `with` binding itself, or a `ref`/`view` local taken from it
	 * (`ref first = q.at(0)`, `for ref x of q`). It can't be returned as a
	 * borrow, assigned to a view declared outside the block, or captured
	 * (utils/lock_borrow.ts).
	 */
	lock_depth?: number;
	/**
	 * True for the for-of ELEMENT-BORROW loop binding (the desugar's
	 * `is_ref_binding` slot alias over `container.slot_ptr(i)`). It is a
	 * READ alias: the loop variable stays const-deep like the owning copy
	 * it replaces, so field/compound writes through it keep the
	 * "Assignment to const" rejection (carved out of the A3 mutation rule,
	 * which sanctions writes only through user-written `ref` aliases).
	 */
	read_only_borrow?: boolean;
	/** The item a plain `for x of xs` binds, or a name `for [k, v] of map`
	 *  does: never assigned (`for ref x` makes a writable one). */
	is_loop_item?: boolean;
	/** A loop item over a `Map` or `Set`, which have no `for ref`. */
	is_slot_walk_item?: boolean;
	/** The `for ref x of xs` item: a writable borrow of the element the
	 *  loop is visiting. A write through it changes that slot, which the
	 *  loop's freeze on `xs` (no push, set, or other change) allows. */
	is_writable_loop_borrow?: boolean;
	/**
	 * Block scope depth at which this variable was declared (status.scope_depth
	 * when pushed). Used by borrow-lifetime checking.
	 */
	decl_depth?: number;
	/**
	 * Bound to a closure that captures a started task (or to another such
	 * binding): moving it on is checked like moving the task itself
	 * (async_scoped_escape.ts).
	 */
	holds_async_scoped?: boolean;
	/**
	 * True for module-scope (file-global) `const`/`var` declarations. Such
	 * values are accessible from any function — including nested ones — because
	 * the backends emit them at file scope, so referencing one is NOT a closure
	 * capture. Only locals/params of an *enclosing* function are captures.
	 */
	is_global?: boolean;
	/**
	 * A root declaration's hoisted placeholder (`gather_top_level_consts`),
	 * pushed before the statement walk reaches the declaration itself. A
	 * parameter may share its name: only a declaration already walked is in
	 * scope for the "Parameter already declared" guard.
	 */
	is_hoisted?: boolean;
	/**
	 * For borrowed class references (taken from a field access): the scope depth
	 * at which the borrow was created. The borrow may not be assigned/returned
	 * to a variable declared at a shallower depth (decl_depth < borrow_depth).
	 */
	borrow_depth?: number;
	/**
	 * For child-group borrows (a class reference taken from an owner's contents
	 * — a container element via `.at`/`.pop`, or a class field): the ultimate
	 * owner variable this borrow is rooted in. Used to invalidate the borrow
	 * when the owner is mutated (ref self / var self call), since the mutation
	 * may free or displace the contents the borrow points into.
	 */
	borrowed_from?: string;
	/**
	 * The field path (excluding the owner root) a child-group borrow was
	 * taken through (FIELD_EFFECTS.md): `h.data` stamps "data",
	 * `z.animals.at(i)` stamps "animals", `a.b.c` stamps "b.c". A variable
	 * that re-borrows another borrow inherits its path. Declared-set
	 * invalidation matches against this path: a mutator declaring
	 * `{ data }` poisons exactly the borrows whose path is `data`
	 * (or a path through it, `data.x`), leaving sibling-field borrows live.
	 * Unstamped borrows (method-return borrows off a bare receiver — no
	 * field in the path) are always invalidated conservatively.
	 */
	borrowed_via?: string;
	/** Further owners the borrow may point into; read them all with `edges_of`. */
	more_borrows?: BorrowEdge[];
	/**
	 * True once the owner named by `borrowed_from` has been mutated; reading the
	 * borrow thereafter is rejected. Cleared when the variable is re-assigned
	 * (re-borrowed or re-owned).
	 */
	borrow_invalidated?: boolean;
	/** The owner whose change invalidated it, for the message. */
	invalidated_by?: string;
	/**
	 * True for an ELEMENT BORROW (`ref T x = container.at(i)` → the slot
	 * pointer, the for-of desugar's loop binding, or a pure element-borrow
	 * accessor read — see `is_element_borrow_value`): the value is a pointer
	 * INTO the container's slab, not a separately-lived class instance. The
	 * owner's REASSIGNMENT destroys the displaced container eagerly (the old
	 * slab is freed), so these are poisoned by the reassignment path — unlike
	 * class child-group borrows, which deferred reclamation keeps valid.
	 */
	is_element_borrow?: boolean;
	/**
	 * True when this struct value's `view T` fields hold borrows taken from
	 * other variables (see `view_field_owners`). Drives escape checking:
	 * the instance may not be returned (unless every borrow roots at `self`)
	 * or assigned to an outer scope, since its bytes carry non-mv slices.
	 */
	has_view_borrows?: boolean;
	/**
	 * For a struct value with `has_view_borrows`: the owner variables its view
	 * fields currently borrow from. Reassignment/mutation of any owner
	 * invalidates the instance's view fields (recorded in CheckStatus.
	 * invalidated_view_structs); reading a view field afterwards is rejected.
	 */
	view_field_owners?: Set<string>;
	/** The paths borrowed below each of `view_field_owners`; none recorded = unknown. */
	view_field_paths?: Map<string, string[]>;
	/** How many loops deep the value was last assigned (loop_borrows.ts). */
	retaken_depth?: number;
	/** The same for its `view` fields, by name. */
	retaken_fields?: Map<string, number>;
	/**
	 * Precise companion of `view_field_owners`: the owner variable each
	 * INDIVIDUAL view field currently borrows from (`first` → "a"). Recorded
	 * only when every dependency is attributable to a field — direct
	 * `root.field = …` stores and constructor arguments whose struct could be
	 * resolved (view_fields.ts). Embedded merges and unresolvable shapes mark
	 * `view_field_unattributed_owners` instead. Drives per-field invalidation:
	 * mutating source `a` poisons only the fields recorded with `a`
	 * (CheckStatus.invalidated_view_fields); sibling fields sourced from other
	 * variables stay readable.
	 */
	view_field_source_of?: Map<string, string>;
	/**
	 * Owners folded into `view_field_owners` WITHOUT field attribution
	 * (embedded struct stores, constructor shapes that could not be resolved
	 * per field). A mutation of any of these keeps today's wholesale struct
	 * poisoning — every view field of the instance is rejected.
	 */
	view_field_unattributed_owners?: Set<string>;
	/**
	 * For Buffer variables: the minimum guaranteed capacity, established by
	 * calls to grow_int(N)/alloc_int(N)/alloc(N). Used to verify compile-time
	 * `i < buf.cap` constraints after a known-size allocation.
	 */
	known_min_cap?: number;
	/**
	 * Bounds keyed by the full dotted path they were established for (e.g.
	 * "p.a" from a field-referencing out-contract `out.a < xs.length`
	 * substituted onto the binding `p`). Shared bound arrays cannot
	 * distinguish WHICH field of `p` a bound constrains, so dotted-path
	 * bounds recorded here stay precise: an access argument `p.a` carries
	 * exactly the bounds proven for "p.a", and `p.b` sees none of them.
	 */
	path_bounds?: Map<string, PathBounds>;
	/**
	 * True for a function parameter (as opposed to a local declaration). A
	 * mv-capture of a parameter is deferred (the callee's own cleanup still
	 * runs) — see check/utils/captures.ts.
	 */
	is_param?: boolean;
	/**
	 * True for a `mv T` parameter (owned by the callee). A `mv` parameter
	 * may be mv-captured into a closure; the callee's param cleanup then
	 * honours the transfer.
	 */
	is_moved?: boolean;
	/**
	 * For a func-typed value: true when the slot holds a capturing closure
	 * (a HEAP env + descriptor, `owned = 1`) rather than a static/capture-free
	 * descriptor. Such a value is MOVE-ONLY (CLOSURE.md Phase 2c): storing,
	 * returning, assigning, or mv-capturing it invalidates the source.
	 */
	owns_closure?: boolean;
	/** For a func-typed local: its declaration (carries the ownership stamps). */
	closure_decl?: import("../nodes/DeclarationNode.ts").default;
	/**
	 * For function-typed variables: the parameter types from the declared
	 * function signature. Used to infer parameter types on a lambda assigned
	 * later (e.g. `adder = (a, b) => a + b`).
	 */
	func_params?: { name: string; type: Type; is_moved?: boolean }[];
	/**
	 * For function-typed variables: the declared return type.
	 */
	func_return_type?: Type;
	/**
	 * Devirtualization tracking (PERF_PLAN item 11): for a trait-typed local
	 * declared with a direct constructor call of one known conforming struct,
	 * that struct's name. Set only when a whole-function scan proved the name
	 * is never rebound anywhere in the function (no assignment, swap, or
	 * `ref`-argument pass — any of those could change the concrete conformer),
	 * so method resolution may stamp a direct call on this binding. Never set
	 * for globals (any function may rebind them) or params.
	 */
	concrete_struct?: string;
}
