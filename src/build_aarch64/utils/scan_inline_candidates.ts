import { mono_type_name } from "../../build_common/mono_name.ts";
import { is_int_type, SIMPLE_TYPES } from "../../built_in_types.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import type StructNode from "../../nodes/StructNode.ts";

const MAX_STATEMENTS = 15;

/** Auto method inlining (ASM_PLAN_7 tranche 7), default ON: LEAF bodies
 *  (no calls), no T-generic callees, struct receivers, ≤3 statements and
 *  params. Measured (n=4000/1500-scale benches, interleaved best-of):
 *  spectral-norm −53%, knucleotide −26%, json-serde/fannkuch ~−1%,
 *  neutral elsewhere. OFF restores exactly the explicit-`inline`-only
 *  dispatch. */
let auto_method_inline_on = true;

export function auto_method_inline_enabled(): boolean {
	return auto_method_inline_on;
}

export function set_auto_method_inline_enabled(enabled: boolean): void {
	auto_method_inline_on = enabled;
	// The verdict depends on the switch — drop any cached admissions.
	clear_auto_memo();
}

/** Call-bearing auto inlining (the ASM_PLAN_7 follow-up), default ON:
 *  admits auto candidates whose bodies CALL, when every call splices
 *  through (the callee is itself inline-spliceable under the same rules,
 *  transitively, depth-capped) or is an `foreign` (a `bl` either way —
 *  the grow_int receipt: `ensure`→`grow_int` leaves only realloc/memset
 *  bls on the cold path, so the hot path's call disappears entirely).
 *  The original +52–62% regression receipt for call-bearing splices was
 *  the leaked `nir_site_allocs` clear in build_inline_method (fixed:
 *  the splice stripped the rest of the host function of its planned
 *  registers — slot-resident loops, pidigits +40% at n=20000), not an
 *  intrinsic cost. OFF restores exactly the leaf-only admission. */
let auto_calling_inline_on = true;

export function auto_calling_inline_enabled(): boolean {
	return auto_calling_inline_on;
}

export function set_auto_calling_inline_enabled(enabled: boolean): void {
	auto_calling_inline_on = enabled;
	clear_auto_memo();
}

/**
 * The library's file-level `var`s, in a user build linked against the prebuilt
 * System object (undefined otherwise). That object has its own copy of each, so
 * a library method that uses one must run there: spliced into the user's code
 * it would read and write the user object's copy.
 */
let split_globals: Set<string> | undefined;

export function set_split_library_globals(names: Set<string> | undefined): void {
	split_globals = names;
	clear_auto_memo();
}

/** Whether the code names one of `names`, in Nomen or raw text. */
function mentions_name(nodes: BaseNode[], names: Set<string>): boolean {
	return nodes.some((node) => {
		if (node.node_type === "value") return names.has((node as { value?: string }).value ?? "");
		if (node.node_type === "raw") {
			const words = (node as { value?: string }).value?.match(/\w+/g) ?? [];
			return words.some((word) => names.has(word));
		}
		return mentions_name(child_nodes(node), names);
	});
}

const MAX_AUTO_METHOD_STATEMENTS = 3;
const MAX_AUTO_METHOD_PARAMS = 4;
const MAX_AUTO_CALLING_STATEMENTS = 10;
const MAX_AUTO_SPLICE_DEPTH = 2;

/**
 * Admission memo, per (function, depth). The verdict is a pure function of
 * the checked AST (stable during emission) and the two kill switches — the
 * setters clear the caches. Without it, every dispatch site re-walked the
 * callee's body two-three times (body_calls, declares_any_name, the
 * splice-through scan) and re-admitted its callees recursively, which
 * showed up as a top-five compile-time cost on System-heavy programs.
 */
let auto_memo_leaf = new WeakMap<FunctionNode, Map<number, boolean>>();

