import { is_int_literal } from "../int_literal.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import type ForLoopNode from "../nodes/ForLoopNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import type WhileLoopNode from "../nodes/WhileLoopNode.ts";

/**
 * Re-root loop-carried integer add chains (tree-height reduction) — a
 * shared AST pre-pass both native backends run in release builds.
 *
 * A loop body that advances a carried integer through several dependent
 * statements
 *
 *     const t1 = t + s + 1
 *     const t2 = t1 + s + 2
 *     t = t2 + s + 3
 *
 * puts every add on the loop-carried dependency: the next iteration's `t`
 * waits for six serial adds. Neither backend reassociates it (the aarch64
 * backend has no such optimizer, and clang leaves the C alone because the
 * intermediates have other uses). The rewrite moves the off-chain sums into
 * prefix temps and roots every link directly on the carried variable:
 *
 *     const _rr_1 = s + 1
 *     const t1 = t + _rr_1
 *     const _rr_2 = _rr_1 + s + 2
 *     const t2 = t + _rr_2
 *     const _rr_3 = _rr_2 + s + 3
 *     t = t + _rr_3
 *
 * leaving exactly one add on the carried path (spectral-norm's kernel:
 * eight serial adds per iteration became one).
 *
 * Soundness:
 *
 * - Wrapping: only 64-bit integer chains (`int`/`int64`/`uint`/`uint64`)
 *   whose every operation and identifier leaf has that one type. Nomen
 *   integers wrap (SPEC "Integer Overflow"), so the regrouped sums are
 *   bit-exact. The C backend's signed `+` is UB on overflow, and a
 *   regrouped prefix sum can overflow where the original did not: every
 *   operation this pass creates is stamped `wrap_safe`, which the C
 *   backend lowers through unsigned arithmetic.
 * - Same values: each prefix temp is declared immediately before the
 *   statement it serves, so its leaves are read at exactly the point the
 *   original link read them. Link `c_i = c_{i-1} ± a_i` becomes
 *   `c_i = v + d_i` with `d_i = d_{i-1} ± a_i`, which equals the original
 *   provided `v` is unchanged from the first link through the final
 *   assignment: within that window every occurrence of `v` must be a plain
 *   read (operand of an arithmetic/comparison op, a cast or group, a
 *   declaration initializer or an assignment's right side) — any other
 *   position (call argument, `ref`, swap, assignment target, index, nested
 *   closure) refuses the loop.
 * - `v` must be a plain `var` local of the enclosing function, declared
 *   outside the loop by an enclosing statement list (so nothing can alias
 *   it: parameters, globals and fields never match), never named inside a
 *   nested closure/spawn of that function, and not declared anywhere in
 *   the loop body. The links must be top-level `const` declarations of the
 *   loop body (single definition) with no hoisted `allocations` (whose
 *   initializers run at the statement, after an inserted temp).
 * - Leaves: identifiers and integer literals only, joined by `+`/`-` (with
 *   groups transparent); the base link term must be added, appear once,
 *   and every other term must be independent of the carried variable (not
 *   `v`, a link, or a name whose definition in the body reads one).
 *
 * The rewrite is undone after the build (the AST is shared between
 * builds); every build re-runs it deterministically.
 *
 * Kill-switch: `set_reroot_carried_adds_enabled` (default ON).
 */

let reroot_on = true;

export function reroot_carried_adds_enabled(): boolean {
	return reroot_on;
}

/** Kill-switch for A/B tests (default: ON). */
export function set_reroot_carried_adds_enabled(enabled: boolean): void {
	reroot_on = enabled;
}

const WIDE_INT_TYPES = new Set(["int", "int64", "uint", "uint64"]);

/** Carried-path adds a chain must have before the rewrite pays (one stays). */
const MIN_CARRIED_ADDS = 2;
/** Links (intermediate consts plus the final assignment) per chain. */
const MAX_LINKS = 16;
/** Off-chain terms per link. */
const MAX_TERMS_PER_LINK = 8;

interface Term {
	sign: 1 | -1;
	leaf: ValueNode;
	/** Identifier name, or null for an integer literal. */
	name: string | null;
}

interface Link {
	/** The const declaration, or null for the final assignment. */
	decl: DeclarationNode | null;
	index: number;
	/** Off-chain terms in source order. */
	terms: Term[];
}

