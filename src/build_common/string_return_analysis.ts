import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import Type from "../nodes/Type.ts";
import { mono_type_name } from "./mono_name.ts";

/**
 * The type tables the string-return analysis needs. Both backends'
 * BuildStatus satisfies this shape.
 */
export interface StringAnalysisTable {
	structs: StructNode[];
	traits: TraitNode[];
	/** Functions/methods whose string return is a fresh owned heap allocation
	 *  the caller frees (populated by each backend's gather pass). */
	heap_returning_functions?: Set<string>;
}

const EMPTY_SET: Set<string> = new Set();

/**
 * The container/buffer BORROW accessor family — method calls that return a
 * view into the receiver's existing storage rather than a fresh value:
 * `.at(i)`, `.at_or(i, fallback)` (it returns `self.at(i)` — or the caller's
 * OWN fallback temp), `.at_or_panic(i)` (the trapping `at`), `.first()`,
 * `.slice(...)`, `.get_or(...)` / `.get_or_panic(...)` (they return
 * `self.values.load(idx)` — or the caller's own fallback temp), and the
 * backing Buffer slot-load primitive `load_T`. A `mv out T` accessor
 * (`owned_return`, e.g. `pop` / `move_T`) relinquishes the slot and is NOT
 * in this family — and neither is plain `.get(...)`: user code defines
 * owning `get` methods, so the declaration-side gates admit the library
 * containers' `get` by receiver type (is_library_container_get).
 */
export function is_container_borrow_accessor_name(name: string): boolean {
	return (
		name === "at" ||
		name === "at_or" ||
		name === "at_or_panic" ||
		name === "at_or_null" ||
		name === "first" ||
		name === "slice" ||
		name === "get_or" ||
		name === "get_or_panic" ||
		name === "load" ||
		// StableList's directory-chunk load (the stable-address container): the tail half of
		// its `at` — a slot borrow exactly like `load`, routed through the
		// chunk directory. In the family so a two-branch `at` (chunk 0 via
		// `load`, later chunks via `load_tail`) classifies as a borrow on
		// BOTH branches — a heap join would make the desugared `for of`
		// binding free the slot's pointer.
		name === "load_tail"
	);
}

/**
 * Whether `node` (an access expression) is a plain `.get(k)` on a LIBRARY
 * container value — the same slot byte-load its `get_or`/`get_or_panic`
 * siblings are (zero-value on miss, a slot borrow otherwise). Plain `get`
 * cannot join the NAME-based borrow accessor family: user code freely
 * defines owning `get` methods (a generic trait's `func get = (self,
 * out T)` notably), and the family also gates string-return heapness at
 * aarch64 trait-dispatch sites. The declaration-side gates (the B1 strdup
 * repair and the receiver-carrier stamp) admit it by RECEIVER TYPE instead.
 */
export function is_library_container_get(node: unknown): boolean {
	const access = node as
		| {
				node_type?: string;
				access?: { node_type?: string; name?: string };
				target?: { type?: { name?: string; is_view?: boolean; is_array?: boolean } };
		  }
		| undefined;
	if (!access || access.node_type !== "access") return false;
	const inner = access.access;
	if (!inner || inner.node_type !== "access_func" || inner.name !== "get") return false;
	const recv = access.target?.type;
	if (!recv?.name || recv.is_view || recv.is_array) return false;
	return (
		recv.name === "Map" ||
		recv.name === "List" ||
		recv.name === "Buffer" ||
		recv.name === "StableList" ||
		recv.name === "HandleBuffer" ||
		// Arena<T>: `get` is `self.values.load(handle.index)` — the same slot
		// byte-load (the mv value-struct `load` keeps its string fields
		// borrowed from the slot), admitted by receiver type for the same
		// reason as the containers above.
		recv.name === "Arena" ||
		/^(Map|List|Buffer|StableList|HandleBuffer|Arena)_/.test(recv.name)
	);
}

/**
 * Whether `fn_name` is one of the borrow accessors whose CALL SITES treat
 * the string result as a non-owned borrow (mirroring the C backend's
 * `is_string_borrow`, which recognizes exactly `.at`/`.first`). Inside such
 * a function's own body a returned container borrow stays a borrow; inside
 * any other function it is normalized into an owned copy at the return
 * site (see build_return_node), so it counts as owned for classification.
 */