/**
 * Struct methods by name, for calls that carry no `resolved_function`
 * stamp. Generic-struct mono bodies are cloned from the unchecked generic
 * body and never re-checked (monomorphize), so every call inside
 * `Map_int_int.find_slot` arrives unstamped. Such a call splices through
 * only when EVERY concrete method of that name does — a cost model, so the
 * name-level answer only has to be conservative, not exact.
 */
let registry_structs: StructNode[] | undefined;
let registry_size = -1;
let library_only = false;

/** `--trace` builds: splice only the library's methods, so the program's own
 *  stay calls the trace can count. Set by every aarch64 build. */
export function set_auto_inline_library_only(on: boolean): void {
	library_only = on;
}

let methods_by_name: Map<string, FunctionNode[]> | undefined;
let owner_of = new WeakMap<FunctionNode, StructNode>();
let struct_by_name = new Map<string, StructNode>();

/** Install the build's live struct list (filled as blocks are gathered, so
 *  the name map is rebuilt whenever it has grown). */
export function set_inline_method_registry(structs: StructNode[] | undefined): void {
	registry_structs = structs;
	registry_size = -1;
	methods_by_name = undefined;
	owner_of = new WeakMap();
	struct_by_name = new Map();
	clear_auto_memo();
}

function refresh_registry(): boolean {
	if (!registry_structs) return false;
	if (registry_structs.length !== registry_size) {
		registry_size = registry_structs.length;
		methods_by_name = new Map();
		owner_of = new WeakMap();
		struct_by_name = new Map();
		for (const s of registry_structs) {
			if (s.is_generic || s.type_params?.length) continue;
			// Last wins, matching the emitters' lookups of a reopened name.
			struct_by_name.set(s.name, s);
			for (const f of s.functions) {
				owner_of.set(f, s);
				const list = methods_by_name.get(f.name);
				if (list) list.push(f);
				else methods_by_name.set(f.name, [f]);
			}
		}
		// Earlier verdicts saw a smaller registry.
		clear_auto_memo();
	}
	return true;
}

/** The concrete struct a call's receiver has, for the receiver shapes a
 *  mono body uses: `self`, a param, and a field chain off either. */
function receiver_struct(target: BaseNode, func: FunctionNode): StructNode | undefined {
	const t = target as any;
	if (t.node_type === "value") {
		const name = t.value as string;
		const param = func.params.find((p) => p.name === name || (name === "self" && p.is_self_param));
		if (param?.is_self_param || (name === "self" && !param)) return owner_of.get(func);
		if (!param?.type?.name) return undefined;
		if (param.type.is_array || param.type.is_view || param.type.is_nullable) return undefined;
		return struct_by_name.get(mono_type_name(param.type));
	}
	if (t.node_type === "access" && t.access?.node_type === "access_field") {
		const base = receiver_struct(t.target, func);
		const field = base?.fields.find((f) => f.name === t.access.name);
		if (!field?.type?.name) return undefined;
		if (field.type.is_array || field.type.is_view || field.type.is_nullable) return undefined;
		return struct_by_name.get(mono_type_name(field.type));
	}
	return undefined;
}

/** The methods an unstamped call may reach: the receiver's own methods of
 *  that name when the receiver resolves, else every method of that name. */
function unstamped_candidates(
	call: BaseNode,
	receiver: BaseNode | undefined,
	func: FunctionNode,
): FunctionNode[] | undefined {
	if (!refresh_registry()) return undefined;
	const name = (call as any).name as string;
	if (receiver) {
		const owner = receiver_struct(receiver, func);
		const own = owner?.functions.filter((f) => f.name === name);
		if (own?.length) return own;
	}
	return methods_by_name!.get(name);
}

function clear_auto_memo(): void {
	// WeakMap has no clear() — drop the map wholesale (keys are held weakly,
	// so the old one is collectable with its nodes).
	auto_memo_leaf = new WeakMap();
}

