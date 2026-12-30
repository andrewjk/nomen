import type { ErrorCode } from "../error_codes.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import StructNode from "../nodes/StructNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import Type from "../nodes/Type.ts";
import type { StructGlobal } from "./utils/struct_global.ts";

/** The name-keyed ownership trackers as they were when a frame was entered,
 *  by tracker. */
export interface OwnershipFrame {
	sets: Map<string, Set<string>>;
	maps: Map<string, Map<string, unknown>>;
}

/** The array sets of a scope, set aside while a scope inside it is built. */
export interface ScopeArrays {
	heap_array_vars: BuildStatus["heap_array_vars"];
	stack_array_vars: BuildStatus["stack_array_vars"];
	stack_array_lengths: BuildStatus["stack_array_lengths"];
}

export default interface BuildStatus {
	root: BaseNode;
	structs: StructNode[];
	traits: TraitNode[];
	enums: EnumNode[];
	bitsets: BitsetNode[];
	/**
	 * Top-level (root-scope) non-primitive `const` declarations, keyed by
	 * name. These are inlined at every use site by `build_value_node` rather
	 * than emitted as file-scope globals — the initializer is typically a
	 * struct constructor call, which is not a valid file-scope constant
	 * expression in C and would be bare instructions at module scope in
	 * aarch64. Populated once at root build.
	 */
	top_level_consts?: Map<string, DeclarationNode>;
	headers: string;
	code: string;
	/** Source-level debug info state (docs/DEBUGGING.md); set when the
	 *  build's `debug` option is on. */
	debug?: import("../build_common/debug_info.ts").DebugState;
	/** aarch64: where the user called the library method being built in place, for
	 *  its panics (utils/emit_panic.ts). */
	inlined_at?: string;
	/**
	 * aarch64-only. Chunked-buffer internals for `code` (see
	 * build_aarch64/utils/code_buffer.ts): the emitter appends through
	 * `emit_asm`, which tracks the buffer's newline tail so the per-line
	 * guards never peek (and never flatten) the accumulated text. Installed
	 * per build in build(); the property is undefined when the buffer isn't
	 * installed (C backend) and every helper falls back to raw string ops.
	 */
	asm_code_state?: import("../build_aarch64/utils/code_buffer.ts").AsmCodeState;
	/**
	 * Which translation unit this build is emitting, for the System-lib
	 * tiering split:
	 * - "all" (default/undefined): emit everything into one TU (the
	 *   historical single-translation-unit behaviour).
	 * - "system": emit only non-generic-System definitions (the stable
	 *   runtime that can be precompiled once into a shared object).
	 * - "user": emit everything else (user code + generics instantiated
	 *   with user types + the program's literals/vtables).
	 * Set by build(); consulted by build_block_node (to skip nodes of the
	 * wrong origin) and the build.ts/build_root_node tail (to route runtime
	 * helpers + declarations).
	 */
	emit_mode?: "all" | "system" | "user";
	/**
	 * User-TU builds only (set by build_split): whether the system TU emitted
	 * the WeakHandle registry definition. When false, the user TU's class
	 * destroys must define the registry themselves — the System library may
	 * hold no classes at all (STRUCT_PLAN_3 Phase R), so the declaration can
	 * no longer rely on a system-side class destroy pulling it in.
	 */
	system_defines_weak_runtime?: boolean;
	/**
	 * When set (user-TU builds), struct names that are defined in the
	 * precompiled system.o. `is_system_definition` uses this to decide which
	 * structs the user TU must emit itself (anything NOT in this set) vs.
	 * reference from system.o — so a generic/tuple the canonical didn't
	 * instantiate is generated per-test instead of left undefined.
	 */
	system_struct_names?: Set<string>;
	/** aarch64: the structs this TU emitted (BuildResult.emitted_struct_names). */
	emitted_struct_names?: string[];
	/**
	 * File-scope C code emitted to the companion file before function bodies.
	 * Used for pool infrastructure, type definitions, and `#scope: file` raw
	 * blocks that need to appear at file scope rather than inline.
	 */
	file_scope_c?: string;
	/**
	 * C-backend lambda definitions (anonymous functions used as values —
	 * call arguments, declaration/assignment initializers). C may not nest a
	 * function definition inside an expression, so build_lambda_value
	 * buffers each definition here; build_root_node flushes the buffer at
	 * file scope after the statement walk (main.h carries the prototypes, so
	 * definition order among file-scope functions is irrelevant).
	 */
	lambda_definitions?: string;
	/**
	 * `<Box_T>_box_clone` helper definitions (the Box-in-container fix: the
	 * load deep-copy clones a `Box<T>` FIELD's wrapper). C may not nest a
	 * function definition inside the struct-method body being emitted, so
	 * build_c/utils/box_clone.ts buffers each definition here; build_root_node
	 * flushes the buffer at file scope after the statement walk (headers carry
	 * the prototypes). aarch64 uses the same field for the asm helper's text,
	 * flushed by build.ts after the statement walk.
	 */
	box_clone_definitions?: string;
	/** Box monos whose `<Box_T>_box_clone` helper this TU already emitted. */
	emitted_box_clones?: Set<string>;
	/**
	 * `<Enum>_<case>_init_take` definitions (the enum-payload in-place
	 * tranche, PERF_PLAN item 7): a stamped case construction's producing
	 * call results ARE the payloads, so the take variant assigns string
	 * payloads raw instead of strdup'ing them (every other payload copies
	 * exactly like `_init`). Discovered at construction sites — function
	 * bodies — so C may not nest the definition there: buffered like
	 * `box_clone_definitions` and flushed at file scope by build_root_node
	 * (headers carry the prototypes). Deduped per TU via
	 * `emitted_enum_case_takes`.
	 */
	enum_case_take_definitions?: string;
	/** `<Enum>_<case>` pairs whose `_init_take` this TU already emitted. */
	emitted_enum_case_takes?: Set<string>;
	/**
	 * Closure support (CLOSURE.md). A func-typed VALUE is a
	 * `struct nomen_closure *` — { code, env, owned }. These flags/buffers
	 * back the descriptor ABI: the struct definition is emitted once per TU;
	 * thunk definitions (named functions used as values — a thunk forwards
	 * `(env, args…)` to the real function, whose signature is unchanged)
	 * buffer here and flush at file scope next to lambda_definitions; the
	 * descriptor map memoizes one static descriptor per target per TU.
	 */
	closure_runtime_emitted?: boolean;
	closure_definitions?: string;
	closure_descriptors?: Map<string, string>;
	/**
	 * Active closure env while building a lambda body (CLOSURE.md Phase 2):
	 * captured name → the C lvalue expression that reads it (`_env->name`).
	 * Names shadowed by the lambda's own params/locals are excluded at the
	 * lookup site.
	 */
	closure_env?: Map<string, string>;
	/**
	 * aarch64 closure capture env (CLOSURE.md Phase 2): the frame slot
	 * holding the current lambda's env pointer, and each capture's field
	 * offset within it (8 bytes each, scalar captures).
	 */
	closure_env_slot?: number;
	closure_env_offsets?: Map<string, number>;
	/** Env struct typedefs already emitted (per TU, by struct name). */
	closure_env_types?: Set<string>;
	/**
	 * Module-level statements that cannot live at C file scope (an `async`
	 * block, an expression statement, a `var` whose initializer is a call —
	 * none are valid file-scope C) collected by build_block_node's root scan.
	 * build_function_node splices them into `main`'s body as a prologue (in
	 * source order), where their declarations become scoped locals freed at
	 * main's exit.
	 */
	module_init_statements?: BaseNode[];
	/**
	 * Functions whose bodies are compiled as C (via companion-C `#c` blocks).
	 * Each entry records the function node, mv struct (if any), and the
	 * concatenated raw C code — used to generate the companion file.
	 * `bridge_c_abi` relocates the C body under a `_c` label so the aarch64
	 * side can emit an ABI thunk under the bare name (floats x↔d file).
	 */
	/**
	 * Release C builds: user functions are declared `NOMEN_LOCAL` (internal
	 * linkage when the program is one translation unit), so clang may
	 * inline a single-call function and drop it. `local_functions_used`
	 * records that a declaration took the prefix.
	 */
	local_functions?: boolean;
	local_functions_used?: boolean;
	c_companion_functions?: {
		func: FunctionNode;
		struct_name?: string;
		raw_code: string;
		bridge_c_abi?: boolean;
	}[];
	/**
	 * Build errors (e.g. missing arch block for the target architecture).
	 */
	/** Backend failures; a code-less one is reported as `internal_backend_error`. */
	build_errors?: { code?: ErrorCode; message: string; start: number }[];
	/**
	 * Declarations that were made in the current scope and will need to be freed
	 */
	scoped_declarations: DeclarationNode[];
	/**
	 * Stack of every active scope's `scoped_declarations` frame (bottom = the
	 * enclosing function). Each scope-creating construct (function, if/else,
	 * while, for, switch-case) pushes the fresh `[]` it assigns to
	 * scoped_declarations, and pops it on exit. This lets break/continue
	 * reclaim declarations from the current scope AND all enclosing scopes up
	 * to the loop body before jumping — mirroring aarch64's
	 * emit_cleanup_to_loop_depth. Without it, `break` would leak every
	 * declaration in scopes it jumps out of (the scope-exit auto_free runs
	 * after the jump and is dead code).
	 */
	c_scope_stack?: DeclarationNode[][];
	/**
	 * Cleanups a jump out of the current position must run besides the scope
	 * frames' declarations: a match over a call result owns a scrutinee temp
	 * that is reclaimed at the match's end, so a `return` (or a `break`/
	 * `continue` leaving the loop the match sits in) inside an arm frees the
	 * arm's payload here. `loop_depth` is the c_loop_frame_depth length when
	 * the entry was pushed — a break/continue runs only the entries pushed
	 * inside its own loop. `owner` names the function body that pushed it
	 * (C: current_function_name; aarch64: function_return_label) — an
	 * inlined method or nested function built meanwhile never runs it.
	 */
	exit_reclaims?: { emit: () => void; loop_depth: number; owner?: string; match?: number }[];
	/** The matches the return being built hands a payload over from (ReturnNode.hands_over_matches). */
	return_skip_matches?: Set<number>;
	/**
	 * Stack of frame indices (into c_scope_stack) marking each enclosing loop's
	 * BODY frame. break/continue free frames from the top down to (and
	 * including) the topmost entry here, then jump.
	 */
	c_loop_frame_depth?: number[];
	/**
	 * How many C `switch` statements (a lowered `match`) enclose the current
	 * position, and per enclosing loop the count at its start plus the label
	 * a `break` jumps to when a `switch` sits between it and the loop — a
	 * plain C `break` there would only leave the `switch`. The loop emits
	 * the label after its closing brace (pop_c_loop_frame).
	 */
	c_switch_depth?: number;
	/** `nursery_depth` is `nursery_stack.length` at the loop's entry: a
	 *  `break`/`continue` cancels and joins every nursery opened since. */
	c_loop_breaks?: { switch_base: number; label?: string; nursery_depth?: number }[];
	/**
	 * Stack of write-back callbacks for enclosing `for ref x of arr` loops.
	 * Each callback emits the code that persists the (possibly mutated) loop
	 * variable back into its array slot. break/continue invoke the top entry
	 * before jumping so mutations aren't lost on early exit. undefined for
	 * non-ref loops.
	 */
	loop_writebacks?: ((() => void) | undefined)[];
	/**
	 * Per enclosing loop, the `for … of` update clause a `continue` must run
	 * before jumping: it is emitted at the end of the body, which `continue`
	 * skips. undefined for `while` loops (their C `for` header runs it).
	 */
	loop_updates?: (BaseNode | undefined)[];
	/**
	 * `for ref` item names currently borrowing their array slot (a true
	 * element borrow — the item is a `T*` to the slot, registered in
	 * function_ref_params). A string store through such an item must
	 * reclaim the displaced row before overwriting: rows are heap-owned by
	 * the array literal, unlike an ordinary `ref string` param whose
	 * caller-side ownership is unknown. Restored with the loop body.
	 */
	loop_ref_borrow_items?: Set<string>;
	/**
	 * Per-function set of string variable names that are reassigned ONLY to
	 * borrowed values (e.g. `filename = init.args.at(1)`). For such a
	 * variable, `var string x = "literal"` skips strdup'ing the literal — the
	 * variable never owns a heap value, so a pre-emptive copy would leak when
	 * the borrow branch isn't taken. Populated by scan_borrow_only_strings at
	 * function entry; reset per function.
	 */
	c_borrow_only_strings?: Set<string>;
	/**
	 * Old class instances displaced by variable reassignment (`h = Holder(...)`)
	 * whose reclamation is deferred to scope exit. Eagerly freeing them at the
	 * reassignment would invalidate borrows of the old value's fields (e.g.
	 * `var Box b = h.c; h = Holder(...)` must keep `b` valid until scope exit).
	 * Mirrors aarch64's anchor-slot deferred reclamation. Each entry is a temp
	 * C pointer (declared inline at the reassignment, in the same C block as
	 * the scope-exit free) plus its class name and nullability. Saved/restored
	 * per scope alongside scoped_declarations.
	 */
	deferred_frees?: {
		temp: string;
		struct_name: string;
		is_nullable: boolean;
	}[];
	interpolate_string_counts: Set<number>;
	/**
	 * Writer-form interpolation (PERF_PLAN items 10/8 remainder): the FULL
	 * names of the kind-suffixed interpolation helpers this TU calls
	 * (`_string_interpolate_2_ds` — per-argument kinds after the arity).
	 * Each mix is emitted as a C-static helper in the TU that uses it (the
	 * system TU cannot enumerate mixes, so — unlike the unsuffixed arities
	 * 1..7 — no cross-TU resolution exists).
	 */
	interpolate_mixed: Set<string>;
	return_assign?: string;
	/**
	 * Set while a controlling expression (an if/while condition) builds: a
	 * value-position `if`/`match`/`switch` met there has no join target and
	 * becomes a statement expression (see build_flow_value_expr).
	 */
	in_condition?: boolean;
	/**
	 * aarch64: the local `const` arrays of literals the function being built
	 * laid out as static data under their own names. The function's text and
	 * data rename them to a function-unique label when it is flushed, so two
	 * functions' `const codes = [...]` (or a function named `codes`) don't
	 * collide.
	 */
	local_data_labels?: Set<string>;
	/**
	 * The byte size of the return_assign join slot (16 for a fat string, 8
	 * for scalars/pointers). The branch-result store (build_let_node /
	 * build_return_node) needs it to store BOTH halves of a fat string — the
	 * join name is not in scoped_declarations (the match arms swap the frame
	 * out), so find_var_size alone would return 8 and drop the len half.
	 */
	return_assign_size?: number;
	/**
	 * Set (to the byte size) while building the branches of a STRUCT-typed
	 * match/switch/if EXPRESSION joined into a struct-kind slot (a value
	 * struct, mv struct, or enum-with-data destination): struct-valued arm
	 * expressions leave the value's ADDRESS in x0 (a constructor's sret
	 * temp, a case-construction temp, a bare struct variable's slot), so
	 * the branch store is an address + struct copy rather than a width
	 * store. Consumed by build_let_node on the aarch64 backend.
	 */
	return_assign_struct_size?: number;
	/**
	 * C backend. The nullable-slot `_has` flag lvalue the current join's arms
	 * must write (a nullable-typed arm set joined per-arm: each arm stores the
	 * value into return_assign AND its own null-ness into this flag — a null
	 * literal arm writes the flag only). Set by the nullable-slot assignment
	 * arm in build_assignment_node; consumed by build_let_node.
	 */
	return_assign_flag?: string;
	/**
	 * aarch64 only. The stack offset of the nullable-slot `_has` flag slot the
	 * current join's arms must write — the offset twin of return_assign_flag
	 * (C writes a named lvalue, aarch64 a frame slot). Set by the nullable
	 * local/field assignment arms in build_assignment_node; consumed by
	 * build_let_node.
	 */
	return_assign_flag_offset?: number;
	/**
	 * Set while building the branches of a string-typed match/switch/if
	 * EXPRESSION whose branches are mixed (at least one produces a fresh owned
	 * heap string, e.g. an interpolation): every non-owned branch value
	 * (literal, bare variable, field borrow, container borrow) is strdup'd at
	 * its assignment to the return_assign target so the join variable
	 * uniformly owns its result and can be freed once at scope exit. Set by
	 * build_declaration_node / build_return_node on both backends; consumed by
	 * build_let_node.
	 */
	join_needs_owned_string?: boolean;
	/**
	 * Join variables (match/switch/if-as-expression results) normalized to
	 * own their string result per-branch (see join_needs_owned_string): the
	 * inferred type may claim `static` (a literal branch wins the is_static
	 * merge), so auto_free needs this explicit record to free them at scope
	 * exit. Unlike owned_string_vars this contains ONLY normalized joins.
	 */
	string_join_owned_vars?: Set<string>;
	function_param_regs?: Map<string, string>;
	function_param_vars?: Set<string>;
	/**
	 * aarch64 only. The current function's aarch64 raw param-reload
	 * plan (see build_aarch64/utils/raw_reload.ts): a raw asm block spliced
	 * anywhere other than the body's entry point must reload its parameters'
	 * entry ABI registers from the prologue homes before its first
	 * instruction. Each prologue builder installs a plan around its body
	 * build and restores the enclosing one after (nested/inline builds must
	 * not splice the outer function's reloads into their own raw blocks).
	 */
	raw_param_reloads?: import("../build_aarch64/utils/raw_reload.ts").RawParamReloadPlan;
	/**
	 * The current function's/method's parameter types (aarch64), recorded at
	 * prologue time. Loop promotion resolves a candidate with no scoped
	 * declaration and no body declare record (i.e. a parameter) through this
	 * map so FLOAT params ride the float register pool — the legacy ""→int
	 * default claimed an x-register floats never use, starving both pools
	 * (mandelbrot's mbrot ci/cr). Nested function builds reset and restore it
	 * alongside the other param-tracking sets.
	 */
	function_param_types?: Map<string, Type>;
	/**
	 * Every declared local's type for the current function (aarch64),
	 * recorded by the declaration builder in build order. Loop promotion
	 * consults it when a candidate resolves through NO scoped_declarations
	 * frame: an `async { }` block swaps in a fresh declaration list, so an
	 * OUTER local is invisible to the frame lookup — without this registry
	 * a `string` fell through to the ""→int default and its 16-byte fat pair
	 * promoted as an 8-byte scalar, so only the ptr half round-tripped and
	 * the len half was read from an unrelated register. Reset and restored
	 * per function/inline expansion like function_param_types.
	 */
	function_local_types?: Map<string, Type>;
	function_ref_params?: Set<string>;
	/**
	 * The `ref string` parameters the function may store to more than once, and
	 * where it keeps the pointer it was passed (ref_string_restores): a C local,
	 * or an aarch64 frame offset. Any other string it replaces is its own.
	 */
	ref_string_entries?: Map<string, string | number>;
	/**
	 * Names of the current function's/method's `view T` parameters. On C
	 * these are nomen_view locals; on aarch64 they live as (ptr, len) stack
	 * pairs. Used to recognize bare view-param names as view VALUES at call
	 * sites and declarations (an owned→view conversion must not wrap them).
	 */
	function_view_params?: Set<string>;
	/**
	 * Variables and parameters whose type is a `class` (heap-allocated).
	 * Class-typed slots are emitted as pointers in C and use `->` for field
	 * access, but — unlike `function_ref_params` entries — they must NOT be
	 * dereferenced with `*` at value-use sites (the pointer itself IS the
	 * value; `var q = p` copies the pointer to create an alias).
	 */
	class_vars?: Set<string>;
	/**
	 * Scope snapshots for `class_vars` (C backend): enter_c_scope pushes the
	 * enclosing set and installs a COPY, leave_c_scope restores it — the
	 * same copy-on-enter treatment the aarch64 backend gives
	 * `stack_offsets_frames` / `trait_class_frames`. The set is name-keyed,
	 * so without per-scope copies a class-backed local's entry outlived its
	 * scope and poisoned a same-named variable in a sibling scope (e.g. a
	 * `void *`-backed `var T s = Dog()` followed by a `struct Drone`-backed
	 * `var T s = Drone()`: the sibling's vtable dispatch read the stale
	 * entry and passed the struct by value where a pointer was expected).
	 */
	class_vars_frames?: Set<string>[];
	/** C only. The array sets of each enclosing scope (enter_c_scope). */
	array_vars_frames?: ScopeArrays[];
	/**
	 * AARCH64-BACKEND ONLY. Scope frames for trait-typed LOCAL variables
	 * whose concrete storage matters to dispatch:
	 *
	 *  - `name → trait` — the local's concrete storage is a `class` instance
	 *    (`var Speaker s = Dog()`): the slot holds a POINTER to the heap
	 *    instance, so vtable dispatch must dereference it once, and
	 *    reassignment reclaims the displaced instance via the trait's
	 *    `<Trait>_destroy` shim + free.
	 *  - `name → null` — a trait-typed local backed by inline (value-struct)
	 *    storage exists in this frame under this name: it must BLOCK any
	 *    inherited class-backed binding (an outer sibling's stale binding
	 *    would deref the inline struct's first field as a vtable pointer).
	 *
	 * One frame per scope, copy-on-enter (see enter_scope_frame), so an
	 * inner scope's re-binding dies with its frame and reads resolve to the
	 * enclosing binding afterwards — the same treatment
	 * `register_allocations` gets. The C backend does not use this: its
	 * record lives on the DeclarationNode (`trait_class_trait`), which is
	 * scope-correct by construction (a name-keyed body-global entry there
	 * poisoned same-named variables in sibling/shadowing scopes, emitting
	 * `<Trait>_destroy(v)` for int/string elements — invalid C).
	 */
	trait_class_frames?: Map<string, string | null>[];
	/**
	 * Trait handles declared at root scope (`is_module_init`), keyed by name →
	 * trait. Unlike `trait_class_frames` (per-body, reset at each function),
	 * a global's binding must be visible from EVERY function, so it lives in
	 * this body-global map. `trait_class_for` falls back to it — without the
	 * fallback, dispatch from a non-main function reads `&symbol` as the
	 * instance and dereferences its first word as a vtable (crash).
	 */
	trait_class_globals?: Map<string, string>;
	/** aarch64: root `var string` globals, whose module storage holds the
	 *  16-byte fat pair (every store to one writes both halves). */
	string_globals?: Set<string>;
	/** C: root `var` globals that own a struct value (utils/struct_global.ts). */
	struct_globals?: Map<string, StructGlobal>;
	/**
	 * `ref` class parameters, emitted as double pointers (`struct T **`). The
	 * call site passes the address of the caller's pointer slot so the callee
	 * can reassign the caller's variable and reclaim the old instance. Use
	 * sites dereference once (`(*name)`); reassignments write `*name = ...`.
	 * Mirrors the aarch64 backend's `ref_class_slots`.
	 */
	ref_class_params?: Set<string>;
	/** Type of each `ref` class param, keyed by C name (see ref_class_params). */
	ref_class_param_types?: Map<string, import("../nodes/Type.ts").default>;
	/**
	 * `ref` trait parameters, emitted as pointers to the caller's HANDLE slot
	 * (`void **` — a trait local stores a boxed handle). The call site passes
	 * `&slot` so the callee can reassign the caller's binding: the write-back
	 * boxes the new conformer and swaps the handle, reclaiming the displaced
	 * instance through the trait's `<Trait>_destroy` shim. Value uses inside
	 * the callee deref once (`*name` = the handle, the instance pointer) —
	 * the same spelling function_ref_params already produces, so only
	 * receiver sites (build_vtable_target) and the assignment path need this
	 * set. Mirrors the aarch64 backend's `ref_trait_slots`.
	 */
	ref_trait_params?: Set<string>;
	/** Type (the trait) of each `ref` trait param, keyed by C name (nullability rides on it). */
	ref_trait_param_types?: Map<string, import("../nodes/Type.ts").default>;
	/** Local variables declared as `var ref` (mutable aliases via pointer).
	 *  Reassigning one repoints the pointer rather than writing through it. */
	ref_local_vars?: Set<string>;
	/** `ref` locals initialized from an ELEMENT BORROW (a slot-load call —
	 *  `slot_ptr`/`get_ptr`): the alias names a container slot, so a scalar
	 *  assignment writes THROUGH to the slot (repointing to an rvalue would
	 *  strand the borrow). Struct borrows keep the repoint behavior. */
	ref_slot_vars?: Set<string>;
	/**
	 * When true, the next value-node build of a ref/var param should NOT be
	 * prefixed with `*` (i.e. the caller needs the pointer itself, e.g. to
	 * pass the address to another function or to a struct method).
	 */
	suppress_dereference?: boolean;
	/**
	 * When true, `self` refers to a local by-value variable (e.g. inside a
	 * custom #init body), not a pointer param. Prevents the `self → _self`
	 * rename in build_value_node.
	 */
	self_is_local?: boolean;
	self_is_ref?: boolean;
	function_array_params?: Set<string>;
	function_variadic_params?: Set<string>;
	function_return_label?: string;
	moved_class_params?: Map<string, string>;
	heap_array_vars?: Set<string>;
	/** aarch64: `heap_array_vars` locals whose buffer is a block of this frame
	 *  (DeclarationNode.stack_buffer): scope-exit cleanup frees their elements
	 *  but never the buffer. */
	stack_buffer_arrays?: Set<string>;
	/**
	 * For each registered NESTED-array variable (a heap outer buffer whose
	 * slots are row pointers — `type.elem` set), the variable's full nested
	 * `Type`. The recursive destroy walks (`emit_nested_heap_destroy` and
	 * the C row walk) need the elem chain to know how deep the rows go and
	 * what each innermost level owns; the plain `heap_array_vars` set only
	 * carries the name.
	 */
	heap_nested_array_types?: Map<string, Type>;
	/**
	 * Set while building a FILE-SCOPE fixed-size `string[]` literal
	 * initializer: static C initializers cannot call `nomen_str_dup`, so
	 * `build_array_values_node` lowers string-literal elements to static
	 * `{ ptr, len }` pairs instead of heap dups (globals own nothing and
	 * have no scope exit to free them).
	 */
	static_string_array_inits?: boolean;
	/**
	 * Stack (fixed-size) C arrays whose elements own heap data — i.e. the
	 * element type is `string`, a `class`, or a struct that needs destroying.
	 * The backing array itself is not malloc'd (it's a local C array), but each
	 * element was, so they must be freed element-by-element at scope exit.
	 */
	stack_array_vars?: Set<string>;
	/**
	 * For each registered stack array (see `stack_array_vars`), the C text of
	 * the element-count expression (e.g. `3L`), captured at declaration time so
	 * build_auto_free can emit a correct `for` bound without rebuilding the
	 * type's length node.
	 */
	stack_array_lengths?: Map<string, string>;
	heap_class_arrays?: Map<string, number>;
	/**
	 * For each LITERAL-initialized heap array whose element is an OWNING
	 * value struct, the element's struct name. The scope-exit walk destroys
	 * each element in place (its ctor strdup'd the owned string fields)
	 * before freeing the buffer. Literal initializers only: a call-produced
	 * array's element ownership belongs to the callee (e.g. `Array.with`
	 * byte-copies one seed into every slot, which must not be freed n times).
	 */
	heap_struct_arrays?: Map<string, string>;
	function_return_type?: Type;
	/** aarch64: the inlined free function being spliced returns a float (in d0). */
	inline_return_is_float?: boolean;
	/**
	 * When the current function returns a nullable struct value type, this
	 * holds the C name of the hidden out-parameter (`unsigned char *_ret_has`)
	 * the callee writes (0 for null, 1 for value). Set in build_function_node;
	 * read in build_return_node. The caller (build_function_call_node /
	 * build_declaration_node) materialises both the struct value and this flag.
	 */
	nullable_ret_has_param?: string;
	/**
	 * Set by a consumer that's about to build a function call returning a
	 * nullable struct value type. When set, build_function_call_node emits
	 * `&<name>` as the trailing `_ret_has` argument, writing the callee's
	 * null/non-null signal into the named local. The consumer reads the flag
	 * from that local after the call. When unset, the call is wrapped in a
	 * statement-expression with a throwaway flag temp (used by expression
	 * contexts that don't care about nullness).
	 */
	current_nullable_call_flag?: string;
	strings?: Map<string, string>;
	/** aarch64: string literals returned through a plain `out`, by label —
	 *  emitted into the returned-literal section (build_common/static_lit.ts). */
	static_literals?: Map<string, string>;
	float_literals?: Map<string, string>;
	/** `nursery_depth` (aarch64) is `nursery_stack.length` at the loop's
	 *  entry: a `break`/`continue` cancels and joins every nursery opened
	 *  since. */
	loop_labels?: {
		start: string;
		end: string;
		cleanup_depth?: number;
		nursery_depth?: number;
		/** aarch64: how many scope frames enclose the loop's own (the
		 *  frames a `break`/`continue` leaves are the ones after them). */
		frame_depth?: number;
	}[];
	heap_cleanup_stack?: {
		heap_strings: Set<string>;
		heap_slots: {
			offset: number;
			var_name?: string;
			/**
			 * When set, freeing this anchor slot at scope/return/break exit
			 * first runs the type's `#destroy` and field destroys (e.g. frees
			 * owned class fields). Used to defer reclamation of a class
			 * instance replaced by reassignment: the old instance stays alive
			 * (so borrows of its fields remain valid) until the scope ends.
			 */
			destroy_type?: string;
			destroy_type_args?: Type[];
			/**
			 * True when the slot holds a nullable class instance — the
			 * instance pointer may be 0 (null), so destroy/free must be
			 * guarded by a `cbz` to avoid dereferencing null.
			 */
			is_nullable?: boolean;
		}[];
		struct_decls: {
			name: string;
			type_name: string;
			type_args?: Type[];
			is_nullable?: boolean;
			/** The declaration, which is stamped a borrow carrier only after it
			 *  has been tracked. */
			decl?: { name: string; value?: unknown };
		}[];
	}[];
	struct_return_buffer?: string;
	/** The variable whose storage `struct_return_buffer` points at (a
	 *  declaration initializer's local) — re-emitted after argument
	 *  evaluation, because a struct-returning call ARGUMENT clobbers x8. */
	struct_return_buffer_var?: string;
	return_buffer_stack_offset?: number;
	/**
	 * aarch64 only. True while building a call whose sret destination has
	 * already been loaded into x8 by the surrounding context (a struct-typed
	 * declaration initialiser passes the local's address). The call emitter
	 * must not allocate its own `_call_ret_` temp or overwrite x8. Distinct
	 * from `struct_return_buffer` being set by the ENCLOSING function's own
	 * struct return — that case still requires the temp, because x8 is
	 * caller-saved and holds garbage by the time the call runs.
	 */
	call_x8_preset?: boolean;
	/**
	 * aarch64 only. Frame offset of a SPILLED sret destination for the
	 * current `call_x8_preset` window, used when the destination is not a
	 * nameable local — the in-place push slot (build_in_place_push.ts). The
	 * call emitter's post-`bl` re-presets reload x8 from here when
	 * `struct_return_buffer_var` is unset.
	 */
	call_x8_slot_offset?: number;
	/**
	 * aarch64 only. A method call that initializes a struct local, and the
	 * local's frame offset: the callee writes its result there, not into a
	 * temp to copy from. The call emitter sets `used` when it has.
	 */
	method_result_slot?: { call: object; offset: number; used?: boolean };
	/**
	 * aarch64 only. Struct/trait/enum-with-data params that did NOT get a
	 * callee-saved register (the x19..x22 pool was exhausted) and were spilled
	 * to a local slot. Under the by-address struct param convention the slot
	 * holds the POINTER to the caller's struct — emit_var_address must load
	 * the pointer (`ldr`), not take the slot's address (`add`).
	 */
	function_struct_param_slots?: Set<string>;
	/**
	 * aarch64 only. The scoped_declarations arrays of ENCLOSING scopes while
	 * an if/while/for/switch/match body is being built (each swaps in a fresh
	 * frame — see enter_scope_frame/exit_scope_frame). A `return` inside the
	 * body must clean up those outer frames' declarations too, and mv
	 * marking must recognize outer-scope locals.
	 */
	outer_scope_declarations?: DeclarationNode[][];
	/**
	 * aarch64 only. Declarations whose initializer is being built right now.
	 * A declaration joins its scope frame before its value is emitted, so a
	 * `return`/`break` inside that value (`const p = match r { case .fail(e)
	 * { return } ... }`) would otherwise reclaim the still-unassigned slot.
	 * Keyed by node, so a same-named local elsewhere is unaffected.
	 */
	in_flight_declarations?: Set<DeclarationNode>;
	/**
	 * aarch64 only. Saved stack_offsets maps of ENCLOSING scope frames (see
	 * enter_scope_frame/exit_scope_frame). Each frame builds against a COPY of
	 * the enclosing map so a declaration inside it (e.g. a shadowing `var x`)
	 * cannot clobber an outer same-named local's slot entry; exiting the frame
	 * restores the enclosing map. Without this, reads AFTER the frame resolve
	 * to the inner slot — diverging from the C backend (where the C compiler
	 * scopes the locals) and from the outer variable's actual storage.
	 */
	stack_offsets_frames?: Map<string, number>[];
	/**
	 * Scope snapshots of the name-keyed ownership trackers the aarch64
	 * scope-exit destroy consults (`heap_strings`, `heap_array_vars`, `moved`,
	 * …): enter_scope_frame pushes a copy of each, exit_scope_frame restores
	 * the entry of every name the frame DECLARED. Without it a block-local's
	 * entry outlived its block, so a same-named local of another type in a
	 * sibling block took the wrong destroy (a `List<int> m` freed as the
	 * earlier block's `string m`). Outer names the block only used keep any
	 * update the block made (a move inside the block stays a move).
	 */
	ownership_frames?: OwnershipFrame[];
	/**
	 * C only. Post-statement frees for VALUE-struct string fields released at
	 * a `mv` call site (the callee's store_T deep-copied them and the decl
	 * was spliced out of scoped_declarations). The call may sit inside a
	 * larger expression, so the frees are buffered here and appended by
	 * build_node once the statement is complete.
	 */
	pending_string_releases?: string[];
	/**
	 * C only. Deferred `_mv_owns_X = 1;` statements from `mv` call sites on
	 * owning `mv` value-struct locals. Like `pending_string_releases`, the
	 * call may sit inside a larger expression (a `return take(mv d)`), so the
	 * flag set is buffered and flushed at the statement boundary — and, for a
	 * `return` (whose emission skips the boundary flush), at the top of
	 * free_scoped_declarations before the reclaim runs.
	 */
	pending_mv_owns_sets?: string[];
	/** Heap `Array<T>` locals moved into an owner (a `mv` param) on some
	 *  path: the move clears the local (`a = NULL;` at the statement
	 *  boundary), so its scope-exit free is null-guarded instead of
	 *  dropped. */
	c_moved_heap_arrays?: Set<string>;
	/** aarch64: `mv Array<T>` params the callee owns (name → type), freed
	 *  at scope exit through the type-driven buffer walk. */
	owned_array_params?: Map<string, Type>;
	/**
	 * C only. Self-report from build_assignment_node's string-FIELD store
	 * path: its braced lowering (`{ …; field = temp; }`) is the statement's
	 * final emission, so the statement tail must skip the terminating
	 * `;\n`. Consumed (reset) on read by statement_ends_with_block — see
	 * utils/statement_tail.ts. The shape alone can't decide this (a scalar
	 * field store with the same AST ends `;\n`), hence the self-report.
	 */
	c_stmt_ends_block?: boolean;
	/**
	 * Depth counter for emit_field_overrides' synthetic assignment loop.
	 * Those assignments are mid-statement (terminators are appended around
	 * them), so the string-field store path must not self-report
	 * `c_stmt_ends_block` from inside one.
	 */
	c_field_override_depth?: number;
	/**
	 * aarch64 only. VALUE-struct locals whose `string` field was assigned a
	 * heap-owned value ("var.field" keys, e.g. "u.text"). Value-struct string
	 * fields are NOT freed by the struct destroy (they may be rodata from
	 * construction), so ownership is tracked per assignment: the recorded
	 * fields are released at scope exit — including when the struct was
	 * `mv`-stored into a container (store_T strdups its own copy, so the
	 * source's heap string is otherwise abandoned). Cleared when the struct
	 * is returned (the sret byte-copy transfers the string pointers).
	 */
	heap_string_fields?: Set<string>;
	/** aarch64: fields moved out of an owned PARAMETER (a partial move,
	 *  `mv p.field`), by param name — per function. Locals are keyed by
	 *  their declaration (build_common/partial_moves.ts). */
	partial_param_moves?: Map<string, Set<string>>;
	/**
	 * `self.<field>` keys already assigned inside the current custom `#init`
	 * body. A custom init starts from a fresh `malloc` — the fields hold
	 * garbage until first written, so the FIRST write to a field must not
	 * run the displaced-value destroy/free (it would reclaim uninitialized
	 * memory). Later writes displace a real value and reclaim normally.
	 */
	init_assigned_fields?: Set<string>;
	/**
	 * `self.<field>` keys whose DEFAULT seed was already reclaimed inside the
	 * current custom `#init` body (both backends). Defaulted fields are seeded
	 * before the body runs; the body's first write to the field displaces that
	 * seed — when the default is a heap-mv expression it must be freed
	 * ahead of the store (a raw pair store would orphan it). Later writes
	 * displace values whose ownership the init cannot know and keep the
	 * status quo. Reset per constructor overload next to init_assigned_fields.
	 */
	init_default_reclaimed_fields?: Set<string>;
	function_data?: string;
	nested_functions?: string;
	stack_size?: number;
	stack_offsets?: Map<string, number>;
	string_literal_names?: Set<string>;
	/** Variable name → data label of a function-local folded string. Each
	 *  declaration gets its own label, so two functions (or two scopes) that
	 *  both fold a `var string r` don't share one `r:` symbol. Names absent
	 *  here (module-scope folds) use the variable name as the label. */
	string_literal_labels?: Map<string, string>;
	/** Label → runtime byte length for folded/named string literal data
	 * (the fat string's len half is a compile-time constant — no strlen). */
	string_literal_lengths?: Map<string, number>;
	audit?: boolean;
	/** `--trace`: hook the program's own functions (build_common/trace.ts). */
	trace?: boolean;
	/** The traced functions: emitted label → the name to report. */
	trace_functions?: Map<string, string>;
	/** FP-reassociation opt-in (build `fast_math`): float loop reductions
	 *  may vectorize under NEON (results may differ in the last ulp). */
	fast_math?: boolean;
	/** A release build (build `optimize`). */
	optimize?: boolean;
	/** Destination hint (ASM_PLAN_2 tranche C): when set to a promoted
	 *  d-register, the ROOT float operation of an assignment RHS emits
	 *  directly into it instead of d0 + writeback fmov. Consume-once: the
	 *  root op clears it so nested sub-operations never write the target
	 *  (RHS reads of the target need the old value until the final fused
	 *  instruction, which reads its sources before writing). */
	float_dest_hint?: string;
	/** Loops whose bodies (transitively) contain a vector-plannable loop —
	 *  their bracket promotions must keep off the NEON pin pool x11-x15
	 *  (the pins are live across the whole body). Computed once per
	 *  function at allocation time; see neon_plan.collect_vector_scratch_loops. */
	vector_scratch_loops?: Set<import("../nodes/BaseNode.js").default>;
	/** Destination hint, integer side (ASM_PLAN_2 tranche F): when set to a
	 *  promoted x-register, the ROOT integer operation of an assignment or
	 *  declaration initializer emits directly into it instead of x0 +
	 *  writeback mv. Consume-once (the root op clears it, so nested
	 *  sub-operations keep the scratch discipline; the target's old value
	 *  stays readable until the final instruction, which reads its sources
	 *  before writing). Only ever set for callee-saved x23-x28 targets —
	 *  a call inside the RHS would clobber caller-saved ext-pool registers
	 *  (x10-x15) before the root op reads its sources. */
	int_dest_hint?: string;
	/** Full-unroll index substitution (ASM_PLAN_2 tranche E): while the
	 *  unroller emits copy k of a fixed-trip loop whose body reads the
	 *  induction as an array index, this maps the induction name to the
	 *  literal k — reads become immediate loads. Cleared after the copies
	 *  (the loop itself is deleted; a post-loop store sets the induction
	 *  to the trip count). */
	induction_const?: Map<string, number>;
	moved?: Set<string>;
	heap_returning_functions?: Set<string>;
	/**
	 * Functions whose struct return is UNIFORMLY heap-owned on their
	 * normalized return paths (return-boundary normalization ran — see
	 * build_return_node). A caller binding a call result of such a function
	 * records the struct's string fields and frees them at scope exit;
	 * bindings of NON-registered callees stay unrecorded borrows (the
	 * pre-existing status quo). Keyed by emission name; best-effort ordering
	 * — a caller built before its callee sees the callee unregistered and
	 * keeps the borrow behavior (no worse than before).
	 */
	normalized_struct_returners?: Set<string>;
	/** Functions whose address escapes into a func-typed value (invoked
	 *  through pointers with borrowed arguments) — pass-by-value excluded. */
	func_address_taken?: Set<string>;
	/**
	 * Strings that currently OWN their heap bytes because a plain `s = t`
	 * assignment strdup'd (or transferred) an owned copy into them
	 * (assignment value semantics). auto_free adds this as a positive term to
	 * the string-free condition, so the target frees its copy at scope exit
	 * even when its declaration initializer wouldn't classify as owned.
	 * Mirrors aarch64's `heap_strings` set.
	 */
	heap_strings?: Set<string>;
	/**
	 * TUPLE variables (`var pair = make()`) whose heap string fields must be
	 * freed at scope exit: variable name -> the fields' byte offsets within
	 * the tuple struct. The tuple analog of `heap_strings` (a plain string
	 * local) — a string-only tuple local is not destroyed, so its normalized
	 * string fields would otherwise leak.
	 */
	heap_string_tuple_fields?: Map<string, number[]>;
	/**
	 * Deferred in-place string-field copies for a tuple LITERAL's non-owned
	 * expression elements (aarch64): emitted after the constructor call, then
	 * the fields are recorded as owned (heap_string_tuple_fields) and freed at
	 * scope exit.
	 */
	tuple_pending_field_strdups?: Map<string, { struct: string; skip: Set<string> }>;
	/**
	 * String variables that are reassigned a freshly-allocated (heap) value at
	 * some point (e.g. `s = s + "x"` in a loop). Their initial literal value is
	 * heap-allocated too, so reassignment can always free the old value.
	 */
	force_heap_strings?: Set<string>;
	/** Numbers the temps that field overrides are staged in. */
	fov_counter?: number;
	/**
	 * `for ref x of string_array` items currently in scope (live exactly while
	 * the loop body builds). The item slot aliases the array row until a body
	 * assignment stores an owned value into it, so its ownership is RUNTIME
	 * state: the C backend tracks it in a synthesized `unsigned char
	 * _owned_<item>` flag declared at the loop head (reset every iteration),
	 * aarch64 in a frame slot keyed here. The writeback reads the flag —
	 * set: the item owns a fresh heap value, transfer it into the slot;
	 * clear: the item still aliases the row, take today's strdup copy.
	 */
	ref_for_string_items?: Set<string>;
	/**
	 * aarch64 owns-flag frame offsets (from x29) for the live
	 * `ref_for_string_items` — same contract as the C backend's flag byte.
	 */
	ref_item_flag_offsets?: Map<string, number>;
	/**
	 * Names reassigned anywhere in the current function body (any scope). A
	 * variable operand of a string concat must NOT be constant-folded to its
	 * declaration initializer once it is in this set: the reassigned runtime
	 * value would be ignored (`var tag = ""; tag = f(); "</" + tag + ">"` used
	 * to fold to `"</>"`). Populated per function by scan_reassigned_vars.
	 */
	reassigned_vars?: Set<string>;
	/**
	 * String variables that have been reassigned a BORROWED value (e.g.
	 * `filename = init.args.at(1)`, where `args.at()` returns a pointer into
	 * argv). Such variables no longer own their value and must NOT be freed at
	 * scope exit — freeing them would reclaim argv/container memory. Recorded
	 * at the reassignment (which may be in a nested scope) so auto_free, which
	 * runs in the declaration's scope, can skip them. Mirrors aarch64's
	 * `heap_strings` ownership tracking, which only frees freshly-allocated
	 * strings.
	 */
	string_borrow_vars?: Set<string>;
	/**
	 * Declaration NODES whose borrow-INITIALIZED string was strdup'd into an
	 * owned copy at the declare (`var string b = src.at(0)` where the
	 * force-heap scan proved `b` receives a heap value later — the reassign
	 * and scope-exit frees are emitted unconditionally, so every value `b`
	 * can hold must be heap-owned). Keyed by declaration object identity (not
	 * name) so a shadowing declaration can't inherit the override.
	 */
	c_owned_borrow_inits?: Set<DeclarationNode>;
	/**
	 * String variables whose ownership was TRANSFERRED by a mv-on-last-use
	 * declare (`var u = t` where t is proven dead after — STRING_PLAN tranche
	 * 4). The transferred-to variable frees the bytes at its own scope exit,
	 * so auto_free must skip the moved-from variable (freeing both would
	 * double-free). Mirrors aarch64's heap_strings deletion on transfer.
	 */
	moved_string_vars?: Set<string>;
	/**
	 * Owned (heap) string variables, tracked in a set that persists across
	 * scope resets (unlike scoped_declarations). A reassignment inside a loop
	 * body (`s = s + "x"`) needs to know the outer-scope `s` is an owned string
	 * so it can free the displaced old value each iteration (otherwise it
	 * leaks — auto_free only runs once, at the declaration scope's exit).
	 */
	owned_string_vars?: Set<string>;
	heap_string_arrays?: Map<string, number>;
	/** Heap array buffers whose string ELEMENTS are owned heap copies
	 *  (e.g. `Array.with("x", n)` strdups each slot) — scope-exit destroy
	 *  must free every slot's ptr half before freeing the buffer. Unlike
	 *  heap_string_arrays (rodata rows), these own their bytes. */
	heap_owned_string_arrays?: Set<string>;
	/** aarch64 only: heap-array locals that may hold null (`Array<T>?`) —
	 *  their scope-exit destroy is null-guarded. */
	nullable_heap_array_vars?: Set<string>;
	/** aarch64 only: whether the expression JUST emitted produced a fresh
	 *  heap-owned value (a call result, a concat, a materialized view copy)
	 *  the consumer may transfer instead of copying. Side-channel state, so
	 *  the contract is strict: every CONSUMER must clear it BEFORE emitting
	 *  its RHS ("reset-first" — emit_string_length and the assignment /
	 *  declaration / return paths are the reference shapes) and read it only
	 *  immediately after; build_block_node additionally clears it at every
	 *  statement boundary so a missed reset-first degrades to the safe
	 *  default (false → the consumer copies/strdups, a bounded leak) instead
	 *  of reading the previous statement's value (which could free borrowed
	 *  bytes at scope exit). Producers set it only when their result really
	 *  owns heap bytes. */
	last_result_is_heap?: boolean;
	current_struct?: StructNode;
	current_function_name?: string;
	/**
	 * The FunctionNode currently being built. Gives the body access to its
	 * own parameter signatures — notably the SUBSTITUTED func-typed params
	 * of a monomorphized generic body, which the call-site closure cast
	 * needs (the synthesized callee on the call node may still carry `T`).
	 */
	current_function?: import("../nodes/FunctionNode.ts").default;
	/**
	 * True while the aarch64 backend builds a LAMBDA body. Closures are only
	 * ever called indirectly (through a descriptor), so their string returns
	 * must be uniformly heap-owned — the return boundary normalizes borrows
	 * there when this is set (see build_return_node). The C backend already
	 * strdups every string return, so it does not consult this.
	 */
	current_function_is_closure?: boolean;
	/**
	 * Accumulates variable name → type across all scopes during building.
	 * Used to resolve types for monomorphized generic functions whose ValueNodes
	 * were never type-resolved by the check pass.
	 */
	variable_types?: Map<string, Type>;
	/**
	 * Maps a class-typed variable to the index (in heap_cleanup_stack) of the
	 * frame it was declared in. Used when an object-level alias (which has no
	 * anchor of its own) is reassigned to a fresh instance: the new instance
	 * must be anchored in the variable's declaration frame so it survives
	 * nested scopes (e.g. loop bodies) and is destroyed once at the right exit.
	 */
	class_decl_frame?: Map<string, number>;
	/**
	 * Class-typed variables that were declared as object-level aliases
	 * (`var Box q = p`, or a field-borrow `var Box b = h.c`) — i.e. NOT tracked
	 * via scoped_declarations. Such a variable never gets a #destroy at scope
	 * exit through the scoped_declarations path, so any instance it comes to own
	 * (via reassignment to a fresh value) must be flagged for destroy on its
	 * anchor slot. Recorded once at declaration so it survives scoped resets.
	 */
	class_alias_vars?: Set<string>;
	/**
	 * Class variables that have been used as the source of an alias
	 * (`var Box b = a`). When such a variable is later reassigned
	 * (`a = Box(99)`), the old value must NOT be eagerly freed — the alias
	 * `b` still references it. Instead the old value is left to leak (the
	 * C backend has no deferred-reclamation mechanism like aarch64's anchor
	 * slots). This is a conservative safety check to prevent use-after-free.
	 */
	aliased_class_sources?: Set<string>;
	/**
	 * Maps a class variable used as an alias SOURCE (`var Box b = a`) to the
	 * declaration node(s) of the alias(es) pointing at it. When the source is
	 * reassigned (`a = Box(99)`), ownership of the old instance transfers to
	 * its alias(es): their declarations are (re)added to scoped_declarations so
	 * they are destroyed/freed exactly once at scope exit. Mirrors aarch64's
	 * `mark_anchor_destroy` on the alias when its owner is reassigned.
	 */
	class_alias_source_map?: Map<string, import("../nodes/DeclarationNode.ts").default[]>;
	/**
	 * Maps an object-level alias var name (`var R q = p`, or a field borrow
	 * `var Box b = h.c`) to the stack offset of a boolean flag that tracks at
	 * runtime whether the alias currently *owns* its value. An alias only
	 * becomes the owner of its value after its first reassignment to a fresh
	 * instance — its initial value is shared with the original owner and must
	 * NOT be freed. The build is static, so inside a loop the eager-free
	 * decision can't key off a build-time `owns_current` check (it's evaluated
	 * once, before the alias has an anchor); it must branch on this runtime
	 * flag instead. The flag lives in the alias's declaration frame (a fixed
	 * stack offset), so it persists across loop iterations.
	 */
	alias_owns_flag?: Map<string, number>;
	/**
	 * C backend counterpart of `alias_owns_flag`: maps an object-level alias
	 * var name to the emitted `int` flag variable (initialized to 0 at the
	 * alias declaration). A reassignment sets it to 1 and frees the old
	 * instance only when it is already 1 (the alias owns it) — a runtime
	 * decision, so a loop that reassigns the alias reclaims every former
	 * instance from iteration 2 on while the first iteration leaves the
	 * shared original for its owner.
	 */
	c_alias_owns_flags?: Map<string, string>;
	/**
	 * aarch64 stack offset of a runtime "moved" flag for an owning `mv` value
	 * struct local (name → offset). The flag is 0 while the local owns its
	 * value and 1 once a `mv` (move-out) or `return` transferred it away. A
	 * CONDITIONAL move (a move inside a branch/loop) leaves the local owning
	 * its value on the path that skips the move, so the scope-exit / return
	 * destroy is guarded on this flag — without it the not-moved path leaked
	 * the struct's string fields (the `#init`-strdup'd default).
	 */
	mv_owns_flag?: Map<string, number>;
	/**
	 * C backend counterpart of `mv_owns_flag`: maps an owning `mv` value
	 * struct local to the emitted `unsigned char` flag variable (initialized
	 * to 0 at declaration). A move-out / return sets it to 1; a reassignment
	 * clears it; the scope-exit destroy is guarded on it.
	 */
	c_mv_owns_flags?: Map<string, string>;
	/**
	 * aarch64 stack offset of a runtime "owns heap" flag for a `string` local
	 * whose slot starts NON-heap (a rodata literal init, a borrowed pair init)
	 * (name → offset). The flag is 0 while the slot holds bytes nobody owns
	 * and 1 once a store established heap ownership — a callee's DEFINITE
	 * wholesale `target = …` through a `ref` param (the store strdup's
	 * non-heap RHS), a direct assignment that recorded heap_strings, or a
	 * match/if/switch join store. The ref-call displaced free guards on it: a
	 * literal-initialized slot passed as a `ref string` arg in a LOOP
	 * displaces rodata on iteration 1 (must not free) and the callee's heap
	 * pair from iteration 2 on (must free) — a static record cannot see
	 * iterations (the FOLLOWUP "loop-displaced rodata slots" leak). A
	 * may-store callee is never vouched (no heap record, no flag flip), so
	 * its skipped store cannot make the caller free the still-live pair.
	 */
	string_owns_flags?: Map<string, number>;
	/**
	 * Value-struct locals initialized from a BORROW accessor (`var b =
	 * list.at_or_panic(i)` — an access_func whose result is not `mv out`):
	 * the struct's bytes are shared with the container slot, so a func-typed
	 * field's free-if-owned dispose must NOT run at this local's scope exit —
	 * the descriptor is owned by the stored original, and freeing it here
	 * leaves the container's binding dangling (the crash behind the on_click
	 * work). Constructor-initialized and `mv out` locals own their fields and
	 * keep the dispose. Both backends mark; both backends' func-field arms
	 * consult (and consume) the mark.
	 */
	func_field_borrow_decls?: Set<string>;
	/**
	 * C backend: the scoped-declarations FRAME (by reference) in which a
	 * class alias was declared. A reassignment registers the alias's exit
	 * destroy in that frame (not the current one), so an alias reassigned
	 * inside a loop body is destroyed once at its declaration scope's exit.
	 */
	alias_decl_frames?: Map<string, import("../nodes/DeclarationNode.ts").default[]>;
	/**
	 * For a `ref` CLASS param, the call site passes the ADDRESS of the caller's
	 * pointer slot (so the callee can reassign it). The callee loads the
	 * instance into the param's callee-saved register (so field access works
	 * unchanged) and stores that &slot address here (param name → stack offset),
	 * so reassignment can free the caller's old instance and store the new one
	 * back through the slot.
	 */
	ref_class_slots?: Map<string, number>;
	/**
	 * For a `ref` TRAIT param (aarch64): the call site passes the ADDRESS of
	 * the caller's boxed-handle slot. The callee stores that &slot address
	 * here (param name → stack offset), dereferences the incoming register to
	 * the current handle (so uses work unchanged), and reassignment boxes a
	 * new conformer, reclaims the displaced handle through the trait's
	 * destroy shim, and swaps the handle through the caller's slot. Mirrors
	 * the C backend's `ref_trait_params`.
	 */
	ref_trait_slots?: Map<string, number>;
	/** The trait of each `ref` trait param, keyed by param name (drives the destroy shim). */
	ref_trait_param_traits?: Map<string, string>;
	inline_functions?: Map<string, BaseNode>;
	/**
	 * Maps variable names to callee-saved registers (x23-x28) for loop register allocation.
	 * When present, emit_var_load/emit_var_store will use the register instead of stack.
	 */
	register_allocations?: Map<string, string>;
	/**
	 * Saved register_allocations maps of ENCLOSING scope frames (aarch64
	 * only — stage 3 of the NIR allocator). enter_scope_frame swaps in a
	 * COPY (mirroring stack_offsets) so a decl-site binding inside the frame
	 * (same-named locals in sibling scopes must each bind their own
	 * register) cannot leak past the frame exit; reads after the frame
	 * resolve to the enclosing binding or none.
	 */
	register_allocations_frames?: (Map<string, string> | undefined)[];
	/**
	 * aarch64-only (ASM_PLAN_2 tranche G stage 3): decl-site register
	 * bindings from the NIR-level allocator, keyed by the lowering's
	 * deterministic `name@N` declare keys. emit_stmt_from_nir binds the
	 * register into the CURRENT scope frame's register_allocations right
	 * before the declare builds — two sibling scopes declaring the same
	 * name each bind their own register, where the function-wide name map
	 * could hold only one. Cleared wherever register_allocations is cleared
	 * (inline expansions, method/init/destroy body builds) so a nested
	 * body's declare keys can never resolve against an enclosing function's
	 * table.
	 */
	nir_site_allocs?: Map<string, { name: string; reg: string }>;
	callee_saved_regs_used?: Set<string>;
	/**
	 * Callee-saved registers an earlier fully-unrolled loop copy claimed and
	 * released: they stay in `callee_saved_regs_used` (the prologue must
	 * still save them), but the cache allocators may hand them out again —
	 * the next copy re-fills its pins into the same registers.
	 */
	callee_saved_reusable?: Set<string>;
	/**
	 * aarch64-only (ASM_PLAN_2 tranche G): caller-saved ext registers
	 * (x12-x15) claimed by the NIR-level function allocator for
	 * call-free-contained variable ranges. Unlike register_allocations —
	 * which the inline-expansion path CLEARS so the inline body can't see
	 * the caller's name bindings — this set survives inline builds, so a
	 * loop promotion inside an inline-expanded body cannot claim one of
	 * these registers while the caller's variable is live across the
	 * expansion (an inline expansion is call-free: its range may legally
	 * span it).
	 */
	nir_caller_saved_claimed?: Set<string>;
	/** Open free-function splices (aarch64 build_inline_function). Inside
	 *  one, a call-free loop's promotion takes the caller-saved extension
	 *  pool first: a callee-saved claim costs the HOST a prologue save on
	 *  every call (json_skip_ws spliced into the recursive JSON parsers). */
	free_splice_depth?: number;
	/**
	 * aarch64-only (ASM_PLAN_2 tranche G stage 2): interference facts from
	 * the NIR-level function allocator, so LOOP promotion may SHARE a
	 * function-claimed register instead of leaving it idle: a loop
	 * candidate may take register R when it has no interference edge with
	 * ANY current occupant of R (ranges provably never overlap). `pinned`
	 * holds the function's param claims (their prologue inits are
	 * unconditional — never shared). Cleared/restored alongside
	 * register_allocations; the inline-expansion path leaves it unset so
	 * in-body loops fall back to avoid-mode.
	 *
	 * `source_keys` (stage 3) maps each source name to EVERY key it owns in
	 * the allocator's renamed view — the plain name when uniquely declared,
	 * all `name@N` site keys when redeclared. Sharing must check edges for
	 * every candidate-key × occupant-key pair: occupants are bound by
	 * source name in the frame maps, while the adjacency is keyed by the
	 * renamed view — a plain-name lookup against a site-keyed name misses
	 * and would "share" over a live range (the mul_to corruption receipt).
	 */
	nir_alloc_shared?: {
		adj: Map<string, Set<string>>;
		pinned: Set<string>;
		source_keys: Map<string, string[]>;
	};
	/**
	 * aarch64-only: registers holding a LOOP-CARRIED name (live into some
	 * loop header — the plan's `loop_blocked` facts). The loop promotion's
	 * claim and share scans must refuse these: the bracketing entry load /
	 * exit store-back mv a different variable through the register across
	 * the whole loop, and an occupant whose only live supply crosses the
	 * bracket boundary without a textual overlap (read once per iteration
	 * at the header) has no adjacency edge with an in-loop candidate — the
	 * pairwise-interference share proof is vacuous exactly where it
	 * matters. Undefined = no loop-carried claims (nothing to refuse).
	 */
	nir_loop_carry_regs?: Set<string>;
	/**
	 * aarch64-only (ASM_PLAN_3 tranche L): cross-statement access-staging
	 * pins. Straight-line windows of plain declares/assigns may keep a
	 * Buffer-accessor index sum and the receiver's data pointer in x10/x11
	 * (never homes, never call-protocol registers). `entries` maps a
	 * canonical key (index-sum terms / receiver path) to its pin — the code
	 * length at fill time and the written-names snapshot fence every
	 * consult (see access_staging.ts). `written` accumulates the names the
	 * window's statements have assigned; a pin dies when a name it reads is
	 * written after its fill. Undefined = no live window (tainted).
	 */
	access_pins?: {
		entries: Map<
			string,
			{
				key: string;
				reg: string;
				len: number;
				names: string[];
				snap: Set<string>;
			}
		>;
		written: Set<string>;
	};
	/**
	 * aarch64-only (ASM_PLAN_5): region-scoped pool claims. The plan
	 * publishes, per loop AST node, the pool registers whose function-wide
	 * occupants are dead throughout the loop's blocks (with the occupants
	 * the emitter must spill/reload around the body) and the loop's
	 * loop-invariant Buffer receiver paths. The while-dispatch bracket
	 * spills the displaced occupants, pre-derives each receiver's data
	 * pointer into its pin register before the loop header, and pre-seeds
	 * `buffer_data_cache` (via `region_preseed`, applied after the loop
	 * builder's snapshot-clear) — so in-loop accessor derivations emit
	 * nothing and the pointer is materialized once per LOOP. Undefined =
	 * no region plan for this function.
	 */
	nir_region_free?: Map<
		BaseNode,
		{
			pins: {
				reg: string;
				displaced: { name: string; key: string; type_name: string }[];
				dead: string[];
				/** Base-folded addressing (ASM_PLAN_6): scratch registers
				 *  preloaded with `reg + base*8` at bracket entry; the
				 *  accessor staging indexes matching `base + var` args with
				 *  the bare var. */
				folds?: { base: string; reg: string }[];
			}[];
			/** Region-scoped source variables (ASM_PLAN_5 tranche 5):
			 *  loop-contained hot int locals the plan assigns to the loop's
			 *  remaining free pool registers. The bracket binds each name
			 *  into `register_allocations` for the body (after the builder's
			 *  snapshot — the exit restore drops it) and round-trips the
			 *  displaced occupants exactly like a receiver pin. Site-keyed
			 *  vars (`key` set) install into `nir_site_allocs` instead and
			 *  bind at their declare sites. */
			vars?: {
				reg: string;
				name: string;
				key?: string;
				type_name: string;
				displaced: { name: string; key: string; type_name: string }[];
				dead: string[];
			}[];
			/** Loop inductions (ASM_PLAN_7 tranche 2): loop-carried scalars
			 *  the bracket pins into scratch registers — entry load before
			 *  the header, name bound for the body, final value stored back
			 *  after the loop. Plain uniquely-declared names only. */
			inds?: {
				reg: string;
				name: string;
				type_name: string;
				dead: string[];
			}[];
			receivers: { key: string; node: BaseNode }[];
			/** The plan's scratch-set scan verdict for this loop's region
			 *  (ASM_PLAN_7 tranche 3): the loop's emission provably never
			 *  touches x4–x8. When an emitter-side event refuses a planned
			 *  pin register (an enclosing bracket's hold — invisible to the
			 *  plan), the bracket may draw the receiver hoist from
			 *  NIR_SCRATCH_X under this verdict. */
			scratch_ok?: boolean;
		}
	>;
	/** Pending region pre-seed for the loop builder to apply after its
	 *  cache snapshot-clear (node identity checked). `vars` are the
	 *  region-scoped source-variable bindings to install after the
	 *  builder's snapshot: plain names go into `register_allocations`,
	 *  site-keyed ones into `nir_site_allocs` (bind at their declare
	 *  sites; the builder restores the table at bracket exit). `inds`
	 *  are the loop-induction bindings (plain names into
	 *  `register_allocations`; the exit store-back in region_pool_exit
	 *  publishes the final value). */
	region_preseed?: {
		node: BaseNode;
		entries: {
			key: string;
			reg: string;
			/** Base-fold registers for this pin: installed into
			 *  `buffer_fold_cache` (`key|base` → reg) with the cache
			 *  pre-seed. */
			folds?: { base: string; reg: string }[];
		}[];
		vars?: { name: string; reg: string; key?: string }[];
		inds?: { name: string; reg: string }[];
	};
	/**
	 * aarch64-only (ASM_PLAN_5): OPEN region-pin depth per register (data
	 * pointers materialized by open while-dispatch brackets). Loop promotion
	 * must never claim or share a register with nonzero depth — the
	 * interference adjacency cannot see the pin, so sharing a loop local
	 * onto one destroys the pin or the local (knucleotide count_seq
	 * receipt). Reference-counted: nested brackets may borrow the same
	 * register (stack discipline — inner exit restores the outer pin), so
	 * the refusal lifts only when the last bracket closes. Maintained by
	 * region_pool_enter/exit.
	 */
	region_pinned?: Map<string, number>;
	/**
	 * aarch64-only (ASM_PLAN_4 field-pair SLP): name → partner map for the
	 * adjacent-statement float pairs the loop-promotion planner allocated
	 * into LANE-PAIRED registers — `a` in dN (lane 0, scalar-visible) and
	 * `b` in vN.d[1] (the unnamed high lane; b is deliberately NOT
	 * register-promoted, its slot stays synced by the pair fuses). See
	 * slp_pair.ts for the soundness gates.
	 */
	slp_pair_hints?: Map<string, string>;
	/**
	 * aarch64-only (ASM_PLAN_4 field-pair SLP): v-registers hosting live
	 * pairs (vN whose high lane is b) — the float-tree temp allocator
	 * (d16+) must skip their low halves: a scalar write to dM ZEROES the
	 * upper half of vM, which would silently destroy b.
	 */
	slp_pair_vregs?: Set<string>;
	/**
	 * aarch64-only (ASM_PLAN_3 tranche L): `_param_N` hoisted argument
	 * temps whose declaration is skipped and whose initializer tree is
	 * re-emitted at the single read (the accessor paths consult this).
	 * Repopulated per statement by emit_allocations; restored by
	 * build_block_node around each statement.
	 */
	forwarded_param_inits?: Map<string, BaseNode>;
	/**
	 * aarch64-only (ASM_PLAN_3 tranche M): per-statement `_param_N`
	 * initializers rewritten by the loop value-numbering pass — the
	 * checker-hoisted temp's chain had its invariant prefix hoisted to a
	 * `_vn_N` preheader declare, so the temp's slot must never be written
	 * (emit_allocations skips it and feeds the rewritten tree to the
	 * accessor's staging path instead). Keyed by the mv statement's
	 * AST node; set/cleared by the pass around each body build.
	 */
	vn_param_inits?: Map<BaseNode, Map<string, BaseNode>>;
	/**
	 * aarch64-only (ASM_PLAN_6 base-fold): `"receiverKey|baseName"` → the
	 * scratch register holding `data_ptr + base*8` for the bracketed loop's
	 * pinned receiver. A `load_int`/`store_int` whose index argument is
	 * `base + var` (both plain names) with a hit here emits the strided
	 * access straight off the folded register with the bare var — no index
	 * staging, no base read per iteration. Installed by build_while_loop_node
	 * from the region pre-seed (plan-assigned scratch registers); snapshotted
	 * and restored with buffer_data_cache at every loop/branch boundary, and
	 * cleared at inline/for boundaries (the fold register has no claim
	 * there).
	 */
	buffer_fold_cache?: Map<string, string>;
	/**
	 * Set by build_float_operand before building a float-typed child expression.
	 * When a float binary operation sees this flag at its result point, it skips
	 * the `fmov x0, d0` (leaving the result in d0) and clears the flag. This
	 * eliminates the redundant d0→x0→d0 round-trip for nested float expression
	 * chains (e.g. `(zr+zr)*zi+ci`). Only consumed by the immediate child float
	 * op: each float op saves+clears the flag before building its own operands,
	 * so nested grandchildren can't steal it.
	 */
	float_result_in_d0?: boolean;
	/**
	 * Loop-invariant cache: maps a Buffer target key (e.g. "flags" or
	 * "self.digits") to the callee-saved register holding its pre-loaded
	 * data pointer. Populated lazily on first Buffer access inside a loop;
	 * cleared when the loop exits.
	 */
	buffer_data_cache?: Map<string, string>;
	/**
	 * Fixed-array element-address pipeline (ASM_PLAN_3 tranche A): maps
	 * "<array>@<index>" to the callee-saved register holding `base +
	 * index*stride` for a fixed-size array of structs. Same bracketing and
	 * invalidation discipline as buffer_data_cache (loop/if/switch/match
	 * snapshots, assignment and call invalidation).
	 */
	array_ptr_cache?: Map<string, string>;
	/**
	 * Consume-once: set by the fixed-array `.at()` fast path when the
	 * element address was produced into (or reads from) a pinned cache
	 * register. Consumed by the immediately-following method-access field
	 * hop in build_access_field (single `ldr [reg, #off]`, float fields
	 * straight into d0) and by deferred_field_base_reg in
	 * build_assignment_node. Cleared at every build_access_node entry.
	 */
	at_addr_reg?: string;
	/**
	 * Canonical-IR stage 2 (ASM_PLAN phase 4): the NIR statement list driving
	 * emission for the block currently being built, index-aligned 1:1 with
	 * `ast`. Statement dispatch verifies `ast[i]` identity before consuming,
	 * so any nested block build that doesn't own the cursor (inline bodies,
	 * delegated for/switch/match branches, method bodies…) safely falls back
	 * to the AST walk. Undefined = pure AST walk. Shared by BOTH backends —
	 * each installs it around its own function-body builds.
	 */
	nir_emit_ctx?: import("../nir/emit_ctx.ts").NirEmitCtx;
	platform: string;
	label_counter?: number;
	/** aarch64: the `nomen_enum_free_<E>` / `nomen_enum_copy_<E>` helpers already emitted. */
	enum_payload_helpers?: Set<string>;
	/** Tuple string helpers already emitted (build_common/tuple_helpers.ts). */
	tuple_helpers?: Set<string>;
	/**
	 * A branch joining into a tuple that owns every string field (the join
	 * target and its fields): each arm's store copies what its value doesn't
	 * hand over (tuple_store_copies).
	 */
	tuple_join_owned?: { target: string; fields: string[]; struct?: string };
	/**
	 * Counter for generating unique spawn-site IDs (struct + trampoline names).
	 */
	spawn_counter?: number;
	/**
	 * True when the build emitted the fiber runtime (a fiber spawn, or a
	 * Coroutine static like yield/is_coroutine). main drains pending fibers before
	 * the audit check so deferred cooperative work completes (and frees)
	 * deterministically — see build_fiber_spawn.
	 */
	used_fibers?: boolean;
	/**
	 * True while building the body of the process entry `main` (not a
	 * nested function inside it). Its exit paths call __nomen_daemon_exit
	 * before freeing anything, so a still-running detached daemon never
	 * sees a global released under it.
	 */
	entry_main_body?: boolean;
	/**
	 * True once the pool runtime text (POOL_HEADER / POOL_HEADER_C) has been
	 * appended to this build's header/companion sink. Content checks are
	 * unreliable: a nested-function build clears status.headers mid-build, so
	 * a marker-based guard would append a second copy.
	 */
	pool_runtime_emitted?: boolean;
	/** True once the fiber runtime text (FIBER_HEADER / FIBER_HEADER_C) has been appended. */
	fiber_runtime_emitted?: boolean;
	/** True once the WeakHandle registry (WEAK_HEADER) has been emitted —
	 *  pulled in by every class `#destroy` (the invalidate hook) and by the
	 *  `WeakHandle<T>(obj)` construction build (STRUCT_PLAN_3 N3). */
	weak_runtime_emitted?: boolean;
	/** Labels of the functions whose bodies were skipped as dead
	 *  (FunctionNode.body_skipped) — emitted nowhere, so a reference to one
	 *  in the output means the skip was wrong (BuildResult.skipped_reached). */
	skipped_labels?: string[];
	/**
	 * C split builds ("system" emit mode): the concurrency runtime text
	 * globalized to external linkage, accumulated by
	 * ensure_concurrency_runtime and flushed to file scope at the top of the
	 * system TU's code by build(). The user TU declares the runtime instead
	 * (via system.h) and links against this one copy.
	 */
	c_runtime_defs?: string;
	/**
	 * Stack of active async-nursery IDs. When non-empty, build_spawn_node
	 * pushes the pthread handle into the topmost nursery's handle array
	 * instead of detaching; build_async_block_node joins them all at exit.
	 */
	nursery_stack?: number[];
	/** Numbers each early-exit join's labels (aarch64), per build: a
	 *  module-level counter made one compile's output depend on the last. */
	retjoin_counter?: number;
	/**
	 * Per-nursery build metadata keyed by nursery id: the block's race mode
	 * and whether a deadline slot exists. The return path re-emits a
	 * nursery's join inline (a `return` inside an `async { }` block must
	 * route through the join — the structured-concurrency contract), and
	 * needs the mode/deadline facts to emit the same sequence as block exit.
	 */
	nursery_meta?: Map<number, { has_deadline: boolean }>;
	/**
	 * The nursery_stack depth at the point the CURRENT function body started
	 * building. A lambda defined inside an `async { }` block builds while the
	 * block's id is still on the stack (deliberate — its spawn constructions
	 * capture the lexical nursery), but a `return` inside that lambda exits
	 * the LAMBDA, not the enclosing function: the return-path join may only
	 * route through nursery ids at or above this depth.
	 */
	function_nursery_depth?: number;
	/**
	 * aarch64-only: per-nursery stack frame offsets for the futures array,
	 * count slot, and (if timeout) deadline slot. Spawns inside a nursery
	 * pass these addresses to the submit helper so concurrent nursery
	 * invocations (e.g. nested async blocks running in parallel tasks) don't
	 * share state. Each entry is the offset from FP at the async-block frame.
	 */
	nursery_offsets?: Map<
		number,
		{
			futures_off: number;
			count_off: number;
			cap_off?: number;
			deadline_off?: number;
		}
	>;
	/**
	 * Tracks which struct body typedefs have already been emitted to avoid
	 * duplicate definitions when nested structs are also emitted at root level.
	 */
	emitted_struct_bodies?: Set<string>;
	/**
	 * Header-side dedupe for struct typedefs, keyed on the STRUCT node identity
	 * (not its name). A struct and its embedded value-struct dependencies may be
	 * emitted to the code body and ALSO be needed in the header (a method
	 * returns the struct by value); this set lets the header get its own full
	 * copy without fighting the name-keyed `emitted_struct_bodies` guard.
	 */
	emitted_struct_header_bodies?: Set<StructNode>;
	/**
	 * True while `build_struct_body` is emitting into `status.headers` (set by
	 * `build_struct_body_to_header`); selects the header dedupe set and makes
	 * the embedded-dependency recursion target the header too.
	 */
	struct_body_to_header?: boolean;
	/**
	 * When emitting a struct body to the header, also record it in
	 * `emitted_struct_bodies` so the later `.m` pass skips its own copy. Used by
	 * the system-TU split and enum-payload hoisting, where the struct must live
	 * in the header only.
	 */
	struct_body_header_mark_code_emitted?: boolean;
	/**
	 * Tracks which enum typedefs have already been emitted, so an enum pulled
	 * to root scope as a dependency of a monomorphized enum (see
	 * `emit_enum_in_order`) is not emitted a second time by
	 * `emit_nested_declarations` when the enclosing function body is built.
	 */
	emitted_enums?: Set<string>;
	/**
	 * Tracks which bitset typedefs have already been emitted, mirroring
	 * `emitted_enums` for the same dependency-pulling idempotency.
	 */
	emitted_bitsets?: Set<string>;
	/**
	 * Per-build set of allocation declarations (hoisted `_param_N` temps)
	 * that have already been emitted, so the inline `if (node.allocations)`
	 * path in `build_node` and the per-statement `emit_allocations` helper
	 * don't double-emit on a single backend. The AST is shared across the
	 * aarch64 and C builds (the test harness parses once, builds twice), so
	 * we can't mutate `node.allocations` to clear-as-we-go; this set is the
	 * per-build idempotency guard.
	 */
	emitted_allocations?: Set<unknown>;
	/** Argument temps written out where they are read (build_short_circuit). */
	in_place_temps?: Map<string, import("../nodes/DeclarationNode.ts").default>;
	/**
	 * aarch64-only (ASM_PLAN_2 tranche D addendum): body-declared loop
	 * locals whose stack slots were pre-allocated by `promote_loop_locals`
	 * BEFORE the body builds, so they can be register-promoted (their slot
	 * would otherwise not exist until the declare builds — after promotion).
	 * Maps declare name → slot size. The declare build consults this map and
	 * REUSES the pre-allocated offset instead of allocating a second slot
	 * (a second slot left the promotion's entry load / exit store-back
	 * pointing at a slot nothing else read or wrote — the reverted naive
	 * attempt's uninitialized-memory bug). Populated per loop; the loop
	 * builders snapshot/restore it around the body build.
	 */
	preallocated_decl_slots?: Map<string, number>;
	/**
	 * Tracks which file-scope raw C blocks have already been emitted to
	 * headers. When a generic struct (e.g. Task<T>) is monomorphized, its
	 * #init file-scope block (pool infrastructure, type defs, etc.) would be
	 * emitted once per instantiation. This set deduplicates by content hash.
	 */
	emitted_file_scope_blocks?: Set<string>;
	/** A GUI system TU's file-scope raw blocks (see build_raw_node), emitted
	 *  into its code rather than its shared header. */
	system_file_scope_code?: string;
	/**
	 * aarch64-only: read-only vtable data (per-struct trait function-pointer
	 * tables + the per-struct traits array), accumulated during struct build
	 * and appended after all code so the addresses are reachable via the
	 * literal pool. Mirrors the C backend's `_Struct_traits` / `_get_trait_func`.
	 */
	vtable_data?: string;
	/**
	 * aarch64-only: trait default-method bodies (`<Trait>_<method>`) that have
	 * already been emitted. The aarch64 struct builder walks each conforming
	 * struct's traits and would otherwise re-emit the same trait-level default
	 * body once per conformer; this set deduplicates so the symbol is defined
	 * exactly once (mirroring the C backend, which emits trait defaults from
	 * build_trait_node, called once per trait).
	 */
	emitted_trait_funcs?: Set<string>;
}