export function is_call_site_borrow_accessor(fn_name: string | undefined): boolean {
	// `load` is the backing Buffer slot-load primitive (the low-level `at`):
	// its string result is a BORROW of the slot, exactly like `at`/`first` —
	// the aarch64 backend already classifies it through
	// `is_container_borrow_accessor_name` (which includes it), so the C
	// call-site rule must match or a `var v = buf.load(i)` local is freed
	// (freeing the slot's buffer the container still owns).
	return fn_name === "at" || fn_name === "first" || fn_name === "load";
}

/**
 * STRUCT_PLAN_3 B1 cutover: whether `decl` is the checker-hoisted `_recv_N`
 * RECEIVER CARRIER of a container borrow accessor (`xs.at(i).text` hoists
 * `var _recv_N = xs.at(i)` so the loaded element's heap resources get a
 * scope-exit destroy). The carrier is an EXPRESSION-TEMP consumer, not a
 * binding: it keeps the slot's alias, so it must NOT take the mv
 * binding's strdup and its scope-exit destroy must not free the aliased
 * string fields — a `return _recv_N.field` (a view) hands the caller a pair
 * the carrier's own cleanup would free. Both backends' declaration strdup
 * and destroy walks skip it (the pre-B1 "expression temps reclaim nothing"
 * convention; a load_T's deep-copied CONTAINER fields leak per expression
 * use — the documented bounded posture).
 */
export function is_borrow_accessor_carrier(decl: { name?: string; value?: unknown }): boolean {
	if (!decl.name?.startsWith("_recv_")) return false;
	const value = decl.value as
		| { node_type?: string; access?: { node_type?: string; name?: string; owned_return?: boolean } }
		| undefined;
	if (value?.node_type !== "access" || value.access?.node_type !== "access_func") return false;
	if (value.access.owned_return) return false;
	// Plain `.get(k)` on a library container is the same slot borrow (see
	// is_library_container_get for why it cannot join the name family) — its
	// carriers were stranded outside this check and took the generic
	// owning-struct teardown, freeing the slot's aliased string fields.
	return (
		is_container_borrow_accessor_name(value.access.name ?? "") || is_library_container_get(value)
	);
}

/**
 * Whether `node` is a container/buffer borrow accessor CALL (an
 * `access_func` named `.at`/`.first`/`.slice`/`load_T` without
 * `owned_return`) — the value it produces is a borrow of the receiver's
 * storage, not a fresh allocation.
 */
export function is_container_borrow_access(node: any): boolean {
	return (
		!!node &&
		node.node_type === "access" &&
		node.access?.node_type === "access_func" &&
		!node.access.owned_return &&
		is_container_borrow_accessor_name(node.access.name)
	);
}

/**
 * Whether a value node denotes a BORROWED string — a pointer into storage the
 * receiver does not own (an array element accessed via `.at()`/`.first()`, or
 * `init.args.at(n)` which points into the C runtime's `argv`). Borrowed
 * strings must NOT be freed by auto_free or by reassignment: freeing them
 * reclaims memory owned by the container (or argv), crashing with
 * "pointer being freed was not allocated". A method with `owned_return`
 * (`mv out T`) produces a fresh allocation, not a borrow, so it remains
 * owned. This is the C backend's per-expression borrow test; it is defined
 * here so the accessor-name rule has exactly one source (the aarch64
 * backend's heap-string ownership tracking classifies through the same
 * `.at`/`.first` call-site rule via `is_call_site_borrow_accessor`).
 */
export function is_string_borrow(node: BaseNode | undefined): boolean {
	if (!node || node.node_type !== "access") return false;
	const access = (node as AccessNode).access;
	if (access.node_type !== "access_func") return false;
	const func = access as AccessFunctionCallNode;
	return is_call_site_borrow_accessor(func.name) && !func.owned_return;
}

/**
 * Whether `target` (the receiver of a `.to_string()` call) is a `view string`
 * VALUE — a named view local/param (the checker stamps variable references
 * with the declared type, and substitute_type preserves `is_view` across
 * monomorphization) or an inline `.slice(...)` chain (a slice call always
 * produces a view, even when its cached type lost the modifier). Such a call
 * MATERIALIZES a fresh owned heap copy (malloc + memcpy), unlike
 * `to_string` on an owned string (the `string_to_string` identity).
 */