function memo_verdict(
	memo: WeakMap<FunctionNode, Map<number, boolean>>,
	func: FunctionNode,
	depth: number,
	compute: () => boolean,
): boolean {
	let by_depth = memo.get(func);
	if (!by_depth) {
		by_depth = new Map();
		memo.set(func, by_depth);
	}
	const hit = by_depth.get(depth);
	if (hit !== undefined) return hit;
	const verdict = compute();
	by_depth.set(depth, verdict);
	return verdict;
}

/**
 * ensure/grow/clear-shaped methods (ASM_PLAN_7 tranche 7): small real
 * bodies the method-inline path can splice WITHOUT the explicit `inline`
 * marker — killing the per-call `bl` + ABI marshal at hot call sites
 * (the pidigits receipt: 282 samples in `BigInt_ensure` as a real call
 * per D2 iteration). Deliberately NARROWER than the user-marked path's
 * freedom: no raw statements (raw-only methods keep their naked-inline
 * contract), a tight statement budget, scalar params beside self, and a
 * scalar-or-void return. The standalone body is still emitted — trait
 * dispatch, method values, and overflow-arg call sites keep taking the
 * `bl`, so nothing here may skip emission.
 *
 * `depth` is the number of inline splices already open at the dispatch
 * site (build_access_node passes `active_splices.size`); the admission
 * recursion for a candidate's callees runs at `depth + 1`, so a chain
 * deeper than MAX_AUTO_SPLICE_DEPTH is refused everywhere — the plan-time
 * and emit-time verdicts then agree.
 */
export function is_auto_inline_method(func: FunctionNode, depth = 0): boolean {
	if (!auto_method_inline_on) return false;
	if (library_only && !func.is_library) return false;
	return memo_verdict(auto_memo_leaf, func, depth, () =>
		is_auto_inline_method_uncached(func, depth),
	);
}

