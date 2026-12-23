import collect_allocations from "../build_common/collect_allocations.ts";
import { SCALAR_TYPES } from "../built_in_types.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type Type from "../nodes/Type.ts";
import { is_identifier_like } from "./from_ast.ts";
import type { NirCallFacts, NirExpr, NirFunction, NirStmt } from "./nir.ts";

/**
 * CFG construction over NIR (ASM_PLAN phase 4) — the liveness/dominance
 * substrate the NEON vectorizer and a future IR-based register allocator
 * build on (see analysis.ts for the passes that consume this shape).
 *
 * The statement tree lowers to flat basic blocks with explicit terminators:
 *
 * - `if` becomes a branch terminator plus then/else/join blocks. The join
 *   always exists (even when a branch is empty) so phi-style consumers have
 *   a home at every merge point.
 * - `while`/`for` become header/body/update/exit blocks. `continue` targets
 *   the update block (directly the header for update-less whiles); `break`
 *   targets the exit block; both are tracked on stacks around nesting.
 *   `for` headers carry a `loop_item` def (the per-iteration element write)
 *   and branch on a synthetic always-taken condition (exhaustion is checked
 *   by the iterator, invisible to IR).
 * - `switch`/`match` lower to a CHAIN of ordered condition branches — the
 *   same sequential-case semantics the backends emit. Each arm and the
 *   otherwise block jump to a shared join.
 * - `return`/`exit` (panic/todo) are terminators with no successors. Falling
 *   off the end of a statement list leaves the block `unreachable` — the
 *   backend appends the epilogue; no further IR statements exist after it.
 * - `nested_func` bodies do NOT inline into the enclosing flow (a nested
 *   declaration never executes at its declaration point): each becomes its
 *   own `FunctionCfg` under `nested`, analyzed recursively by consumers.
 * - `async_block` bodies DO inline (the conservative sequential model; the
 *   spawned work's dataflow is the program's own responsibility).
 * - `raw` blocks, `opaque` statements and unmapped `other` expressions are
 *   LIVENESS BARRIERS (`barrier: true`): they may touch any variable, so
 *   consumers treat their reads/defs as the entire variable universe.
 *
 * Variables are name-keyed, matching the backend's name-keyed
 * `stack_offsets`: shadowed declarations deliberately collapse onto one key
 * (the same conservative model the historical scans used). The `names`
 * array is the liveness universe: params first, then declarations in
 * emission order.
 */

interface FlatStmtBase {
	/** Original NIR statement's AST node. */
	readonly node: BaseNode;
	/** Identifier reads, in source order (may repeat). */
	readonly reads: readonly string[];
	/** Identifier may-defs: assignment targets, path roots, ref args, swap
	 *  swapees, method receivers — anything whose value the statement may
	 *  change. */
	readonly defs: readonly string[];
	/** True when the statement touches unknown state (raw asm, unmapped
	 *  constructs): reads/defs must be treated as the entire variable universe. */
	readonly barrier: boolean;
	/** True when evaluating this statement executes a call/method-call/spawn
	 *  somewhere in its expression trees — a register-allocation crossing
	 *  point (caller-saved registers die here). */
	readonly has_call: boolean;
}

export type FlatStmt =
	| (FlatStmtBase & { readonly op: "declare"; readonly name: string })
	| (FlatStmtBase & {
			readonly op: "assign";
			readonly target: NirExpr;
			readonly rhs: NirExpr;
	  })
	| (FlatStmtBase & { readonly op: "eval"; readonly expr: NirExpr })
	| (FlatStmtBase & { readonly op: "spawn"; readonly call: NirExpr })
	| (FlatStmtBase & { readonly op: "anon_struct" })
	| (FlatStmtBase & { readonly op: "loop_item"; readonly name: string })
	| (FlatStmtBase & { readonly op: "raw"; readonly code: string })
	| (FlatStmtBase & { readonly op: "opaque" });

export type Terminator =
	| { readonly t: "goto"; readonly target: number }
	| {
			readonly t: "branch";
			/** Null cond = always taken (for-loop iterator check). */
			readonly cond: NirExpr | null;
			readonly if_true: number;
			readonly if_false: number;
			readonly reads: readonly string[];
			readonly barrier: boolean;
			readonly has_call: boolean;
	  }
	| {
			readonly t: "return";
			readonly value: NirExpr | null;
			readonly reads: readonly string[];
			readonly barrier: boolean;
			readonly has_call: boolean;
	  }
	| { readonly t: "exit"; readonly message: string | null }
	| { readonly t: "unreachable" };