export function is_view_materialization_target(target: any): boolean {
	if (!target || typeof target !== "object") return false;
	if (target.type?.is_view) return true;
	return (
		target.node_type === "access" &&
		target.access?.node_type === "access_func" &&
		!target.access.owned_return &&
		target.access.name === "slice"
	);
}

/**
 * Whether a function has any `return <expr>` statement in its body (used by
 * the C backend's gather, which registers every string-returning function
 * that actually returns — the backend strdup's borrows at the return site,
 * so ANY return hands the caller an owned heap copy).
 */
export function has_return_statement(func: FunctionNode): boolean {
	let has = false;
	const walk = (n: any): void => {
		if (!n || typeof n !== "object" || has) return;
		if (n.node_type === "return" && n.value) {
			has = true;
			return;
		}
		if (n.node_type === "func") return; // don't descend into nested funcs
		for (const k of Object.keys(n)) {
			if (k === "node_type") continue;
			const val = (n as any)[k];
			if (Array.isArray(val)) for (const item of val) walk(item);
			else if (val && typeof val === "object") walk(val);
		}
	};
	for (const stmt of func.statements ?? []) walk(stmt);
	return has;
}

/**
 * Names of string variables in `func` that hold a BORROW (a non-owned pointer)
 * for the duration of the function, not a fresh heap allocation: string
 * parameters, and string locals that are NEVER assigned a heap-producing value
 * (a function call, a non-borrow method call, or a string concatenation). A
 * `return <name>` of such a variable is a borrow return — the caller must NOT
 * free it. Used by value_is_owned_string to avoid mis-classifying bare-variable
 * returns as owned.
 *
 * A local initialized from a literal / borrow accessor / field is a borrow
 * candidate, but any reassignment that produces a heap value (e.g.
 * `result = result + sep`) makes it owned from that point on — so the variable
 * is scanned across its declaration AND all reassignments. Treating such a var
 * as a borrow would leak its final heap value (the caller wouldn't free it).
 *
 * A local whose DECLARATION initializer is a container-borrow accessor
 * (`.at(i)`/`.first()`/…, per `is_container_borrow_accessor_name`) is a borrow
 * only inside the call-site borrow accessors' own bodies (`at`/`first`).
 * Anywhere else the borrow is normalized when it escapes (the return site
 * strdup's it into an owned copy for the caller), so the variable counts as
 * owned for return classification. Only the declaration init is reclassified:
 * a borrow RE-assignment (`t = ys.at(1)` after a literal init) keeps the
 * variable a borrow, matching the return-site emission decision.
 */
export function borrow_string_names(func: FunctionNode): Set<string> {
	const borrow = new Set<string>();
	for (const param of func.params ?? []) {
		if (param.type?.name === "string" && !param.is_self_param) {
			borrow.add(param.name);
		}
	}
	const fn_is_borrow_accessor = is_call_site_borrow_accessor(func.name);
	const string_var_names = new Set<string>();
	const owned = new Set<string>();
	const isHeapRhs = (rhs: any, decl_init: boolean): boolean => {
		if (!rhs) return false;
		const nt = rhs.node_type;
		if (nt === "op") return true;
		if (nt === "func_call") return true;
		if (nt === "access") {
			const acc = rhs.access;
			if (acc?.node_type === "access_func") {
				// Borrow accessors (`.at`/`.first`/`.slice`/`load_T` without
				// owned_return) yield a view into existing storage, not a fresh
				// heap allocation. Everything else (to_string, pop, ...) is heap.
				const isBorrowAccessor = !acc.owned_return && is_container_borrow_accessor_name(acc.name);
				if (isBorrowAccessor) {
					return !fn_is_borrow_accessor && decl_init;
				}
				return true;
			}
			return false; // access_field → borrow
		}
		// Literal, bare-value alias, etc. → conservatively not heap (borrow).
		return false;
	};
	const visit = (n: any): void => {
		if (!n || typeof n !== "object") return;
		if (n.node_type === "declare" && n.type?.name === "string" && n.name) {
			string_var_names.add(n.name);
			if (isHeapRhs(n.value, true)) owned.add(n.name);
		} else if (n.node_type === "assign" && n.left_value?.node_type === "value" && !n.operator) {
			const name = n.left_value.value;
			if (string_var_names.has(name) && isHeapRhs(n.right_value, false)) owned.add(name);
		}
		if (n.node_type === "func") return; // don't descend into nested funcs
		for (const k of Object.keys(n)) {
			if (k === "node_type") continue;
			const val = (n as any)[k];
			if (Array.isArray(val)) for (const item of val) visit(item);
			else if (val && typeof val === "object") visit(val);
		}
	};
	for (const stmt of func.statements ?? []) visit(stmt);
	for (const name of string_var_names) {
		if (!owned.has(name)) borrow.add(name);
	}
	return borrow;
}

