import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type IfElseNode from "../nodes/IfElseNode.ts";
import type LetNode from "../nodes/LetNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";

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

/**
 * Whether `func` is declared `ref out T`: it lends the caller a borrow of
 * storage its `self` (or a `ref` parameter) owns. This is the one ownership
 * signal for returns — a plain `out T` is always owned (a borrowed return
 * path is copied at the return), and `mv out T` moves storage out. Never the
 * function's name or the shape of its body.
 */
export function function_returns_borrow(func: { returns_borrow?: boolean } | undefined): boolean {
	return !!func?.returns_borrow;
}

/**
 * Whether the function whose body is being built is declared `ref out T`.
 * Struct methods resolve through `current_struct` (monomorphized clones keep
 * the flag); free functions through `current_function`.
 */
export function current_function_returns_borrow(status: {
	current_struct?: StructNode;
	current_function_name?: string;
	current_function?: FunctionNode;
}): boolean {
	const name = status.current_function_name;
	if (status.current_struct && name) {
		const m = status.current_struct.functions.find((f) => f.name === name);
		if (m) return function_returns_borrow(m as FunctionNode);
	}
	return function_returns_borrow(status.current_function);
}

/**
 * Whether a call expression produces a BORROW: its callee is declared
 * `ref out T` (the checker stamps `borrow_return` on the call). Accepts the
 * `access` wrapper (`xs.at(i)`), the bare `access_func`, or a `func_call`.
 */
export function call_returns_borrow(node: unknown): boolean {
	const n = node as
		| {
				node_type?: string;
				borrow_return?: boolean;
				owned_return?: boolean;
				access?: { node_type?: string; borrow_return?: boolean; owned_return?: boolean };
		  }
		| undefined;
	if (!n || typeof n !== "object") return false;
	if (n.node_type === "access") {
		const acc = n.access;
		return acc?.node_type === "access_func" && !!acc.borrow_return && !acc.owned_return;
	}
	if (n.node_type === "access_func" || n.node_type === "func_call") {
		return !!n.borrow_return && !n.owned_return;
	}
	return false;
}

/** A value in a scope of its own (check/utils/scope_lazy_value.ts), or undefined. */
export function lazy_scope_value(node: unknown): BaseNode | undefined {
	let n = node as IfElseNode | undefined;
	while ((n as BaseNode | undefined)?.node_type === "grouped") {
		n = (n as unknown as { value: IfElseNode }).value;
	}
	if (n?.node_type !== "if" || !n.lazy_scope) return undefined;
	return (n.if_branch!.statements[0] as LetNode).value;
}

/**
 * Whether a join arm PRODUCES its value — a call whose fresh result
 * transfers to the consumer — rather than aliasing storage (a variable or
 * field read, a literal, or a `ref out` call's borrow), which the join must
 * copy to own.
 */
export function is_producer_call(node: unknown): boolean {
	// (A scoped value copies a borrow on its way out.)
	if (lazy_scope_value(node) || takes_temp(node)) return true;
	return is_call_expression(node) && !call_returns_borrow(node);
}

/** Whether `node` reads a hidden temp and takes its value over (ValueNode.takes_temp). */
export function takes_temp(node: unknown): boolean {
	const n = node as { node_type?: string; takes_temp?: boolean } | undefined;
	return n?.node_type === "value" && !!n.takes_temp;
}

/**
 * The reader of a hidden temp takes its value over: the temp's scope exit
 * must not free it as well.
 */
export function drop_taken_temp(node: BaseNode, status: { moved?: Set<string> }): void {
	if (!takes_temp(node)) return;
	(status.moved ??= new Set()).add((node as BaseNode & { value: string }).value);
}

/**
 * Whether `!!` or `!` owns the result it opens. Every call's is: a container
 * read (`xs.at(0) !! x`) hands out a copy, though it's declared `ref out`.
 */
export function is_owned_result(node: BaseNode): boolean {
	return is_producer_call(node) || is_owned_scrutinee(node);
}

/**
 * Whether a match owns its scrutinee: a call's result, or a hidden temp it
 * reads. Any other variable or a field is its owner's.
 */
export function is_owned_scrutinee(node: BaseNode): boolean {
	return (
		node.node_type === "func_call" ||
		(node.node_type === "access" &&
			(node as BaseNode & { access?: BaseNode }).access?.node_type === "access_func") ||
		takes_temp(node)
	);
}

/** Whether `node` is a call (free or method) — evaluated once, whatever it returns. */
export function is_call_expression(node: unknown): boolean {
	const n = (lazy_scope_value(node) ?? node) as
		| { node_type?: string; access?: { node_type?: string } }
		| undefined;
	if (!n) return false;
	return (
		n.node_type === "func_call" ||
		(n.node_type === "access" && n.access?.node_type === "access_func")
	);
}