export interface CfgBlock {
	readonly id: number;
	/** Effect statements in source order; the control decision is `term`. */
	readonly stmts: FlatStmt[];
	term: Terminator;
	succs: number[];
	preds: number[];
}

export interface FunctionCfg {
	readonly name: string;
	readonly label_name: string | undefined;
	readonly params: NirFunction["params"];
	/** Always block 0 (created before the body lowers). */
	readonly entry: number;
	readonly blocks: readonly CfgBlock[];
	/** Liveness universe: params then declarations, in emission order. */
	readonly names: readonly string[];
	/** Nested functions as their own CFGs (not part of the enclosing flow). */
	readonly nested: readonly FunctionCfg[];
	/** The ROOT function's lowering coverage set (nested lowering shares it). */
	readonly unknown_kinds: ReadonlySet<string>;
	/** Header block id → the AST node of the `while`/`for` statement that
	 *  created it. Region-scoped passes (ASM_PLAN_5) map natural loops back
	 *  to their source statements through this. */
	readonly loop_headers: ReadonlyMap<number, BaseNode>;
}

interface FactWalk {
	reads: string[];
	defs: string[];
	barrier: boolean;
	has_call: boolean;
}

function empty_walk(): FactWalk {
	return { reads: [], defs: [], barrier: false, has_call: false };
}

/** The identifier a path/method receiver chain bottoms out at, if any. */
function root_name(e: NirExpr): string | null {
	if (e.kind === "leaf") return e.name;
	if (e.kind === "path") return root_name(e.receiver);
	return null;
}

/**
 * Fold hoisted allocation computes (checker-extracted `_param_N = <arg>`
 * assignments attached via `node.allocations`) into a statement's fact
 * walk. They EXECUTE immediately before the statement that carries them
 * but are invisible to the lowered expression — which only references
 * the temp name — so without this fold their reads/defs/calls don't
 * exist for liveness. (Receipt: an interpolated `Console.write` hid
 * `n`'s final read behind a hoisted `_param_4 = to_string(n)`, the
 * allocator placed `n` in a caller-saved register, and the hoisted calls
 * clobbered it — float-buffer's `n` printed garbage.) Un-foldable hoisted
 * shapes are liveness barriers. Mirrors emit_allocations'
 * collect_allocations recursion generically over node properties.
 */
/**
 * Facts for one HOISTED allocation compute — a checker-generated
 * `const _param_N = <arg>` declaration (or plain assignment). These AST
 * nodes never reach from_ast's lowering, so the NIR expr walk can't see
 * them; this compact walk covers the shapes the checker emits and makes
 * anything else a liveness barrier. `resolve` maps each pushed name
 * through the statement's decl-site scope (stage 3 renaming) when the CFG
 * is built over a versioned view.
 */
function hoisted_facts(node: unknown, out: FactWalk, resolve?: (name: string) => string): void {
	const res = resolve ?? ((n: string) => n);
	if (!node || typeof node !== "object") {
		out.barrier = true;
		return;
	}
	const n = node as Record<string, unknown>;
	if (n.node_type === "declare") {
		const name = n.name;
		if (typeof name === "string" && name) out.defs.push(res(name));
		else out.barrier = true;
		hoisted_expr_facts(n.value, out, resolve);
		return;
	}
	if (n.node_type === "assign") {
		const target = n.left_value as Record<string, unknown> | undefined;
		if (target && target.node_type === "value" && typeof target.value === "string") {
			out.defs.push(res(target.value));
		} else {
			out.barrier = true;
			return;
		}
		hoisted_expr_facts(n.right_value, out, resolve);
		return;
	}
	out.barrier = true;
}