// Whether a returned expression produces a fresh owned heap string (that the
// caller must free), as opposed to a borrowed field, a variable, or a static
// string literal. Recurses through match/switch branches so a match returning
// only literals (e.g. `return match c { case 1 -> "A" ... }`) is NOT owned.
//
// `visiting` tracks methods currently being analyzed (by mangled key) to break
// cycles when a method returns another method that returns it.
//
// `borrow_names` is the set of string variable names in the function currently
// being analyzed that hold a BORROW (string parameters, and locals initialized
// from a borrow accessor / literal / another borrow). A `return <name>` of one
// of these is a borrow return, not an owned heap return — the caller must NOT
// free it. Without this, `func echo(string s, out string) { return s }` is
// mis-classified as heap-returning and the caller frees the borrowed pointer
// (crashing on a static literal / double-freeing the caller's storage).
//
// `enclosing_fn` is the name of the function whose body the expression belongs
// to. A container/borrow accessor call (`.at`/`.first`/`.slice`/`load_T`)
// counts as a borrow ONLY inside the call-site borrow accessors' own bodies
// (`at`/`first`, whose call sites treat the result as a non-owned borrow);
// returned from any other function it is normalized into an owned copy at the
// return site (the aarch64 backend strdup's it, mirroring the C backend's
// boundary-strdup), so it counts as owned here.
export function value_is_owned_string(
	v: any,
	table: StringAnalysisTable,
	visiting?: Set<string>,
	borrow_names?: Set<string>,
	enclosing_fn?: string,
): boolean {
	if (!visiting) visiting = new Set<string>();
	if (!borrow_names) borrow_names = EMPTY_SET;
	if (!v || typeof v !== "object") return false;
	if (v.node_type === "value") {
		// String literals are static storage (not owned). A bare variable
		// reference is owned only if it is a local holding a fresh heap
		// allocation — a parameter or a borrow-initialized local is a borrow.
		// A numeric literal (e.g. `return 0` for a missing key in a
		// string-returning function) is null, never a heap allocation.
		const isLiteral = typeof v.value === "string" && v.value.startsWith('"');
		const isNumeric = typeof v.value === "string" && /^(\+|-)?\d+$/.test(v.value);
		return !isLiteral && !isNumeric && !borrow_names.has(v.value);
	}
	if (v.node_type === "op") return true;
	// `p[i]` / `arr[i]` (unsafe Nomen element reads — e.g. a rewritten
	// `Array.at` body): the element lives in the target's existing storage,
	// so like a field access it is a BORROW, never a fresh heap allocation.
	if (v.node_type === "index") return false;
	if (v.node_type === "access") {
		if (v.access?.node_type === "access_field") return false;
		if (v.access?.node_type === "access_func") {
			const raw = v.access.name as string;
			const mangled = (v.access.mangled_name as string) || raw;
			if (mangled.startsWith("_string_interpolate_")) return true;
			if (mangled.endsWith("_to_string") && mangled !== "string_to_string") return true;
			if (raw === "to_string" && v.target?.type?.name && v.target.type.name !== "string")
				return true;
			// `.to_string()` on a `view string` receiver materializes a fresh
			// owned heap copy — an OWNED return. Must be checked before the
			// method resolution below, which resolves the view builtin to
			// `string_to_string` (a raw #arch body with no return statements)
			// and would mis-classify it as a borrow.
			if (raw === "to_string" && is_view_materialization_target(v.target)) return true;
			// Container / buffer BORROW accessors return a view into the
			// receiver's existing storage — never a fresh heap allocation.
			// Inside the accessor methods' OWN bodies (`at`/`first`, e.g. a
			// monomorphized `List<string>.at` whose body is `return
			// self.items.load_T(i)`) the result stays a borrow: call sites of
			// `.at`/`.first` treat it as non-owned and never free it (mirrors
			// the C backend's `is_string_borrow`), and the unresolved-receiver
			// fallback below must not mis-classify it as heap either. Returned
			// from any OTHER function, the borrow is normalized at the return
			// site (strdup'd into an independent copy for the caller — the
			// same contract as the C backend), so it counts as OWNED here and
			// the function is classified heap-returning.
			// A `mv out T` accessor (`owned_return`, e.g. `pop`) relinquishes
			// the slot and IS owned, so it is excluded.
			if (!v.access.owned_return && is_container_borrow_accessor_name(raw)) {
				return !is_call_site_borrow_accessor(enclosing_fn);
			}
			// Resolve the method to its implementation(s) and classify by what
			// they actually return. Without this, a wrapper like
			// `func f = (Speaker s, out string) { return s.speak() }` is
			// conservatively marked heap-returning, so its caller frees the
			// result — but `speak` returns a borrow of a mv field
			// (`self.name`), so freeing it double-frees the field / frees a
			// static literal and crashes at cleanup.
			const resolved = method_call_returns_owned(v, table, visiting);
			if (resolved !== undefined) return resolved;
			// Unknown method: conservatively treat as owned (it may build a string).
			return true;
		}
		return false;
	}
	if (v.node_type === "func_call") {
		const raw = v.name as string;
		const mangled = (v.mangled_name as string) || raw;
		if (mangled.startsWith("_string_interpolate_")) return true;
		// A call to another function returning string: conservatively owned.
		return true;
	}
	if (v.node_type === "match" || v.node_type === "switch") {
		// A match whose arms alias its scrutinee temp's payload normalizes its
		// own branches (every aliased value strdup's at the arm — the blob's
		// payloads are reclaimed at match end): its result is owned.
		if (match_arms_alias_payload_yields(v)) return true;
		const branches: any[] = [];
		if (Array.isArray(v.cases)) for (const c of v.cases) if (c?.branch) branches.push(c.branch);
		if (v.else_branch) branches.push(v.else_branch);
		if (Array.isArray(v.branches)) for (const b of v.branches) branches.push(b);
		for (const b of branches) {
			const stmts = b?.statements ?? [];
			for (const s of stmts) {
				// Arrow branches (`-> expr`) wrap the result in a `let`; `=>`
				// branches wrap it in a `return`. Unwrap to the real expression.
				if (s?.node_type === "let" || s?.node_type === "return") {
					if (value_is_owned_string(s.value, table, visiting, borrow_names, enclosing_fn))
						return true;
				} else if (value_is_owned_string(s, table, visiting, borrow_names, enclosing_fn)) {
					return true;
				}
			}
		}
		return false;
	}
	// Any other expression kind: conservatively owned.
	return true;
}