/** Facts about the enclosing function, computed on first use (most
 *  functions have no candidate chain). */
interface FunctionFacts {
	fn: BaseNode;
	computed: {
		/** Names read or written inside a nested closure/spawn/async block. */
		captured: Set<string>;
		/** Every identifier/declared name in the function (temp collisions). */
		names: Set<string>;
	} | null;
}

/** Fields holding references to nodes that live elsewhere (another
 *  function's declaration, a stamped source), not children. */
export const BACK_REFS = ["parent", "scope", "resolved_function", "closure_decl", "unwrap_source"];

function kids(node: BaseNode): BaseNode[] {
	return child_nodes(node, BACK_REFS);
}

interface PassState {
	undo: (() => void)[];
	visited: Set<BaseNode>;
	counter: number;
}

type Scope = Map<string, DeclarationNode | null>;

/**
 * Rewrite every qualifying loop under `root`. Returns the undo function
 * restoring the original AST (a no-op when nothing changed or the pass is
 * disabled).
 */
export function reroot_carried_adds(root: BaseNode): () => void {
	if (!reroot_on) return () => {};
	const state: PassState = { undo: [], visited: new Set(), counter: 0 };
	visit_node(root, [], null, state);
	return () => {
		for (let i = state.undo.length - 1; i >= 0; i--) state.undo[i]();
	};
}

function is_func_like(node: BaseNode): boolean {
	return (
		node.node_type === "func" || node.node_type === "spawn" || node.node_type === "async_block"
	);
}

function function_facts(facts: FunctionFacts): NonNullable<FunctionFacts["computed"]> {
	if (facts.computed) return facts.computed;
	const fn = facts.fn;
	const captured = new Set<string>();
	const names = new Set<string>();
	const seen = new Set<BaseNode>();
	const walk = (n: BaseNode, nested: boolean): void => {
		if (seen.has(n)) return;
		seen.add(n);
		if (n.node_type === "value") {
			const v = (n as ValueNode).value;
			if (typeof v === "string") {
				names.add(v);
				if (nested) captured.add(v);
			}
		} else if (n.node_type === "declare") {
			const name = (n as DeclarationNode).name;
			if (typeof name === "string") {
				names.add(name);
				if (nested) captured.add(name);
			}
		}
		const inner = nested || (n !== fn && is_func_like(n));
		for (const c of kids(n)) walk(c, inner);
	};
	walk(fn, false);
	facts.computed = { captured, names };
	return facts.computed;
}

const EXPRESSION_TYPES = new Set([
	"value",
	"op",
	"grouped",
	"cast",
	"access",
	"access_field",
	"access_func",
	"func_call",
	"index",
	"range",
	"array",
	"null_access",
	"param",
]);

function lookup(scopes: Scope[], name: string): DeclarationNode | null | undefined {
	for (let i = scopes.length - 1; i >= 0; i--) {
		if (scopes[i].has(name)) return scopes[i].get(name);
	}
	return undefined;
}

function visit_node(
	node: BaseNode,
	scopes: Scope[],
	facts: FunctionFacts | null,
	state: PassState,
): void {
	// Expressions hold no loops worth the walk (a lambda passed inline keeps
	// its chains): skipping them keeps the pass a cheap statement walk.
	if (EXPRESSION_TYPES.has(node.node_type)) return;
	if (state.visited.has(node)) return;
	state.visited.add(node);
	if (node.node_type === "func") {
		// A fresh function: no enclosing locals are visible as plain vars
		// (captures resolve to nothing, so they never qualify).
		visit_children(node, [], { fn: node, computed: null }, state);
		return;
	}
	if ((node.node_type === "while" || node.node_type === "for") && facts) {
		try_reroot_loop(node as WhileLoopNode | ForLoopNode, scopes, facts, state);
	}
	visit_children(node, scopes, facts, state);
}