function hoisted_expr_facts(
	node: unknown,
	out: FactWalk,
	resolve?: (name: string) => string,
): void {
	const res = resolve ?? ((n: string) => n);
	if (!node || typeof node !== "object") return;
	const n = node as Record<string, unknown>;
	switch (n.node_type) {
		case "value": {
			const v = n.value;
			if (typeof v === "string" && is_identifier_like(v)) out.reads.push(res(v));
			return;
		}
		case "op":
			hoisted_expr_facts(n.left_value, out, resolve);
			hoisted_expr_facts(n.right_value, out, resolve);
			return;
		case "grouped":
		case "cast":
			hoisted_expr_facts(n.value, out, resolve);
			return;
		case "access": {
			const access = n.access as Record<string, unknown> | undefined;
			if (!access) {
				out.barrier = true;
				return;
			}
			if (access.node_type === "access_func") {
				out.has_call = true;
				const params = access.params as unknown[] | undefined;
				if (params) for (const p of params) hoisted_expr_facts(p, out, resolve);
			}
			hoisted_expr_facts(n.target, out, resolve);
			return;
		}
		case "func_call": {
			out.has_call = true;
			const params = n.params as unknown[] | undefined;
			if (params) for (const p of params) hoisted_expr_facts(p, out, resolve);
			// A `ref` argument may be written by the callee.
			for (const i of (n.ref_param_indices as number[] | undefined) ?? []) {
				const arg = params?.[i] as Record<string, unknown> | undefined;
				if (arg?.node_type === "value") out.defs.push(res(arg.value as string));
			}
			return;
		}
		default:
			out.barrier = true;
			return;
	}
}

function fold_hoisted_allocations(
	node: unknown,
	seen: Set<unknown>,
	out: FactWalk,
	resolve?: (name: string) => string,
): void {
	if (!node || typeof node !== "object") return;
	if (seen.has(node)) return;
	seen.add(node);
	const n = node as Record<string, unknown>;
	if (Array.isArray(n.allocations)) {
		for (const alloc of n.allocations) {
			if (alloc && typeof alloc === "object") {
				hoisted_facts(alloc, out, resolve);
			}
		}
	}
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope") continue;
		const v = n[key];
		if (Array.isArray(v)) {
			for (const item of v) {
				if (item && typeof item === "object") {
					fold_hoisted_allocations(item, seen, out, resolve);
				}
			}
		} else if (v && typeof v === "object") {
			fold_hoisted_allocations(v, seen, out, resolve);
		}
	}
}

/** The hoisted-compute name resolver for a NIR statement: its decl-site
 *  scope snapshot (stage 3 renaming) when one rides, identity otherwise. */
function hoist_resolver(s: {
	hoist_scope?: ReadonlyMap<string, string>;
}): ((name: string) => string) | undefined {
	const scope = s.hoist_scope;
	return scope ? (name) => scope.get(name) ?? name : undefined;
}

function walk_call_facts(facts: NirCallFacts, out: FactWalk): void {
	facts.args.forEach((arg, i) => {
		if (facts.ref_arg_indices.includes(i)) {
			const root = root_name(arg);
			if (root) out.defs.push(root);
			else out.barrier = true;
		}
		walk_expr(arg, out);
	});
	for (const swapee of facts.swap_exprs) {
		const root = root_name(swapee);
		if (root) out.defs.push(root);
		else out.barrier = true;
		walk_expr(swapee, out);
	}
}

function walk_expr(e: NirExpr | null | undefined, out: FactWalk): void {
	if (!e) return;
	switch (e.kind) {
		case "leaf":
			if (e.name) out.reads.push(e.name);
			return;
		case "binary": {
			// A struct operator op (`s + t` → `bl string_add` + frees) is a
			// real call, not call-free arithmetic — flag it so liveness
			// crossing and the region refuse gates see the `bl`. This is
			// the NIR half of the operator_func refuse gate: the gate
			// requires BOTH this flag and the AST-side `tree_is_call_free`
			// verdict, so each alone misses the shape.
			const op_node = e.node as { operator_func?: unknown };
			if (op_node.operator_func !== undefined && op_node.operator_func !== null) {
				out.has_call = true;
			}
			walk_expr(e.left, out);
			walk_expr(e.right, out);
			return;
		}
		case "wrap":
			// A null chain with a method-call hop (`s?.hash()`) emits a real
			// `bl` on its non-null path: the wrap carries only the target, so
			// flag the call here (a caller-saved local must not span it).
			if (null_chain_has_call(e.node)) out.has_call = true;
			walk_expr(e.inner, out);
			return;
		case "call":
			out.has_call = true;
			walk_call_facts(e.facts, out);
			return;
		case "method_call":
			// The receiver is read AND may be written by the callee (struct
			// methods marshal a pointer). A may-def is always sound for
			// liveness; over-approximating only shortens no live range that
			// a later read would revive.
			out.has_call = true;
			walk_expr(e.receiver, out);
			{
				const root = root_name(e.receiver);
				if (root) out.defs.push(root);
			}
			walk_call_facts(e.facts, out);
			return;
		case "path":
			walk_expr(e.receiver, out);
			return;
		case "spawn":
			// Value-position `spawn f(x)`: the wrapped call's arguments are
			// read (and packed) when the task is created.
			out.has_call = true;
			walk_expr(e.call, out);
			return;
		case "flow":
			// Value-position control flow: every arm MAY execute, so each
			// condition's reads join the walk and each arm body's writes fold
			// in as may-defs (over-approximation is sound for liveness — it
			// only shortens no live range a later read would revive).
			if (e.scrutinee) walk_expr(e.scrutinee, out);
			for (const arm of e.arms) {
				if (arm.condition) walk_expr(arm.condition, out);
				for (const inner of arm.branch) stmt_facts(inner, out);
			}
			if (e.otherwise) for (const inner of e.otherwise) stmt_facts(inner, out);
			return;
		case "other":
			out.barrier = true;
			return;
		default: {
			const _exhaustive: never = e;
			_exhaustive;
			return;
		}
	}
}