// Resolve a method-call access node (`receiver.method(...)`) to whether its
// result is an owned heap string, by inspecting the implementation body.
// Returns `undefined` when the target can't be resolved (caller falls back to
// a conservative guess).
function method_call_returns_owned(
	v: any,
	table: StringAnalysisTable,
	visiting: Set<string>,
): boolean | undefined {
	const method_name = v.access.name as string;
	const recv_type = type_from_value_node(v.target);
	const recv_name = recv_type?.name;
	if (!recv_name) return undefined;

	// Trait-typed receiver: dispatches to a conforming implementation, which
	// hands back the raw pointer it returns (aarch64 does not strdup at the
	// dispatch site). The result is owned only if EVERY conformer's method
	// returns an owned string; if any returns a borrow (or we can't tell),
	// treat as not-owned — never free, since freeing a borrow double-frees a
	// field. This matches the call-site behaviour in build_access_node, which
	// never marks a trait-dispatched result as heap.
	if (table.traits.find((t) => t.name === recv_name)) {
		// A trait-dispatched `string` method returns an OWNED heap string: the
		// conformer's return boundary normalizes every path (a literal or a
		// field/param borrow is strdup'd into a fresh copy), exactly like a
		// direct call — so the caller owns and frees the result. Classifying
		// from the conformers' bodies would mis-read a literal return as a
		// borrow and skip the mv wrapper's free (the enum/match-binding
		// leak). A container-borrow accessor (`at`/`first`/…) is the
		// exception: its result is a view into the receiver's storage.
		if (is_container_borrow_accessor_name(method_name)) return false;
		const conformers = table.structs.filter((s) => s.traits.includes(recv_name));
		let found = false;
		for (const conf of conformers) {
			const m = (conf.functions ?? []).find((f) => f.name === method_name);
			if (!m || !(m as FunctionNode).has_body) continue;
			found = true;
			if ((m as FunctionNode).return_type?.name !== "string") return false;
		}
		if (!found) return undefined;
		return true;
	}

	// Concrete receiver: resolve the struct's method, accounting for
	// monomorphized names (e.g. `Foo<int>` → `Foo_int`).
	let struct_name = recv_name;
	if (recv_type.type_args?.length) {
		const mono = mono_type_name(recv_name, recv_type.type_args);
		if (table.structs.find((s) => s.name === mono)) struct_name = mono;
	} else if (recv_type.is_array && !recv_type.is_view) {
		// A FIXED-SIZE array receiver (`Array("a","b")` / `T[N]`) is typed
		// name=<element>, is_array=true — its methods live on the Array<T>
		// monomorphization, NOT on the element struct (without this,
		// String.at_or would shadow Array<string>.at_or by name and
		// mis-classify the call).
		const inner = recv_type.type_args?.[0]?.name ?? recv_name;
		const elem_type = new Type(inner);
		const mono = mono_type_name("Array", [elem_type]);
		if (table.structs.find((s) => s.name === mono)) struct_name = mono;
	}
	const struct = table.structs.find((s) => s.name === struct_name);
	if (struct) {
		const m = (struct.functions ?? []).find((f) => f.name === method_name);
		if (m && (m as FunctionNode).has_body) {
			return function_returns_owned(
				m as FunctionNode,
				table,
				visiting,
				`${struct_name}_${method_name}`,
			);
		}
		// Not defined on the struct itself: fall back to conforming traits'
		// DEFAULT bodies (e.g. `Frank: Dancer` inheriting `Dancer.dance`).
		// Without this the call falls through to the caller's conservative
		// owned guess, which can free a default impl's static-literal return.
		for (const trait_name of struct.traits ?? []) {
			const trait = table.traits.find((t) => t.name === trait_name);
			const tm = trait?.functions.find((f) => f.name === method_name);
			if (tm && (tm as FunctionNode).has_body) {
				return function_returns_owned(
					tm as FunctionNode,
					table,
					visiting,
					`${trait_name}_${method_name}`,
				);
			}
		}
	}
	return undefined;
}