/**
 * STRUCT_PLAN_3 B1 cutover: whether `decl` is the checker-hoisted `_recv_N`
 * RECEIVER CARRIER of a borrowing (`ref out`) accessor (`xs.at(i).text`
 * hoists `var _recv_N = xs.at(i)` so the loaded element's heap resources get
 * a scope-exit destroy). The carrier is an EXPRESSION-TEMP consumer, not a
 * binding: it keeps the slot's alias, so it must NOT take the mv binding's
 * strdup and its scope-exit destroy must not free the aliased string fields
 * — a `return _recv_N.field` (a view) hands the caller a pair the carrier's
 * own cleanup would free. Both backends' declaration strdup and destroy
 * walks skip it.
 */
export function is_borrow_accessor_carrier(decl: { name?: string; value?: unknown }): boolean {
	if (!decl.name?.startsWith("_recv_")) return false;
	const value = decl.value as { node_type?: string } | undefined;
	return value?.node_type === "access" && call_returns_borrow(value);
}

/**
 * Whether `node` is a method call whose callee is declared `ref out T` — the
 * value it produces is a borrow of the receiver's storage, not a fresh
 * allocation.
 */
export function is_container_borrow_access(node: any): boolean {
	return !!node && node.node_type === "access" && call_returns_borrow(node);
}

/**
 * Whether a value node denotes a BORROWED string — a call whose callee is
 * declared `ref out` (a container element, `init.args.at(n)` pointing into
 * argv, …). Borrowed strings must NOT be freed by auto_free or by
 * reassignment: freeing them reclaims memory the owner still holds.
 */
export function is_string_borrow(node: BaseNode | undefined): boolean {
	if (!node) return false;
	if (node.node_type !== "access" && node.node_type !== "func_call") return false;
	return call_returns_borrow(node);
}

/**
 * Whether `target` (the receiver of a `.to_string()` call) is a `view string`
 * VALUE — a named view local/param (the checker stamps variable references
 * with the declared type, and substitute_type preserves `is_view` across
 * monomorphization) or a call declared `out view T` (`.slice(...)`). Such a
 * call MATERIALIZES a fresh owned heap copy (malloc + memcpy).
 */
export function is_view_materialization_target(target: any): boolean {
	if (!target || typeof target !== "object") return false;
	if (target.type?.is_view) return true;
	return (
		target.node_type === "access" &&
		target.access?.node_type === "access_func" &&
		!target.access.owned_return &&
		!!target.access.type?.is_view
	);
}

/**
 * Whether a function has any `return <expr>` statement in its body.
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
 * Whether a CALL's string result is owned by the caller — decided by the
 * callee's SIGNATURE alone: a `ref out string` callee lends a borrow, every
 * other `string`-returning callee (plain `out` or `mv out`) hands over an
 * owned value. The callee's return boundary normalizes (copies) any borrowed
 * return path, so the caller never needs to look into its body.
 */
export function value_is_owned_string(v: any, _table?: StringAnalysisTable): boolean {
	if (!v || typeof v !== "object") return false;
	if (v.node_type === "op") return true;
	if (v.node_type === "access") {
		if (v.access?.node_type !== "access_func") return false;
		return !call_returns_borrow(v);
	}
	if (v.node_type === "func_call") return !call_returns_borrow(v);
	return false;
}

/**
 * Whether a function/method's string return hands the caller an OWNED heap
 * string: every `string` return except a `view` and a `ref out` borrow.
 * Signature-only — the return boundary copies borrowed paths, so the body
 * never needs inspecting.
 */
export function function_returns_owned(func: FunctionNode): boolean {
	if (func.return_type?.name !== "string" || func.return_type?.is_view) return false;
	if (func.return_type.is_array || func.return_type.is_pointer) return false;
	return !function_returns_borrow(func);
}

/**
 * Whether a string-returning function's result is a BORROW (the node stamp
 * `returns_string_borrow`): exactly a `ref out string` declaration.
 * Non-string-returning functions return false.
 */
export function function_returns_string_borrow(func: FunctionNode): boolean {
	if (func.return_type?.name !== "string" || func.return_type?.is_view) return false;
	return function_returns_borrow(func);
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
	if (!scrutinee || !is_owned_scrutinee(scrutinee)) return false;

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
 * value, a struct field borrow, or a `ref out` call's borrow).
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
	if (node.lazy_scope) return true;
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
	if (node.node_type === "func_call") return value_is_owned_string(node, table);
	if (node.node_type === "access") {
		if (node.access?.node_type !== "access_func") return false; // struct storage
		return value_is_owned_string(node, table);
	}
	return false;
}