function is_auto_inline_method_uncached(func: FunctionNode, depth: number): boolean {
	if (!func.has_body) return false;
	if (func.is_inline) return false; // explicit — the call sites already select it
	const calls = body_calls(func.statements);
	// The tight 3-statement leaf budget is the depth-0 dispatch shape
	// (tranche 7's receipts). A CHAIN LINK (depth > 0 — admitted only as
	// the callee of an admitted call-bearing candidate) rides the wider
	// budget whether or not its own body calls: a call-free grow_to-shaped
	// body is exactly as spliceable as a call-bearing one.
	const max_statements =
		calls || depth > 0 ? MAX_AUTO_CALLING_STATEMENTS : MAX_AUTO_METHOD_STATEMENTS;
	if (func.statements.length === 0 || func.statements.length > max_statements) {
		return false;
	}
	if (func.returns_move) return false;
	if (split_globals?.size && mentions_name(func.statements, split_globals)) return false;
	if (func.statements.some((s) => s.node_type === "raw") && !is_spliceable_raw_body(func)) {
		return false;
	}
	// The ensure/clear shape: self plus at most a couple of scalars. A
	// `ref self` receiver (mutable-through-the-caller's-instance) is the
	// user-inline path's proven surface (BigInt.set); wide param lists are
	// not — the set_leaf_kind receipt spliced a 7-param method whose param
	// reads fell back to global-address emission.
	if (func.params.length > MAX_AUTO_METHOD_PARAMS) return false;

	// Argument registers the params take (self counts one, a fat string two).
	let abi_regs = 0;
	for (const param of func.params) {
		// The splice's self parking is a struct-receiver contract: a scalar
		// receiver (`char.is_digit` — the receiver is a bare w-register
		// value, and `char` is no struct at all) or a fat string (a
		// ptr+len pair — the at_or receipt) mis-splices. Struct receivers
		// only.
		if (param.is_self_param) {
			if (!param.type?.name || param.type.name === "string") return false;
			if (SIMPLE_TYPES.includes(param.type.name)) return false;
			abi_regs++;
			continue;
		}
		if (param.is_variadic || param.is_variadic_tuple) return false;
		// A `mv T value` param bound to a plain scalar (`List<int>.set`) is an
		// ordinary by-value param: the splice homes it in a frame slot
		// (is_by_value_var_param).
		if ((param.is_moved || param.declaration === "var") && !is_by_value_scalar(param.type)) {
			return false;
		}
		// A borrowed `string` / `view string` (the append_string_view shape):
		// the splice homes its (ptr, len) pair in a frame slot, as the
		// standalone prologue does. A raw statement would read the pair
		// from the arg registers, which the reload plan doesn't model.
		if (is_borrowed_string_param(param.type)) {
			if (contains_raw(func.statements)) return false;
			abi_regs += 2;
			continue;
		}
		abi_regs++;
		if (!SIMPLE_TYPES.includes(param.type.name)) return false;
		if (param.type.is_array || param.type.is_view) return false;
		if (param.type.is_ref) return false;
		// A nullable scalar param rides the (value, flag) pair ABI and a
		// nullable scalar return the x8 sret buffer; the inline splice parks
		// params in callee-saved registers as plain scalars, which corrupts
		// both. Keep such functions on the real `bl` path.
		if (param.type.is_nullable) return false;
	}
	if (abi_regs > 8) return false;
	// Param shadowing corrupts the inline path the same way it corrupts
	// the flat path (params park in registers that shadowed locals would
	// grab) — a body redeclaring a param name refuses.
	const param_names = new Set(func.params.filter((p) => !p.is_self_param).map((p) => p.name));
	if (declares_any_name(func.statements, param_names)) return false;
	if (func.return_type?.is_array || func.return_type?.is_view) return false;
	if (func.return_type?.is_nullable) return false;
	// A `ptr T` return is a plain address in x0 (the slot accessors), not
	// the struct sret its element name would suggest.
	if (
		func.return_type?.name &&
		func.return_type.name !== "void" &&
		!func.return_type.is_pointer &&
		!SIMPLE_TYPES.includes(func.return_type.name)
	) {
		return false;
	}

	// LEAF: the body may not call anything — admitted unconditionally
	// (the original tranche-7 shape). A body that calls admits only under
	// the call-bearing cost model: every call splices through (the callee
	// is itself admitted at the next depth, or a user-`inline` method the
	// splice path already handles) or is an `foreign` (a `bl` either way).
	// The ensure→grow_int chain then expands with ZERO bls on the hot
	// path — grow_int's `if self.cap >= needed return` fast path inlines
	// into the caller's loop and only realloc/memset stay, on the cold
	// path. The original +52–62% regression for this shape was the leaked
	// nir_site_allocs clear in build_inline_method (see there), not an
	// intrinsic cost.
	if (!calls) return true;
	if (!auto_calling_inline_on) return false;
	if (depth >= MAX_AUTO_SPLICE_DEPTH) return false;
	return body_calls_splice_through(func.statements, depth, func);
}

/**
 * A raw-only method body the naked splice (build_inline_method →
 * build_naked_inline) can paste at the call site: aarch64 asm (no
 * companion-C), no call or return of its own (it would leave the host),
 * no frame access, and no callee-saved register besides x19 (the splice
 * emulates only the x19 = self prologue). The slot accessors
 * (`Buffer.slot_ptr`, `StableList.slot_ptr_tail`) are the shape: two to
 * eight address-arithmetic instructions behind a full call frame.
 */
function is_spliceable_raw_body(func: FunctionNode): boolean {
	if (!func.statements.every((s) => s.node_type === "raw")) return false;
	for (const stmt of func.statements) {
		const raw = stmt as unknown as { value?: string; is_c?: boolean; scope?: string };
		if (raw.is_c || raw.scope === "file") return false;
		const code = (raw.value ?? "")
			.split("\n")
			.map((l) => l.replace(/\/\/.*$/, "").trim())
			.filter((l) => l !== "");
		for (const line of code) {
			if (/^(bl|blr|br|ret|svc|b)\b/.test(line)) return false;
			if (/\b(sp|x29|x30|[xw]2[0-8])\b/.test(line)) return false;
		}
	}
	return true;
}