/**
 * Whether a function/method has any `return` whose expression produces an
 * owned heap string. `key` is the mangled identity used for cycle protection.
 * Callers that have the FunctionNode at hand should also stamp the result on
 * it (`returns_string_borrow`) so the classification is node-readable once.
 */
export function function_returns_owned(
	func: FunctionNode,
	table: StringAnalysisTable,
	visiting: Set<string>,
	key: string,
): boolean {
	// A `view` return (e.g. `List<T>.slice`'s `out view T`) is the universal
	// (ptr, len) struct, not a heap string — never heap-returning.
	if (func.return_type?.name !== "string" || func.return_type?.is_view) return false;
	// A `mv out string` declaration IS the ownership contract: the callee
	// hands the caller an owned value by signature. Classify from the
	// declaration instead of the body — raw `#arch` returns are invisible to
	// the walk below (only a dead `return ""` fallback is visible), which
	// would mis-classify e.g. File.raw_read_all as borrow-returning.
	if (func.returns_move) return true;
	if (visiting.has(key)) return false;
	visiting.add(key);
	// Compute this function's borrow string names (params + borrow-initialized
	// locals) so `return <bare var>` of a borrow is classified correctly.
	const borrow_names = borrow_string_names(func);
	let has_owned_return = false;
	const walk = (n: any): void => {
		if (!n || typeof n !== "object") return;
		if (n.node_type === "return" && n.value) {
			if (value_is_owned_string(n.value, table, visiting, borrow_names, func.name))
				has_owned_return = true;
		}
		if (n.node_type === "func") return;
		for (const k of Object.keys(n)) {
			if (k === "node_type") continue;
			const val = (n as any)[k];
			if (Array.isArray(val)) for (const item of val) walk(item);
			else if (val && typeof val === "object") walk(val);
		}
	};
	for (const stmt of func.statements ?? []) walk(stmt);
	visiting.delete(key);
	return has_owned_return;
}

/**
 * Whether a string-returning function's returns hand back a BORROW rather
 * than a fresh heap allocation (the shared classification behind the
 * `returns_string_borrow` node stamp). Non-string-returning functions
 * return false (the stamp is meaningless for them).
 */