/**
 * Fact folding for STATEMENTS nested inside a value-position `flow`'s arms,
 * where the enclosing statement's flat facts must absorb them (there is no
 * CFG structure for the arm itself). Mirrors emit_stmt's declare/assign/eval
 * logic; structured control flow or raw escapes inside an arm are liveness
 * barriers.
 */
function stmt_facts(s: NirStmt, out: FactWalk): void {
	switch (s.kind) {
		case "eval":
			walk_expr(s.expr, out);
			return;
		case "declare": {
			if (s.decl.name) out.defs.push(s.decl.name);
			else out.barrier = true;
			if (s.decl.init) walk_expr(s.decl.init, out);
			if (s.decl.swap) walk_expr(s.decl.swap, out);
			return;
		}
		case "assign": {
			if (s.target.kind === "leaf") {
				if (s.target.name) {
					out.defs.push(s.target.name);
					if (s.operator) out.reads.push(s.target.name);
				} else out.barrier = true;
			} else if (s.target.kind === "path") {
				walk_expr(s.target, out);
				const root = root_name(s.target.receiver);
				if (root) out.defs.push(root);
				else out.barrier = true;
			} else {
				out.barrier = true;
			}
			walk_expr(s.rhs, out);
			if (s.swap) {
				const root = root_name(s.rhs);
				if (root) out.defs.push(root);
				else out.barrier = true;
				walk_expr(s.swap, out);
			}
			return;
		}
		default:
			// break/continue/return/exit/raw/spawn/async_block/nested_func/
			// anon_struct/opaque or structured flow inside a value arm:
			// conservative barrier.
			out.barrier = true;
			return;
	}
}

type CfgFnShape = Pick<NirFunction, "name" | "label_name" | "params" | "body">;

class CfgBuilder {
	private readonly blocks: CfgBlock[] = [];
	private readonly names: string[] = [];
	private readonly nested: FunctionCfg[] = [];
	private readonly loop_headers = new Map<number, BaseNode>();
	/** Break → loop-exit block ids; continue → update/header block ids. */
	private readonly break_targets: number[] = [];
	private readonly continue_targets: number[] = [];
	/** Per open scope, whether leaving it frees or destroys anything. */
	private readonly freeing_scopes: boolean[] = [];
	/** Per open loop, how many scopes were open outside its body. */
	private readonly loop_scopes: number[] = [];
	/** Identifiers read anywhere — names without a declare/param still join
	 *  the liveness universe (checker-injected temps etc.). */
	private readonly read_names = new Set<string>();
	private cur: CfgBlock | null = null;

	constructor(private readonly coverage: ReadonlySet<string>) {}

	private new_block(): CfgBlock {
		const block: CfgBlock = {
			id: this.blocks.length,
			stmts: [],
			term: { t: "unreachable" },
			succs: [],
			preds: [],
		};
		this.blocks.push(block);
		return block;
	}

	private ensure_cur(): CfgBlock {
		if (!this.cur) this.cur = this.new_block();
		return this.cur;
	}

	private terminate(term: Terminator): void {
		if (term.t === "branch" || term.t === "return") this.track_reads(term.reads);
		this.ensure_cur().term = term;
		this.cur = null;
	}

	private push_flat(stmt: FlatStmt): void {
		this.track_reads(stmt.reads);
		this.ensure_cur().stmts.push(stmt);
	}