/** A by-value `string` or `view string` param: a (ptr, len) pair the caller
 *  keeps alive for the call (not `ref`, not an array, not nullable). */
function is_borrowed_string_param(type: {
	name: string;
	is_ref?: boolean;
	is_array?: boolean;
	is_nullable?: boolean;
}): boolean {
	return type.name === "string" && !type.is_ref && !type.is_array && !type.is_nullable;
}

/** A plain scalar passed by value in one register. */
function is_by_value_scalar(type: ParameterNode["type"]): boolean {
	if (type.is_ref || type.is_array || type.is_view || type.is_nullable) return false;
	return type.name !== "string" && SIMPLE_TYPES.includes(type.name);
}

function contains_raw(node: BaseNode | BaseNode[] | null | undefined): boolean {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node)) return node.some((n) => contains_raw(n));
	if ((node as any).node_type === "raw") return true;
	return child_nodes(node).some((c) => contains_raw(c as BaseNode));
}

function body_calls(node: BaseNode | BaseNode[] | null | undefined): boolean {
	if (!node) return false;
	if (Array.isArray(node)) {
		for (const item of node) {
			if (body_calls(item)) return true;
		}
		return false;
	}
	if (typeof node !== "object") return false;
	const nt = (node as any).node_type;
	if (nt === "access_func" || nt === "func_call") return true;
	for (const child of child_nodes(node)) {
		if (body_calls(child as BaseNode)) return true;
	}
	return false;
}

/**
 * The call-bearing cost model: every call in the subtree must either be
 * an `foreign` (a `bl` whether the host splices or not — the expansion
 * changes nothing about the call count) or splice through — the callee is
 * a user-`inline` method (the splice path already handles call-bearing
 * user bodies) or itself admitted as an auto candidate at `depth + 1`.
 * Anything else keeps the host on the real `bl` path: expanding a call
 * whose callee cannot splice replaces one `bl` with the same `bl` plus
 * parking, which is the shape the tranche-7 receipts measured as a loss.
 *
 * `resolved_function` is the checker's stamp — present on every call the
 * checker accepted, and clone_node preserves it. A call without one is
 * refused (conservative).
 */
function body_calls_splice_through(
	node: BaseNode | BaseNode[] | null | undefined,
	depth: number,
	func: FunctionNode,
	receiver?: BaseNode,
): boolean {
	if (!node) return true;
	if (Array.isArray(node)) {
		for (const item of node) {
			if (!body_calls_splice_through(item, depth, func)) return false;
		}
		return true;
	}
	if (typeof node !== "object") return true;
	const any_node = node as any;
	const nt = any_node.node_type as string;
	if (nt === "access" && any_node.access?.node_type === "access_func") {
		return (
			body_calls_splice_through(any_node.target, depth, func) &&
			body_calls_splice_through(any_node.access, depth, func, any_node.target)
		);
	}
	if (nt === "access_func" || nt === "func_call") {
		const callee = any_node.resolved_function as FunctionNode | undefined;
		if (!callee) {
			if (nt !== "access_func") return false;
			const candidates = unstamped_candidates(any_node, receiver, func);
			if (!candidates?.length) return false;
			for (const c of candidates) {
				if (c.is_foreign || c.is_inline) continue;
				if (!is_auto_inline_method(c, depth + 1)) return false;
			}
			return body_calls_splice_through(any_node.params, depth, func);
		}
		if (callee.is_foreign) return true;
		if (callee.is_inline) return true;
		return is_auto_inline_method(callee, depth + 1);
	}
	for (const child of child_nodes(node)) {
		if (!body_calls_splice_through(child as BaseNode, depth, func)) return false;
	}
	return true;
}