export function function_returns_string_borrow(
	func: FunctionNode,
	table: StringAnalysisTable,
): boolean {
	if (func.return_type?.name !== "string" || func.return_type?.is_view) return false;
	return !function_returns_owned(func, table, new Set<string>(), func.name);
}

/**
 * Collect the value expressions a match/switch/if-expression's branches assign
 * to the join target — each `-> expr` / `let expr` branch's LetNode value, plus
 * any explicit `return expr` inside `=>`/block-form branches.
 */
export function collect_expression_branch_values(node: any): any[] {
	const out: any[] = [];
	const visit_block = (block: any): void => {
		for (const stmt of block?.statements ?? []) {
			if (stmt?.node_type === "let") {
				out.push(stmt.value);
			} else if (stmt?.node_type === "return" && stmt.value) {
				out.push(stmt.value);
			}
		}
	};
	if (!node || typeof node !== "object") return out;
	if (node.node_type === "match") {
		for (const match_case of node.cases ?? []) visit_block(match_case?.branch);
		visit_block(node.else_branch);
	} else if (node.node_type === "switch") {
		for (const switch_case of node.cases ?? []) visit_block(switch_case?.branch);
		visit_block(node.else_branch);
	} else if (node.node_type === "if") {
		visit_block(node.if_branch);
		visit_block(node.else_branch);
	}
	return out;
}

/**
 * Whether a match's arms yield values that ALIAS the scrutinee blob — a yield
 * whose root identifier is one of the arms' payload bindings (the binding
 * itself, a field chain into it, or a nested match's own bindings over the
 * same blob). When the builder materializes the scrutinee into an OWNED temp
 * (a call scrutinee — `_match_val_N`), that blob's payloads are reclaimed at
 * match END, so every aliased arm value must be strdup'd into the join INSIDE
 * the arm (the mixed-join normalization) or it dangles after the match:
 * `match f(p) { case .fail(err) { match err { case .bad(d) -> d.body } } }`
 * frees `d.body`'s block before the consumer reads the join.
 *
 * Conservative by design: an unrelated nested match's bindings join the root
 * set too (an unneeded strdup is sound; a missed one is use-after-free).
 * Consumers (return/declaration joins) use this to treat the match's result
 * as OWNED — the arms already normalized — so the join point must not strdup
 * a second time (that would leak the arm copy).
 */
export function match_arms_alias_payload_yields(node: any): boolean {
	if (!node || node.node_type !== "match") return false;
	// Only a MATERIALIZED scrutinee (a call — the builder owns a temp and
	// reclaims its payloads at match end) kills aliased arm values. A
	// variable/field scrutinee borrows its owner's storage, which outlives
	// the match.
	const scrutinee = node.value;
	const call_shaped =
		!!scrutinee &&
		(scrutinee.node_type === "func_call" ||
			(scrutinee.node_type === "access" && scrutinee.access?.node_type === "access_func"));
	if (!call_shaped) return false;

	// Whether the expression's ROOT identifier is one of the accumulated arm
	// bindings. Data chains only — a call result is fresh storage, not an
	// alias (access_func INSIDE a chain still roots at the target).
	const roots_at_binding = (n: any, bindings: Set<string>): boolean => {
		if (!n || typeof n !== "object") return false;
		switch (n.node_type) {
			case "value":
				return typeof n.value === "string" && bindings.has(n.value);
			case "grouped":
				return roots_at_binding(n.value, bindings);
			case "access":
			case "index":
				return roots_at_binding(n.target, bindings);
			default:
				return false;
		}
	};
	// A yield aliases the blob only when it is a STRING rooted at a binding:
	// the dup machinery is the string-join normalization (a scalar payload
	// byte-copies freely — no alias survives the reclaim), and a
	// checker-stamped transfer (`is_case_move` — the yield-the-binding arms,
	// including try/catch's synthesized success arm) already moves the
	// payload out as the match's value, with the reclaim skipping it.
	const yield_aliases = (value: any, bindings: Set<string>): boolean => {
		if (!value || typeof value !== "object") return false;
		if ((value as { is_case_move?: boolean }).is_case_move === true) return false;
		if (!roots_at_binding(value, bindings)) return false;
		return type_from_value_node(value)?.name === "string";
	};
	// Whether any statement in the block yields a value rooted at `bindings`
	// (recursing into nested matches/if, whose own arm bindings join the set —
	// they bind payloads of the same blob transitively).
	const block_aliases = (statements: any[], bindings: Set<string>): boolean => {
		for (const st of statements ?? []) {
			if (!st || typeof st !== "object") continue;
			if (st.node_type === "let" || st.node_type === "return") {
				if (yield_aliases(st.value, bindings)) return true;
				continue;
			}
			if (st.node_type === "match" || st.node_type === "if" || st.node_type === "switch") {
				const inner = new Set(bindings);
				for (const c of st.cases ?? []) for (const p of c.params ?? []) inner.add(p);
				const blocks: any[][] = [];
				for (const c of st.cases ?? []) blocks.push(c.branch?.statements ?? []);
				if (st.else_branch) blocks.push(st.else_branch.statements ?? []);
				if (st.if_branch) blocks.push(st.if_branch.statements ?? []);
				for (const b of blocks) if (block_aliases(b, inner)) return true;
			}
		}
		return false;
	};

	const bindings = new Set<string>();
	for (const mc of node.cases ?? []) for (const p of mc.params ?? []) bindings.add(p);
	for (const mc of node.cases ?? []) {
		if (block_aliases(mc.branch?.statements ?? [], bindings)) return true;
	}
	return block_aliases(node.else_branch?.statements ?? [], bindings);
}