	/**
	 * The computes the checker hoisted onto a control statement itself (a
	 * `return`, `if`, loop or `switch`; is_block_node parents get them in
	 * check_node's promote_allocations). They run once, before the statement:
	 * each is a declaration of its own here, so what it reads is live up to it
	 * and what outlives it crosses its calls. Their reads also join `out`, the
	 * statement's own facts: a plain scalar temp is not emitted but re-built
	 * where the statement reads it (emit_allocations.ts).
	 *
	 * Receipt: `return "\\{year}" + pad(month) + …` hangs `_param_1 =
	 * pad(month)` off the return, and only the returned call was looked at, so
	 * `month` sat in x12 across `bl _string_interpolate_1_i`.
	 */
	private push_statement_hoists(
		s: { node?: BaseNode; hoist_scope?: ReadonlyMap<string, string> },
		out: FactWalk,
	): void {
		const resolve = hoist_resolver(s);
		for (const alloc of s.node?.allocations ?? []) {
			const facts = empty_walk();
			hoisted_facts(alloc, facts, resolve);
			fold_hoisted_allocations(alloc, new Set(), facts, resolve);
			out.reads.push(...facts.reads);
			const base = {
				node: alloc,
				reads: facts.reads,
				defs: facts.defs,
				barrier: facts.barrier,
				has_call: facts.has_call,
			};
			const name = (alloc as { name?: unknown }).name;
			this.push_flat(
				alloc.node_type === "declare" && typeof name === "string"
					? { op: "declare", name: resolve ? resolve(name) : name, ...base }
					: { op: "opaque", ...base },
			);
		}
	}

	private track_name(name: string): void {
		if (name) this.names.push(name);
	}

	private track_reads(reads: readonly string[]): void {
		for (const r of reads) this.read_names.add(r);
	}

	build(fn: CfgFnShape): FunctionCfg {
		this.ensure_cur(); // entry is always block 0
		for (const p of fn.params) this.track_name(p.name);
		this.emit_stmts(fn.body);
		if (this.cur) this.terminate({ t: "unreachable" });
		this.wire_edges();
		const seen = new Set(this.names);
		for (const r of this.read_names) {
			if (!seen.has(r)) {
				this.names.push(r);
				seen.add(r);
			}
		}
		return {
			name: fn.name,
			label_name: fn.label_name,
			params: fn.params,
			entry: 0,
			blocks: this.blocks,
			names: [...new Set(this.names)],
			nested: this.nested,
			unknown_kinds: this.coverage,
			loop_headers: this.loop_headers,
		};
	}

	private wire_edges(): void {
		for (const b of this.blocks) {
			const targets =
				b.term.t === "goto"
					? [b.term.target]
					: b.term.t === "branch"
						? [b.term.if_true, b.term.if_false]
						: [];
			b.succs = [...new Set(targets)];
		}
		for (const b of this.blocks) b.preds = [];
		for (const b of this.blocks)
			for (const s of b.succs) {
				const target = this.blocks[s];
				if (!target.preds.includes(b.id)) target.preds.push(b.id);
			}
	}

	private emit_stmts(list: readonly NirStmt[]): void {
		for (const s of list) this.emit_stmt(s);
	}

	/**
	 * A braced body. Its closing brace destroys/frees its owning locals and
	 * temporaries (a `with` block's lock guard, a string): calls the NIR
	 * statements never show. Mark the exit as a call point, or a value live
	 * across it could sit in a caller-saved register.
	 */
	private emit_scope(list: readonly NirStmt[], node: BaseNode): void {
		const frees = list.some((s) => declares_owned_value(s) || hoists_owned_value(s));
		this.freeing_scopes.push(frees);
		this.emit_stmts(list);
		this.freeing_scopes.pop();
		if (this.cur && frees) this.push_exit_call(node);
	}

	private push_exit_call(node: BaseNode): void {
		this.push_flat({
			op: "opaque",
			node,
			reads: [],
			defs: [],
			barrier: false,
			has_call: true,
		});
	}