export function scan_inline_candidates(root: BaseNode): Map<string, BaseNode> {
	// Collect every plain `func` statement in the tree — top-level AND nested
	// inside other function bodies (the checker rejects closures, so a nested
	// body only references its own params/locals and globals, making it safe
	// to inline anywhere). Struct/trait/extend subtrees are skipped: their
	// FunctionNodes are methods (labeled Struct_name, self-typed) served by
	// the method-inline path, not the flat function namespace.
	const counts = new Map<string, number>();
	const defs = new Map<string, FunctionNode>();
	collect_function_statements(root, counts, defs);

	const result = new Map<string, BaseNode>();
	for (const [name, func] of defs) {
		// A name defined by more than one function is ambiguous in the flat
		// call namespace (duplicate labels at emission) — never inline it.
		if ((counts.get(name) ?? 0) !== 1) continue;
		if (is_inline_candidate(func)) {
			result.set(name, func);
		}
	}
	return result;
}

function collect_function_statements(
	node: BaseNode | null | undefined,
	counts: Map<string, number>,
	defs: Map<string, FunctionNode>,
) {
	if (!node || typeof node !== "object") return;
	const any_node = node as any;
	const nt = any_node.node_type as string;
	if (nt === "struct" || nt === "trait" || nt === "extend") return;
	if (nt === "func") {
		const func = node as FunctionNode;
		if (func.name) {
			counts.set(func.name, (counts.get(func.name) ?? 0) + 1);
			defs.set(func.name, func);
		}
	}
	for (const child of child_nodes(node)) {
		collect_function_statements(child, counts, defs);
	}
}

function is_inline_candidate(func: FunctionNode): boolean {
	if (!func.has_body) return false;
	if (func.is_inline) return false;
	if (func.statements.length === 0 || func.statements.length > MAX_STATEMENTS) return false;
	if (func.returns_move) return false;
	// Raw-block (FFI) functions have arch-specific bodies (`#arch: c`,
	// companion-C (`#c`), raw asm, …) that the general inline path can't
	// splice in: a companion-C body emits nothing inline, leaving the call a
	// no-op (the args get set up then discarded). Such functions are already
	// emitted as standalone callable symbols, so force a real `bl` instead.
	if (func.statements.some((s) => s.node_type === "raw")) return false;

	let abi_regs = 0;
	for (const param of func.params) {
		if (param.is_variadic || param.is_variadic_tuple) return false;
		// An array/view param's Type NAME is its element type (`int[]` is
		// name "int" + is_array), so the SIMPLE_TYPES check below doesn't
		// exclude it — but the inline path parks params in callee-saved
		// registers as scalars, which corrupts pointer-passed aggregates.
		if (param.type.is_array || param.type.is_view) return false;
		if (param.is_moved) return false;
		if (param.declaration === "var") return false;
		// A nullable scalar param rides the (value, flag) pair ABI and a
		// nullable scalar return the x8 sret buffer; the inline splice parks
		// params in callee-saved registers as plain scalars, which corrupts
		// both. Keep such functions on the real `bl` path.
		if (param.type.is_nullable) return false;
		// A borrowed `string` (the (ptr, len) pair) and a `ref` integer (the
		// address of the caller's storage) are homed in frame slots, the
		// standalone prologue's shape (build_inline_function) — json_skip_ws.
		if (param.type.name === "string") {
			if (param.type.is_ref) return false;
			abi_regs += 2;
			continue;
		}
		if (!SIMPLE_TYPES.includes(param.type.name)) return false;
		if (param.type.is_ref && !is_int_type(param.type.name)) return false;
		abi_regs += 1;
	}
	if (abi_regs > 8) return false;
	// A body that redeclares a param name (shadowing) can't be inlined: the
	// inline path parks params in callee-saved registers that emit paths
	// consult BEFORE slot-resident locals, so the shadowed local's reads
	// would grab the param register instead (standalone callers resolve the
	// same shapes correctly — this is the known name-keyed divergence class).
	const param_names = new Set(func.params.map((p) => p.name));
	if (declares_any_name(func.statements, param_names)) return false;

	// Same array/view exclusion for the return: it rides pointer conventions
	// (and e.g. an array-literal return emits data the inline path can't
	// splice — a bare `1, 2, 3` line reached the assembler).
	if (func.return_type?.is_array || func.return_type?.is_view) return false;
	if (func.return_type?.is_nullable) return false;
	if (
		func.return_type &&
		func.return_type.name &&
		func.return_type.name !== "void" &&
		!SIMPLE_TYPES.includes(func.return_type.name)
	) {
		return false;
	}

	const string_params = new Set(
		func.params.filter((p) => p.type.name === "string").map((p) => p.name),
	);
	const frame_homed = string_params.size > 0 || func.params.some((p) => p.type.is_ref);
	if (!is_leaf(func.statements, string_params, frame_homed)) return false;
	// A frame-homed body splices with at most one loop: json_skip_ws's scan
	// wins spliced (its params ride spare registers, asm_splice_slots.ts),
	// while json_read_float (two loops, float accumulators) measured +6–8%
	// on json-serde-typed spliced.
	return !frame_homed || count_loops(func.statements, new Set()) <= 1;
}