/**
 * Whether a match/switch/if-expression branch value produces a fresh OWNED
 * heap string — an allocation the join variable can free at scope exit — as
 * opposed to something that must be strdup'd into an owned copy before the
 * join variable can own it (a string literal in static storage, a numeric
 * literal lowering to NULL, a bare variable whose own declaration owns its
 * value, a struct field borrow, or a container-borrow accessor like
 * `.at(i)`/`.first()` returning a view into the receiver's storage).
 *
 * Used to normalize MIXED joins (some branches owned, some not): when any
 * branch is owned, the non-owned branch values are strdup'd at their
 * assignment so the join variable uniformly owns its result and can be freed
 * once at scope exit / returned without a join-point strdup.
 */
export function is_owned_string_branch_value(node: any, table: StringAnalysisTable): boolean {
	if (!node || typeof node !== "object") return false;
	if (node.node_type === "value") {
		// A `try/catch` success binding transfers the payload OUT as the
		// match's value (the checker stamps `is_case_move`) — owned here.
		if ((node as { is_case_move?: boolean }).is_case_move === true) return true;
		// Literals (static storage), numerics (NULL), and bare variables
		// (owned by their own declarations) all need a copy to be owned here.
		return false;
	}
	if (node.node_type === "op") return true; // string concat/repeat allocate
	if (node.node_type === "grouped") return is_owned_string_branch_value(node.value, table);
	if (node.node_type === "match" || node.node_type === "switch" || node.node_type === "if") {
		// A match whose arms alias its scrutinee temp's payload normalizes its
		// own branches (every aliased value strdup's at the arm — the blob's
		// payloads are reclaimed at match end): its result is owned.
		if (match_arms_alias_payload_yields(node)) return true;
		// A nested expression join assigns its branches to the same target; it
		// is owned if any of its branches is (it is itself normalized).
		return collect_expression_branch_values(node).some((v) =>
			is_owned_string_branch_value(v, table),
		);
	}
	if (node.node_type === "func_call") {
		const name = (node.mangled_name as string) || (node.name as string) || "";
		if (name.startsWith("_string_interpolate_")) return true;
		// A `mv out` call transfers ownership by signature.
		if ((node as unknown as { owned_return?: boolean }).owned_return) return true;
		return !!table.heap_returning_functions?.has(name);
	}
	if (node.node_type === "access") {
		const access = node.access;
		if (!access) return false;
		if (access.node_type === "access_field") return false; // struct storage
		if (access.node_type === "access_func") {
			if (access.owned_return) return true;
			const mangled = (access.mangled_name as string) || (access.name as string) || "";
			if (mangled.startsWith("_string_interpolate_")) return true;
			if (access.name === "to_string" && mangled !== "string_to_string") return true;
			// A container/buffer borrow accessor yields a view into the
			// receiver's storage — never a fresh allocation.
			if (!access.owned_return && is_container_borrow_accessor_name(access.name)) return false;
			if (table.heap_returning_functions?.has(mangled)) return true;
			// Unresolved method: delegate to the shared method-resolution
			// analysis (conservatively owned).
			return value_is_owned_string(node, table, new Set<string>(), EMPTY_SET, undefined);
		}
		return false;
	}
	return false;
}
