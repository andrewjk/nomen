import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type BitsetNode from "../nodes/BitsetNode.ts";
import type EnumNode from "../nodes/EnumNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import type CompileError from "../types/CompileError.ts";

/** Build state for the JS backend (see src/build_js/build_js.ts). The C
 *  backend's BuildStatus carries memory/ownership bookkeeping the JS backend
 *  does not need — JS values are garbage-collected, so `mv`/auto-free/audit
 *  concerns vanish; only the emitted text and the collected type table
 *  matter. */
export default interface BuildStatus {
	root: BaseNode;
	/** Emitted JavaScript. */
	code: string;
	/** Debug builds: maps node offsets to `.nm` positions for the source map
	 *  (docs/DEBUGGING.md). */
	debug_map?: import("../build_common/debug_info.ts").DebugLineMap;
	/** Debug builds: the statement whose first emitted line still needs its
	 *  source-map marker. */
	pending_loc?: number;
	/** Current indentation depth (tabs). */
	indent: number;
	/** Per enclosing loop, the `for … of` update clause a `continue` must run
	 *  before jumping (undefined for loops whose header already runs it). */
	loop_updates?: (string | undefined)[];
	/** How many value-branch IIFEs (capture_expression) enclose the current
	 *  position. */
	value_iife_depth?: number;
	/** value_iife_depth at the current function body's start: a `return`
	 *  deeper than this sits in a value branch and must leave the function,
	 *  not just the IIFE (see emit_function_statements). */
	function_iife_base?: number;
	/** Set when the current function body emitted such a return. */
	nonlocal_return_used?: boolean;
	/** Per enclosing loop: value_iife_depth at its body's start, and whether
	 *  a `break`/`continue` deeper than that (inside a value branch's IIFE)
	 *  threw a loop-exit sentinel the body must catch (emit_loop_body). */
	loop_exits?: { iife_base: number; used: boolean }[];
	/** The function being emitted is `out ! E`: a bare return yields ok. */
	unit_result_fn?: boolean;
	/** User struct declarations (library types are handled by the runtime). */
	structs: StructNode[];
	/** System-library struct declarations: lowered on demand when a program
	 *  uses code the JS runtime does not natively model (see library_queue). */
	library_structs: StructNode[];
	/** User enum declarations (values are inline objects; this table is how
	 *  case construction and match tags resolve). */
	enums: EnumNode[];
	/** User bitset declarations (cases are single-bit bigint constants). */
	bitsets: BitsetNode[];
	/** Trait declarations: a call on a trait-typed receiver dispatches on the
	 *  value's concrete struct at runtime (JS has no static devirtualization
	 *  for a trait-typed parameter). */
	traits: TraitNode[];
	/** Monotonic counter for generated temp names (`__match_0`, …). */
	temp: number;
	/** The CURRENT function's `ref` parameter names (boxed in JS); the
	 *  assignment builder writes through the box. */
	ref_params?: Set<string>;
	/** `ref` element borrows of a JS VALUE type (`ref string s = ss.at(i)`,
	 *  lowered to `slot_ptr` / `get_ptr`), by name → how to read the slot
	 *  (`__slot_0[__sloti_1]`, `__slot_0.get(__sloti_1)`) and, when it is
	 *  not an lvalue, how to store into it. A JS string is a value, so a
	 *  plain `let s = ss[i]` would rebind on store; reads and writes of the
	 *  name go through the slot instead, like the native slot alias. */
	slot_aliases?: Map<string, { read: string; write?: (value: string) => string }>;
	/** Emitting the library queue, whose code is at module scope. */
	in_library_code?: boolean;
	/** The slot borrow a `ref` declaration is binding. The access builder clears
	 *  it when it returns the slot's address (`{ slots, i }`) for that call. */
	slot_address_of?: AccessFunctionCallNode;
	/** Checker-hoisted temps by name (`_param_0` → its initializer). The JS
	 *  backend INLINES these at each reference instead of hoisting a `const`
	 *  to the statement boundary: evaluation order and loop-fresh values then
	 *  match the native backends (which assign the temp at the use site). */
	allocations?: Map<string, BaseNode>;
	/** The temps among `allocations` that are copies of their initializer
	 *  (`is_heap_array_copy`: a stack-array variable copied into a nested
	 *  literal's row slot) — inlined as `__copy(...)`. */
	copy_allocations?: Set<string>;
	/** Recursion guard while inlining an allocation. */
	inlining?: Set<string>;
	/** User specializations of a generic declared inside a function body, by
	 *  the generic's `specialization_of` key: emitted beside the generic so
	 *  they share its scope (the function's local structs and functions). */
	nested_specializations?: Map<string, FunctionNode[]>;
	/** The same for a generic STRUCT declared inside a function body: its
	 *  instantiations (`Runner_int`), by the template's emission name. */
	nested_struct_specializations?: Map<string, StructNode[]>;
	/** Module-level code for each struct declared in a function, by the name of the
	 *  function that fills it in (publish_local_struct). */
	local_structs?: Map<string, string>;
	/** On-demand library lowering: emitted code, pending declarations, and the
	 *  set of declarations already emitted. */
	library_code: string;
	/** An `extend` gives a library type a trait (library_traits.ts). */
	has_extended_library?: boolean;
	/** The method tables of the library types it gives one, by name. */
	library_tables: Map<string, string>;
	library_method_queue: { struct: StructNode; func: FunctionNode }[];
	library_init_queue: StructNode[];
	library_function_queue: FunctionNode[];
	emitted_library: Set<unknown>;
	errors: CompileError[];
}

export function create_status(root: BaseNode): BuildStatus {
	return {
		root,
		code: "",
		indent: 0,
		structs: [],
		library_structs: [],
		enums: [],
		bitsets: [],
		traits: [],
		temp: 0,
		library_code: "",
		library_tables: new Map(),
		library_method_queue: [],
		library_init_queue: [],
		library_function_queue: [],
		emitted_library: new Set(),
		errors: [],
	};
}