function visit_children(
	node: BaseNode,
	scopes: Scope[],
	facts: FunctionFacts | null,
	state: PassState,
): void {
	const stmts = (node as { statements?: unknown }).statements;
	const stmt_list = Array.isArray(stmts) ? (stmts as BaseNode[]) : null;
	for (const child of kids(node)) {
		if (stmt_list && stmt_list.includes(child)) continue;
		visit_node(child, scopes, facts, state);
	}
	if (stmt_list) {
		const scope: Scope = new Map();
		const inner = [...scopes, scope];
		// Snapshot: a rewrite inserts temps into this very list.
		for (const stmt of stmt_list.slice()) {
			if (!stmt || typeof stmt !== "object") continue;
			visit_node(stmt, inner, facts, state);
			if (stmt.node_type === "declare") {
				const d = stmt as DeclarationNode;
				if (typeof d.name === "string") scope.set(d.name, d);
			}
		}
	}
}

function int_type_name(t: Type | undefined): string | null {
	if (!t || !WIDE_INT_TYPES.has(t.name)) return null;
	if (t.is_array || t.is_nullable || t.is_ref || t.is_view) return null;
	return t.name;
}

function is_plain_identifier(leaf: ValueNode): boolean {
	const v = leaf.value;
	if (typeof v !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return false;
	if (v === "true" || v === "false" || v === "null" || v === "self") return false;
	if (v.startsWith("_")) return false;
	if (leaf.qualifier || leaf.resolved_function || leaf.is_enum_shorthand || leaf.type_args) {
		return false;
	}
	return true;
}

/** Flatten a `+`/`-` tree over identifier/int-literal leaves into signed
 *  terms. Null when the tree has any other shape or type. */
function flatten(node: BaseNode, type_name: string): Term[] | null {
	const terms: Term[] = [];
	const walk = (n: BaseNode, sign: 1 | -1): boolean => {
		if (n.node_type === "grouped") {
			const inner = (n as { value?: BaseNode }).value;
			return !!inner && walk(inner, sign);
		}
		if (n.node_type === "op") {
			const op = n as OperationNode;
			if (op.op !== "+" && op.op !== "-") return false;
			if (op.operator_func || op.type?.name !== type_name) return false;
			if (!op.left_value || !op.right_value) return false;
			return (
				walk(op.left_value, sign) && walk(op.right_value, op.op === "-" ? (-sign as 1 | -1) : sign)
			);
		}
		if (n.node_type !== "value") return false;
		const leaf = n as ValueNode;
		if (typeof leaf.value === "string" && is_int_literal(leaf.value)) {
			terms.push({ sign, leaf, name: null });
			return true;
		}
		if (!is_plain_identifier(leaf) || leaf.type?.name !== type_name) return false;
		terms.push({ sign, leaf, name: leaf.value });
		return true;
	};
	return walk(node, 1) ? terms : null;
}

/** Whether every occurrence of `v` under `node` is a plain read. */
function reads_only(node: BaseNode | undefined, v: string, read_pos: boolean): boolean {
	if (!node || typeof node !== "object") return true;
	switch (node.node_type) {
		case "value":
			return (node as ValueNode).value !== v || read_pos;
		case "op": {
			const op = node as OperationNode;
			const ok = !op.operator_func;
			return reads_only(op.left_value, v, ok) && reads_only(op.right_value, v, ok);
		}
		case "grouped":
		case "cast":
			return reads_only((node as { value?: BaseNode }).value, v, read_pos);
		case "declare": {
			const d = node as DeclarationNode;
			if (d.name === v) return false;
			for (const c of kids(node)) {
				if (!reads_only(c, v, c === d.value)) return false;
			}
			return true;
		}
		case "assign": {
			const a = node as AssignmentNode;
			for (const c of kids(node)) {
				if (!reads_only(c, v, c === a.right_value)) return false;
			}
			return true;
		}
		default:
			for (const c of kids(node)) {
				if (!reads_only(c, v, false)) return false;
			}
			return true;
	}
}

function mentions(node: BaseNode | undefined, names: Set<string>): boolean {
	if (!node || typeof node !== "object") return false;
	if (node.node_type === "value" && names.has((node as ValueNode).value)) return true;
	if (node.node_type === "declare" && names.has((node as DeclarationNode).name)) return true;
	for (const c of kids(node)) if (mentions(c, names)) return true;
	return false;
}

/** Names (in the body) whose definition transitively reads a tainted name. */
function taint_closure(body: BaseNode[], seed: Set<string>): Set<string> {
	const tainted = new Set(seed);
	const defs: { name: string; value: BaseNode | undefined }[] = [];
	const collect = (n: BaseNode): void => {
		if (n.node_type === "declare") {
			const d = n as DeclarationNode;
			defs.push({ name: d.name, value: d.value });
		} else if (n.node_type === "assign") {
			const a = n as AssignmentNode;
			if (a.left_value?.node_type === "value") {
				defs.push({ name: (a.left_value as ValueNode).value, value: a.right_value });
			}
		}
		for (const c of kids(n)) collect(c);
	};
	for (const s of body) collect(s);
	let changed = true;
	while (changed) {
		changed = false;
		for (const d of defs) {
			if (!tainted.has(d.name) && mentions(d.value, tainted)) {
				tainted.add(d.name);
				changed = true;
			}
		}
	}
	return tainted;
}

function try_reroot_loop(
	loop: WhileLoopNode | ForLoopNode,
	scopes: Scope[],
	facts: FunctionFacts,
	state: PassState,
): void {
	const body = loop.statements;
	if (!Array.isArray(body)) return;
	// Each carried variable is assigned (at top level) at most once per body;
	// try each final assignment in turn. Indices shift after a rewrite, so
	// re-scan from the start until nothing more applies.
	const tried = new Set<BaseNode>();
	for (;;) {
		let applied = false;
		for (let f = 0; f < body.length; f++) {
			const stmt = body[f];
			if (!stmt || stmt.node_type !== "assign" || tried.has(stmt)) continue;
			tried.add(stmt);
			if (reroot_chain(loop, body, f, scopes, facts, state)) {
				applied = true;
				break;
			}
		}
		if (!applied) return;
	}
}

function reroot_chain(
	loop: WhileLoopNode | ForLoopNode,
	body: BaseNode[],
	f: number,
	scopes: Scope[],
	facts: FunctionFacts,
	state: PassState,
): boolean {
	const final = body[f] as AssignmentNode;
	if (final.operator !== undefined && final.operator !== "=") return false;
	if (final.swap || (final.allocations && final.allocations.length > 0)) return false;
	if (final.left_value?.node_type !== "value") return false;
	const v_leaf = final.left_value as ValueNode;
	const v = v_leaf.value;
	if (!is_plain_identifier(v_leaf)) return false;

	// The carried variable: a plain wide-int `var` local declared by an
	// enclosing statement list of this function, outside the loop.
	const v_decl = lookup(scopes, v);
	if (!v_decl || v_decl.declaration !== "var" || v_decl.is_ref_binding) return false;
	const type_name = int_type_name(v_decl.type);
	if (!type_name) return false;
	if (function_facts(facts).captured.has(v)) return false;
	const loop_names = new Set([v]);
	// A declaration of `v` anywhere in the body shadows the carried one.
	for (const s of body) if (mentions_decl(s, v)) return false;
	if (loop.node_type === "for" && (loop as ForLoopNode).item?.value === v) return false;
	// Leave induction variables to the loop passes that recognize them.
	const cond = (loop as { condition?: BaseNode }).condition;
	if (mentions(cond, loop_names) || mentions(loop.update, loop_names)) return false;

	// Top-level const declarations of the body (single definition each).
	const consts = new Map<string, number>();
	const dup = new Set<string>();
	for (let i = 0; i < f; i++) {
		const s = body[i];
		if (s.node_type !== "declare") continue;
		const name = (s as DeclarationNode).name;
		if (consts.has(name)) dup.add(name);
		consts.set(name, i);
	}

	// Names whose definition in the body (transitively) reads `v`: the
	// chain's links, and anything an off-chain term must not be.
	const tainted = taint_closure(body, new Set([v]));

	// Walk the chain backwards from the final assignment to `v`.
	const links: Link[] = [];
	const link_names = new Set<string>();
	let value: BaseNode = final.right_value;
	let index = f;
	let decl: DeclarationNode | null = null;
	for (;;) {
		if (links.length >= MAX_LINKS) return false;
		const terms = flatten(value, type_name);
		if (!terms) return false;
		let base = -1;
		for (let i = 0; i < terms.length; i++) {
			const name = terms[i].name;
			if (name === null) continue;
			if (!tainted.has(name)) continue;
			if (base !== -1) return false;
			base = i;
		}
		if (base === -1 || terms[base].sign !== 1) return false;
		const base_name = terms[base].name!;
		if (base_name !== v && !(consts.has(base_name) && consts.get(base_name)! < index)) {
			return false;
		}
		const others = terms.filter((_, i) => i !== base);
		if (others.length === 0 || others.length > MAX_TERMS_PER_LINK) return false;
		links.unshift({ decl, index, terms: others });
		if (base_name === v) break;
		if (dup.has(base_name) || link_names.has(base_name)) return false;
		link_names.add(base_name);
		const next = consts.get(base_name)!;
		const d = body[next] as DeclarationNode;
		if (d.declaration !== "const" || int_type_name(d.type) !== type_name) return false;
		if (!d.value || (d.allocations && d.allocations.length > 0) || d.swap) return false;
		decl = d;
		index = next;
		value = d.value;
	}

	// Gate: the rewrite must take at least MIN_CARRIED_ADDS adds off the
	// carried path, and the off-chain sums must involve a name (a pure
	// literal chain is constant folding, not re-rooting).
	const carried_adds = links.reduce((n, l) => n + l.terms.length, 0);
	if (carried_adds < MIN_CARRIED_ADDS) return false;
	if (!links.some((l) => l.terms.some((t) => t.name !== null))) return false;

	// `v` must be unchanged from the first link through the final assignment.
	const first = links[0].index;
	for (let i = first; i < f; i++) {
		if (!reads_only(body[i], v, false)) return false;
	}
	if (!reads_only(final.right_value, v, true)) return false;

	// Rewrite. Temps are named after a per-build counter, skipping any name
	// the function already uses.
	const fresh_name = (): string => {
		let name: string;
		do {
			state.counter += 1;
			name = `_rr_${state.counter}`;
		} while (function_facts(facts).names.has(name));
		function_facts(facts).names.add(name);
		return name;
	};
	const saved_body = [...body];
	const restores: (() => void)[] = [];
	const inserts: { before: BaseNode; decl: DeclarationNode }[] = [];
	let prev: { name: string; start: number } | null = null;
	for (const link of links) {
		const host: BaseNode = link.decl ?? final;
		const start = host.start;
		const make_op = (op: "+" | "-", l: BaseNode, r: BaseNode): OperationNode => {
			const node = new OperationNode(start, op, l, r, new Type(type_name));
			node.wrap_safe = true;
			return node;
		};
		// d_i = d_{i-1} ± terms (or the terms alone for the first link).
		let acc: BaseNode | null = prev ? new ValueNode(start, prev.name, new Type(type_name)) : null;
		for (const t of link.terms) {
			if (acc === null) {
				acc =
					t.sign === 1
						? t.leaf
						: make_op("-", new ValueNode(start, "0", new Type(type_name)), t.leaf);
			} else {
				acc = make_op(t.sign === 1 ? "+" : "-", acc, t.leaf);
			}
		}
		const temp = fresh_name();
		const temp_decl = new DeclarationNode(
			start,
			"private",
			"const",
			temp,
			new Type(type_name),
			acc!,
		);
		temp_decl.namespace = host.namespace;
		temp_decl.file_id = host.file_id;
		inserts.push({ before: host, decl: temp_decl });
		const v_read = new ValueNode(start, v, new Type(type_name));
		const rooted = make_op("+", v_read, new ValueNode(start, temp, new Type(type_name)));
		if (link.decl) {
			const d = link.decl;
			const old = d.value;
			d.value = rooted;
			restores.push(() => {
				d.value = old;
			});
		} else {
			const old = final.right_value;
			final.right_value = rooted;
			restores.push(() => {
				final.right_value = old;
			});
		}
		prev = { name: temp, start };
	}
	for (const ins of inserts) {
		const at = body.indexOf(ins.before);
		body.splice(at, 0, ins.decl);
	}
	state.undo.push(() => {
		for (const r of restores) r();
		body.splice(0, body.length, ...saved_body);
	});
	return true;
}

/** Whether a declaration of `name` sits anywhere under `node`. */
function mentions_decl(node: BaseNode, name: string): boolean {
	if (node.node_type === "declare" && (node as DeclarationNode).name === name) return true;
	for (const c of kids(node)) if (mentions_decl(c, name)) return true;
	return false;
}