function count_loops(nodes: BaseNode[], visited: Set<object>): number {
	let n = 0;
	for (const node of nodes) {
		if (!node || typeof node !== "object" || visited.has(node)) continue;
		visited.add(node);
		const nt = (node as any).node_type;
		if (nt === "while" || nt === "for") n++;
		n += count_loops(child_nodes(node) as BaseNode[], visited);
	}
	return n;
}

/** Whether any `declare` node in the subtree names one of `names` (param
 *  shadowing). */
function declares_any_name(
	node: BaseNode | BaseNode[] | null | undefined,
	names: Set<string>,
): boolean {
	if (!node) return false;
	if (Array.isArray(node)) {
		for (const item of node) {
			if (declares_any_name(item, names)) return true;
		}
		return false;
	}
	if (typeof node !== "object") return false;
	const any_node = node as any;
	if (any_node.node_type === "declare" && names.has(any_node.name as string)) return true;
	for (const child of child_nodes(any_node)) {
		if (declares_any_name(child as BaseNode, names)) return true;
	}
	return false;
}

function is_leaf(
	statements: BaseNode[],
	string_params: Set<string> = new Set(),
	frame_homed = false,
): boolean {
	const visited = new Set<object>();
	for (const stmt of statements) {
		if (!check_leaf(stmt, visited, string_params, frame_homed)) return false;
	}
	return true;
}

function check_leaf(
	node: BaseNode | undefined,
	visited: Set<object>,
	string_params: Set<string>,
	frame_homed: boolean,
): boolean {
	if (!node || typeof node !== "object") return true;
	if (visited.has(node)) return true;
	visited.add(node);

	const nt = (node as any).node_type;
	if (nt === "func_call") return false;
	// A raw block anywhere (not just at the top level — inside a `switch`,
	// loop or `#if` arm) reads its params from the ABI registers, which the
	// splice's frame-homed string/ref params don't reload.
	if (nt === "raw" && frame_homed) return false;
	if (nt === "access" && (node as any).access?.node_type === "access_func") {
		// `s.at(i)` on a string param is the inline byte load
		// (string_at_inline_base reads the param's frame slot), not a call.
		const target = (node as any).target;
		const access_func = (node as any).access;
		const string_at =
			access_func.name === "at" &&
			access_func.params?.length === 1 &&
			target?.node_type === "value" &&
			string_params.has(target.value);
		if (!string_at) return false;
	}
	if (nt === "func") return false;

	for (const child of child_nodes(node)) {
		if (!check_leaf(child as BaseNode, visited, string_params, frame_homed)) return false;
	}

	return true;
}