	private emit_stmt(s: NirStmt): void {
		switch (s.kind) {
			case "declare": {
				const out = empty_walk();
				const defs: string[] = s.decl.name ? [s.decl.name] : [];
				walk_expr(s.decl.init, out);
				if (s.decl.swap) {
					// `var X b = mv src.field swap <rep>`: the replacement's
					// reads join the walk, and the source root is redefined.
					if (s.decl.init) {
						const root = root_name(s.decl.init);
						if (root) defs.push(root);
						else out.barrier = true;
					} else {
						out.barrier = true;
					}
					walk_expr(s.decl.swap, out);
				}
				fold_hoisted_allocations(s.node, new Set(), out, hoist_resolver(s));
				this.track_name(s.decl.name);
				this.push_flat({
					op: "declare",
					node: s.node,
					name: s.decl.name,
					reads: out.reads,
					defs,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				return;
			}
			case "assign": {
				const out = empty_walk();
				const defs: string[] = [];
				if (s.target.kind === "leaf") {
					if (s.target.name) {
						defs.push(s.target.name);
						// A compound target's OLD value is read; a plain target
						// is a pure def (the old value dies here).
						if (s.operator) out.reads.push(s.target.name);
					} else out.barrier = true;
				} else if (s.target.kind === "path") {
					// A field write reads the base (its address) and rewrites
					// the base value struct.
					walk_expr(s.target, out);
					const root = root_name(s.target.receiver);
					if (root) defs.push(root);
					else out.barrier = true;
				} else {
					out.barrier = true;
				}
				walk_expr(s.rhs, out);
				if (s.swap) {
					// `a = b swap c`: the replacement is stored INTO the rhs
					// source, so the rhs's root is a may-def and the swap
					// expr's reads join the walk.
					const root = root_name(s.rhs);
					if (root) defs.push(root);
					else out.barrier = true;
					walk_expr(s.swap, out);
				}
				fold_hoisted_allocations(s.node, new Set(), out, hoist_resolver(s));
				this.push_flat({
					op: "assign",
					node: s.node,
					target: s.target,
					rhs: s.rhs,
					reads: out.reads,
					defs,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				return;
			}
			case "eval": {
				const out = empty_walk();
				walk_expr(s.expr, out);
				fold_hoisted_allocations(s.node, new Set(), out, hoist_resolver(s));
				this.push_flat({
					op: "eval",
					node: s.node,
					expr: s.expr,
					reads: out.reads,
					defs: out.defs,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				return;
			}
			case "spawn": {
				const out = empty_walk();
				walk_expr(s.call, out);
				fold_hoisted_allocations(s.node, new Set(), out, hoist_resolver(s));
				this.push_flat({
					op: "spawn",
					node: s.node,
					call: s.call,
					reads: out.reads,
					defs: out.defs,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				return;
			}
			case "anon_struct": {
				const out = empty_walk();
				for (const field of s.fields) walk_expr(field.expr, out);
				fold_hoisted_allocations(s.node, new Set(), out, hoist_resolver(s));
				this.push_flat({
					op: "anon_struct",
					node: s.node,
					reads: out.reads,
					defs: out.defs,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				return;
			}
			case "return": {
				const out = empty_walk();
				this.push_statement_hoists(s, out);
				walk_expr(s.value, out);
				if (s.value) {
					fold_hoisted_allocations(s.value.node, new Set(), out, hoist_resolver(s));
				}
				this.terminate({
					t: "return",
					value: s.value,
					reads: out.reads,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				return;
			}
			case "break": {
				// It leaves (and frees) every scope inside the loop.
				if (this.freeing_scopes.slice(this.loop_scopes.at(-1)).includes(true)) {
					this.push_exit_call(s.node);
				}
				const target = this.break_targets[this.break_targets.length - 1];
				this.terminate(target === undefined ? { t: "unreachable" } : { t: "goto", target });
				return;
			}
			case "continue": {
				// It leaves (and frees) every scope inside the loop.
				if (this.freeing_scopes.slice(this.loop_scopes.at(-1)).includes(true)) {
					this.push_exit_call(s.node);
				}
				const target = this.continue_targets[this.continue_targets.length - 1];
				this.terminate(target === undefined ? { t: "unreachable" } : { t: "goto", target });
				return;
			}
			case "exit":
				this.terminate({ t: "exit", message: s.message });
				return;
			case "raw":
				this.push_flat({
					op: "raw",
					node: s.node,
					code: s.code,
					reads: [],
					defs: [],
					barrier: true,
					has_call: false,
				});
				return;
			case "opaque":
				this.push_flat({
					op: "opaque",
					node: s.node,
					reads: [],
					defs: [],
					barrier: true,
					has_call: false,
				});
				return;
			case "if": {
				const then_b = this.new_block();
				const else_b = this.new_block();
				const join_b = this.new_block();
				const out = empty_walk();
				this.push_statement_hoists(s, out);
				walk_expr(s.cond, out);
				fold_hoisted_allocations(s.cond.node, new Set(), out, hoist_resolver(s));
				this.terminate({
					t: "branch",
					cond: s.cond,
					if_true: then_b.id,
					if_false: else_b.id,
					reads: out.reads,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				this.cur = then_b;
				this.emit_scope(s.then_branch, s.node);
				if (this.cur) this.terminate({ t: "goto", target: join_b.id });
				this.cur = else_b;
				this.emit_scope(s.else_branch, s.node);
				if (this.cur) this.terminate({ t: "goto", target: join_b.id });
				this.cur = join_b;
				return;
			}
			case "while": {
				const header = this.new_block();
				this.loop_headers.set(header.id, s.node);
				const body_b = this.new_block();
				const exit_b = this.new_block();
				const cont = s.update ? this.new_block() : header;
				const out = empty_walk();
				this.push_statement_hoists(s, out);
				this.terminate({ t: "goto", target: header.id });
				walk_expr(s.cond, out);
				fold_hoisted_allocations(s.cond.node, new Set(), out, hoist_resolver(s));
				this.cur = header;
				this.terminate({
					t: "branch",
					cond: s.cond,
					if_true: body_b.id,
					if_false: exit_b.id,
					reads: out.reads,
					barrier: out.barrier,
					has_call: out.has_call,
				});
				this.break_targets.push(exit_b.id);
				this.continue_targets.push(cont.id);
				this.loop_scopes.push(this.freeing_scopes.length);
				this.cur = body_b;
				this.emit_scope(s.body, s.node);
				this.break_targets.pop();
				this.continue_targets.pop();
				this.loop_scopes.pop();
				if (this.cur) this.terminate({ t: "goto", target: cont.id });
				if (s.update) {
					this.cur = cont;
					this.emit_stmt(s.update);
					if (this.cur) this.terminate({ t: "goto", target: header.id });
				}
				this.cur = exit_b;
				return;
			}
			case "for": {
				// The emitter re-reads a range's bounds at every iteration
				// (`for n of start .. end` compares against `end` each time),
				// so the loop header reads them too: a bound must stay live —
				// and be seen crossing the body's calls — for the whole loop.
				let header_reads: string[] = [];
				const out = empty_walk();
				this.push_statement_hoists(s, out);
				if (s.list) {
					walk_expr(s.list, out);
					fold_hoisted_allocations(s.list.node, new Set(), out, hoist_resolver(s));
					this.push_flat({
						op: "eval",
						node: s.list.node,
						expr: s.list,
						reads: out.reads,
						defs: out.defs,
						barrier: out.barrier,
						has_call: out.has_call,
					});
					header_reads = [...out.reads];
				}
				const header = this.new_block();
				this.loop_headers.set(header.id, s.node);
				const body_b = this.new_block();
				const update_b = this.new_block();
				const exit_b = this.new_block();
				this.terminate({ t: "goto", target: header.id });
				this.cur = header;
				if (s.item_name) {
					this.track_name(s.item_name);
					header.stmts.push({
						op: "loop_item",
						node: s.node,
						name: s.item_name,
						reads: [],
						defs: [s.item_name],
						barrier: false,
						has_call: false,
					});
				}
				this.terminate({
					t: "branch",
					cond: null,
					if_true: body_b.id,
					if_false: exit_b.id,
					reads: header_reads,
					barrier: false,
					has_call: false,
				});
				this.break_targets.push(exit_b.id);
				this.continue_targets.push(update_b.id);
				this.loop_scopes.push(this.freeing_scopes.length);
				this.cur = body_b;
				this.emit_scope(s.body, s.node);
				this.break_targets.pop();
				this.continue_targets.pop();
				this.loop_scopes.pop();
				if (this.cur) this.terminate({ t: "goto", target: update_b.id });
				this.cur = update_b;
				if (s.update) this.emit_stmt(s.update);
				if (this.cur) this.terminate({ t: "goto", target: header.id });
				this.cur = exit_b;
				return;
			}
			case "switch_match": {
				const hoist_reads = empty_walk();
				this.push_statement_hoists(s, hoist_reads);
				if (s.scrutinee) {
					const out = empty_walk();
					out.reads.push(...hoist_reads.reads);
					walk_expr(s.scrutinee, out);
					fold_hoisted_allocations(s.scrutinee.node, new Set(), out, hoist_resolver(s));
					this.push_flat({
						op: "eval",
						node: s.scrutinee.node,
						expr: s.scrutinee,
						reads: out.reads,
						defs: out.defs,
						barrier: out.barrier,
						has_call: out.has_call,
					});
				}
				const arm_blocks = s.arms.map(() => this.new_block());
				const join_b = this.new_block();
				const otherwise_b = s.otherwise ? this.new_block() : join_b;
				// Chain block 0 is the current block (scrutinee lives there);
				// one extra block per subsequent condition.
				const chain_blocks: CfgBlock[] = [this.ensure_cur()];
				for (let i = 1; i < s.arms.length; i++) chain_blocks.push(this.new_block());
				for (let i = 0; i < s.arms.length; i++) {
					const arm = s.arms[i];
					const next_b = i + 1 < s.arms.length ? chain_blocks[i + 1].id : otherwise_b.id;
					this.cur = chain_blocks[i];
					const out = empty_walk();
					out.reads.push(...hoist_reads.reads);
					if (arm.condition) {
						walk_expr(arm.condition, out);
						fold_hoisted_allocations(arm.condition.node, new Set(), out, hoist_resolver(s));
						this.terminate({
							t: "branch",
							cond: arm.condition,
							if_true: arm_blocks[i].id,
							if_false: next_b,
							reads: out.reads,
							barrier: out.barrier,
							has_call: out.has_call,
						});
					} else {
						// Null-condition arm = always-taken default.
						this.terminate({ t: "goto", target: arm_blocks[i].id });
					}
					this.cur = arm_blocks[i];
					this.emit_scope(arm.branch, s.node);
					if (this.cur) this.terminate({ t: "goto", target: join_b.id });
				}
				if (s.arms.length === 0) this.terminate({ t: "goto", target: otherwise_b.id });
				if (s.otherwise) {
					this.cur = otherwise_b;
					this.emit_scope(s.otherwise, s.node);
					if (this.cur) this.terminate({ t: "goto", target: join_b.id });
				}
				this.cur = join_b;
				return;
			}
			case "async_block":
				this.emit_scope(s.body, s.node);
				return;
			case "block":
				// A bare nested block is sequential (same conservative model
				// as async bodies): its statements inline into the flow.
				this.emit_scope(s.body, s.node);
				return;
			case "nested_func": {
				const sub = new CfgBuilder(this.coverage);
				this.nested.push(
					sub.build({
						name: s.name,
						label_name: s.label_name,
						params: [...s.params],
						body: s.body,
					}),
				);
				return;
			}
			default: {
				const _exhaustive: never = s;
				_exhaustive;
				return;
			}
		}
	}
}

/** Flatten a lowered function into a control-flow graph. */
export function build_cfg(fn: NirFunction): FunctionCfg {
	return new CfgBuilder(fn.unknown_kinds).build(fn);
}

/** Whether a `?.` chain (`a?.b?.m()`) has a method-call hop anywhere. */
function null_chain_has_call(node: unknown): boolean {
	let n = node as { node_type?: string; access?: { node_type?: string }; target?: unknown };
	while (n && n.node_type === "null_access") {
		if (n.access?.node_type === "access_func") return true;
		n = n.target as typeof n;
	}
	return false;
}

/** A declaration whose scope exit may run a destroy or free (anything but a
 *  plain scalar, view or ref — an unknown type is assumed to). */
function declares_owned_value(s: NirStmt): boolean {
	if (s.kind !== "declare") return false;
	return is_owned_type(s.decl.type);
}

/** Whether `s` hoists a temporary (a string argument) its scope frees. */
function hoists_owned_value(s: NirStmt): boolean {
	if (s.kind === "block" || s.kind === "async_block" || s.kind === "nested_func") return false;
	return collect_allocations(s.node, { let_values: true }).some((temp) =>
		is_owned_type((temp as DeclarationNode).type),
	);
}

function is_owned_type(t: Type | null | undefined): boolean {
	if (!t?.name) return true;
	if (t.is_view || t.is_ref || t.is_pointer) return false;
	// A fixed-length array of scalars lives on the stack.
	const on_stack = !!t.length && !t.elem && t.storage_kind !== "heap_array";
	return !(SCALAR_TYPES.includes(t.name) && (!t.is_array || on_stack));
}
