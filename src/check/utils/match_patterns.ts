import add_error from "../../add_error.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import BranchNode from "../../nodes/BranchNode.ts";
import { is_ast_node } from "../../nodes/child_nodes.ts";
import clone_node from "../../nodes/clone_node.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import IfElseNode from "../../nodes/IfElseNode.ts";
import LetNode from "../../nodes/LetNode.ts";
import MatchNode, { type MatchCase } from "../../nodes/MatchNode.ts";
import type { MatchPattern } from "../../nodes/MatchPattern.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { clone_type } from "./tuple_struct.ts";

/** Whether any arm of `match_node` needs the pattern lowering. */
export function has_rich_patterns(match_node: MatchNode): boolean {
	return match_node.cases.some((c) => !!c.pattern || !!c.guard);
}

/** A value the decision tree tests: a fresh read of it, and its type. */
interface Occ {
	make: () => BaseNode;
	type: Type;
}

/** One arm alternative, its pattern spread over the occurrence columns. */
interface Row {
	pats: MatchPattern[];
	guard?: BaseNode;
	body: BranchNode;
	/** Bound names → a fresh read of the occurrence they bind, and where
	 *  the name is written in the pattern. */
	binds: [string, () => BaseNode, number][];
}

interface Ctx {
	status: CheckStatus;
	is_value: boolean;
	start: number;
	/** The scrutinee type (enums and bools must be covered). */
	root_type: Type;
	failed: boolean;
	/** Arm bodies/guards already placed in the tree → an unrenamed copy. */
	pristine: Map<BaseNode, BaseNode>;
}

/**
 * Lower a `match` whose arms use guards, or-patterns, nested/struct patterns
 * or ranges into the plain one-level matches and `if`s the backends already
 * build. A decision tree over the arms (first-row driven, the classic
 * backtracking-free compilation):
 *
 *   - an enum test expands EVERY case the remaining arms mention into one
 *     plain `match` (a `case _` arm holds the arms that don't care), each
 *     case's sub-patterns becoming new columns over the payload bindings;
 *   - a struct pattern expands into its field reads (no test);
 *   - a literal or range tests with an `if` (`v == 1`, `v >= 1 && v < 10`);
 *     a `bool` splits on the value itself;
 *   - an arm whose columns are all settled is a leaf: its body, behind an
 *     `if` when it has a guard (a failed guard falls to the later arms).
 *
 * Bindings are renamed in a clone of each arm body (and guard) to the read
 * of the value they bind, so an arm reached on two paths (or an or-pattern)
 * is checked and built once per path.
 */
export default function lower_match_patterns(
	match_node: MatchNode,
	match_type: Type,
	status: CheckStatus,
	is_value: boolean,
): void {
	const ctx: Ctx = {
		status,
		is_value,
		start: match_node.start,
		root_type: match_type,
		failed: false,
		pristine: new Map(),
	};

	const rows: Row[] = [];
	for (const arm of match_node.cases) {
		const pattern = arm.pattern ?? legacy_pattern(arm);
		const alts = pattern.kind === "or" ? pattern.alts : [pattern];
		if (alts.length > 1) {
			const names = alts.map((a) => [...bound_names(a)].sort().join(","));
			if (names.some((n) => n !== names[0])) {
				add_error(
					status,
					"or_pattern_bindings_differ",
					`Every alternative of an or-pattern must bind the same names`,
					pattern.start,
				);
				ctx.failed = true;
			}
		}
		for (const alt of alts) {
			rows.push({ pats: [alt], guard: arm.guard, body: arm.branch, binds: [] });
		}
	}
	if (match_node.else_branch) {
		rows.push({
			pats: [{ kind: "wild", start: match_node.start }],
			body: match_node.else_branch,
			binds: [],
		});
	}
	if (ctx.failed) return;

	// The scrutinee is read once by the root test when that test is the
	// match itself; any other shape reads it again, so a non-path scrutinee
	// is bound to a hidden local first.
	const value = match_node.value;
	const pure = is_pure_path(value);
	const root_name = `__ms_${status.var_name_counter.value++}`;
	let root_reads = 0;
	const root: Occ = {
		make: () => {
			root_reads++;
			return pure ? clone_node(value) : new ValueNode(value.start, root_name);
		},
		type: match_type,
	};

	const tree = compile(rows, [root], ctx);
	if (ctx.failed) return;

	const top = only_statement(tree);
	const reuses_root =
		top?.node_type === "match" &&
		root_reads === 1 &&
		(pure ||
			((top as MatchNode).value.node_type === "value" &&
				((top as MatchNode).value as ValueNode).value === root_name));
	if (reuses_root) {
		const m = top as MatchNode;
		match_node.cases = m.cases;
		match_node.else_branch = m.else_branch;
		return;
	}
	if (!pure) {
		// const __ms_N = <scrutinee>, declared ahead of the statement.
		const decl = new DeclarationNode(
			value.start,
			"private",
			"const",
			root_name,
			clone_type(match_type),
			value,
		);
		status.allocations.push(decl);
		status.values.push({
			declaration: "const",
			name: root_name,
			type: clone_type(match_type),
			is_set: true,
		});
		match_node.value = new ValueNode(value.start, root_name);
	}
	match_node.cases = [];
	match_node.else_branch = tree;
}

/** The plain arm's own shape as a pattern (`.x(a, b)` or a value). */
function legacy_pattern(arm: MatchCase): MatchPattern {
	const mv = arm.match_value;
	const start = mv.start;
	let case_name: string | undefined;
	if (mv.node_type === "value" && (mv as ValueNode).value.startsWith(".")) {
		case_name = (mv as ValueNode).value.substring(1);
	} else if (mv.node_type === "access" && (mv as AccessNode).access.node_type === "access_field") {
		case_name = ((mv as AccessNode).access as AccessFieldNode).name;
	}
	if (case_name !== undefined) {
		const args: MatchPattern[] | undefined = arm.params?.map((p, j) =>
			p === "_"
				? { kind: "wild", start }
				: { kind: "bind", name: p, start: arm.param_starts?.[j] ?? start },
		);
		return { kind: "case", case_node: mv, name: case_name, args, start };
	}
	return { kind: "value", node: mv, start };
}

function bound_names(p: MatchPattern, out = new Set<string>()): Set<string> {
	switch (p.kind) {
		case "bind":
			out.add(p.name);
			break;
		case "case":
			for (const a of p.args ?? []) bound_names(a, out);
			break;
		case "struct":
			for (const f of p.fields) bound_names(f.pattern, out);
			break;
		case "or":
			for (const a of p.alts) bound_names(a, out);
			break;
	}
	return out;
}

function is_pure_path(node: BaseNode): boolean {
	if (node.node_type === "value") return /^[A-Za-z_]\w*$/.test((node as ValueNode).value);
	if (node.node_type === "access") {
		const a = node as AccessNode;
		return a.access.node_type === "access_field" && is_pure_path(a.target);
	}
	return false;
}

function only_statement(branch: BranchNode): BaseNode | undefined {
	if (branch.statements.length !== 1) return undefined;
	const s = branch.statements[0];
	return s.node_type === "let" ? (s as LetNode).value : s;
}

function wrap(node: BaseNode, ctx: Ctx): BranchNode {
	const branch = new BranchNode(node.start);
	branch.statements.push(ctx.is_value ? new LetNode(node.start, node) : node);
	return branch;
}

function is_settled(p: MatchPattern): boolean {
	return p.kind === "wild" || p.kind === "bind";
}

/** A copy of `row` with column `i` replaced by `cols` (its sub-columns). */
function expand(row: Row, i: number, cols: MatchPattern[], occ: Occ): Row {
	const p = row.pats[i];
	const binds = row.binds.slice();
	if (p.kind === "bind") binds.push([p.name, occ.make, p.start]);
	const pats = [...row.pats.slice(0, i), ...cols, ...row.pats.slice(i + 1)];
	return { pats, guard: row.guard, body: row.body, binds };
}

function compile(rows: Row[], occs: Occ[], ctx: Ctx): BranchNode {
	if (rows.length === 0) {
		const statement_scalar =
			!ctx.is_value &&
			!ctx.status.enums.some((e) => e.name === ctx.root_type.name) &&
			ctx.root_type.name !== "bool";
		if (!statement_scalar && !ctx.failed) {
			add_error(
				ctx.status,
				"non_exhaustive_match_guarded",
				`Non-exhaustive match: the guarded or refined arms leave values unmatched — add an arm for them (or 'case _')`,
				ctx.start,
			);
			ctx.failed = true;
		}
		return new BranchNode(ctx.start);
	}

	const first = rows[0];
	const col = first.pats.findIndex((p) => !is_settled(p));
	if (col === -1) {
		// A leaf: every column of the first arm matches. Bind, then run its
		// body — behind its guard, which falls to the remaining arms.
		let row = first;
		for (let i = 0; i < occs.length; i++)
			row = { ...row, binds: expand(row, i, [], occs[i]).binds };
		const body = instantiate(row.body, row.binds, ctx) as BranchNode;
		if (!row.guard) return body;
		const guard = instantiate(row.guard, row.binds, ctx);
		const rest = compile(rows.slice(1), occs, ctx);
		const if_node = new IfElseNode(guard.start, guard, body, rest);
		return wrap(if_node, ctx);
	}

	const occ = occs[col];
	const p = first.pats[col];
	switch (p.kind) {
		case "case":
			return compile_enum(rows, occs, col, ctx);
		case "struct":
			return compile_struct(rows, occs, col, ctx);
		case "value":
		case "range":
			if (occ.type.name === "bool" && p.kind === "value" && is_bool_literal(p.node)) {
				return compile_bool(rows, occs, col, ctx);
			}
			return compile_test(rows, occs, col, ctx);
		default:
			add_error(
				ctx.status,
				"or_pattern_not_top_level",
				`Or-patterns are only supported at the top of an arm`,
				p.start,
			);
			ctx.failed = true;
			return new BranchNode(ctx.start);
	}
}

function compile_enum(rows: Row[], occs: Occ[], col: number, ctx: Ctx): BranchNode {
	const occ = occs[col];
	const enum_node = ctx.status.enums.findLast((e) => e.name === occ.type.name);
	if (!enum_node) {
		add_error(
			ctx.status,
			"type_not_enum_case",
			`Type ${occ.type.name || "value"} is not an enum — a case pattern needs one`,
			rows[0].pats[col].start,
		);
		ctx.failed = true;
		return new BranchNode(ctx.start);
	}
	const match = new MatchNode(ctx.start, occ.make());
	const names: string[] = [];
	for (const row of rows) {
		const p = row.pats[col];
		if (p.kind === "case" && !names.includes(p.name)) names.push(p.name);
	}
	for (const name of names) {
		const enum_case = enum_node.cases.find((c) => c.name === name);
		if (!enum_case) {
			const at = rows.find(
				(r) => r.pats[col].kind === "case" && (r.pats[col] as { name: string }).name === name,
			)!;
			add_error(
				ctx.status,
				"unknown_enum_case",
				`Unknown enum case: ${name} on ${enum_node.name}`,
				at.pats[col].start,
			);
			ctx.failed = true;
			return new BranchNode(ctx.start);
		}
		const arity = enum_case.params.length;
		const group = rows.filter((r) => {
			const q = r.pats[col];
			return is_settled(q) || (q.kind === "case" && q.name === name);
		});
		// One payload binding per position: the arms' own name when every
		// arm binds the same one there, else a hidden name they read.
		const params: string[] = [];
		const param_starts: number[] = [];
		for (let j = 0; j < arity; j++) {
			const at_j = group.map((r) => {
				const q = r.pats[col];
				return q.kind === "case" ? q.args?.[j] : undefined;
			});
			const first_bind = at_j[0];
			const shared =
				first_bind?.kind === "bind" &&
				at_j.every((q) => q?.kind === "bind" && q.name === first_bind.name);
			params.push(shared ? first_bind.name : `__mp_${ctx.status.var_name_counter.value++}`);
			param_starts.push(shared ? first_bind.start : -1);
		}
		const sub_occs: Occ[] = params.map((param, j) => ({
			make: () => new ValueNode(ctx.start, param),
			type: enum_case.params[j].type,
		}));
		const sub_rows: Row[] = [];
		for (const r of group) {
			const q = r.pats[col];
			let cols: MatchPattern[];
			if (q.kind === "case") {
				const args = q.args ?? [];
				if (args.length > 0 && args.length !== arity) {
					add_error(
						ctx.status,
						"case_binding_count",
						`Case ${name} expects ${arity} binding(s), got ${args.length}`,
						q.start,
					);
					ctx.failed = true;
					return new BranchNode(ctx.start);
				}
				cols =
					args.length > 0
						? args
						: params.map(() => ({ kind: "wild", start: q.start }) as MatchPattern);
			} else {
				cols = params.map(() => ({ kind: "wild", start: q.start }) as MatchPattern);
			}
			sub_rows.push(expand(r, col, cols, occ));
		}
		const branch = compile(
			sub_rows,
			[...occs.slice(0, col), ...sub_occs, ...occs.slice(col + 1)],
			ctx,
		);
		match.cases.push({
			match_value: new ValueNode(ctx.start, `.${name}`),
			branch,
			params,
			param_starts,
		});
	}
	if (names.length < enum_node.cases.length) {
		const rest = rows.filter((r) => is_settled(r.pats[col])).map((r) => expand(r, col, [], occ));
		if (rest.length > 0) {
			match.else_branch = compile(rest, [...occs.slice(0, col), ...occs.slice(col + 1)], ctx);
		}
	}
	return wrap(match, ctx);
}

function compile_struct(rows: Row[], occs: Occ[], col: number, ctx: Ctx): BranchNode {
	const occ = occs[col];
	const struct = structs_named(ctx.status.structs, occ.type.name).at(-1);
	if (!struct) {
		add_error(
			ctx.status,
			"type_not_struct",
			`Type ${occ.type.name || "value"} is not a struct — a '[field]' pattern needs one`,
			rows[0].pats[col].start,
		);
		ctx.failed = true;
		return new BranchNode(ctx.start);
	}
	const fields = struct.fields.filter((f) => f.node_type === "declare") as DeclarationNode[];
	const field_occs: Occ[] = fields.map((f) => ({
		make: () => new AccessNode(ctx.start, occ.make(), new AccessFieldNode(ctx.start, f.name)),
		type: f.type,
	}));
	const sub_rows: Row[] = [];
	for (const r of rows) {
		const q = r.pats[col];
		const cols: MatchPattern[] = fields.map(() => ({ kind: "wild", start: q.start }));
		if (q.kind === "struct") {
			for (const f of q.fields) {
				const index = fields.findIndex((d) => d.name === f.name);
				if (index === -1) {
					add_error(
						ctx.status,
						"no_such_field",
						`Struct ${struct.name} has no field '${f.name}'`,
						f.pattern.start,
					);
					ctx.failed = true;
					return new BranchNode(ctx.start);
				}
				cols[index] = f.pattern;
			}
		} else if (!is_settled(q)) {
			add_error(
				ctx.status,
				"struct_pattern_needs_fields",
				`A struct value is matched by its fields — use '[field = pattern]'`,
				q.start,
			);
			ctx.failed = true;
			return new BranchNode(ctx.start);
		}
		sub_rows.push(expand(r, col, cols, occ));
	}
	return compile(sub_rows, [...occs.slice(0, col), ...field_occs, ...occs.slice(col + 1)], ctx);
}

function is_bool_literal(node: BaseNode): boolean {
	return node.node_type === "value" && ["true", "false"].includes((node as ValueNode).value);
}

function compile_bool(rows: Row[], occs: Occ[], col: number, ctx: Ctx): BranchNode {
	const occ = occs[col];
	const side = (want: string) =>
		rows
			.filter((r) => {
				const q = r.pats[col];
				return (
					is_settled(q) ||
					(q.kind === "value" && is_bool_literal(q.node) && (q.node as ValueNode).value === want)
				);
			})
			.map((r) => expand(r, col, [], occ));
	const rest_occs = [...occs.slice(0, col), ...occs.slice(col + 1)];
	const if_node = new IfElseNode(
		ctx.start,
		occ.make(),
		compile(side("true"), rest_occs, ctx),
		compile(side("false"), rest_occs, ctx),
	);
	return wrap(if_node, ctx);
}

function pattern_key(p: MatchPattern): string | undefined {
	const lit = (n: BaseNode) => (n.node_type === "value" ? (n as ValueNode).value : undefined);
	if (p.kind === "value") {
		const v = lit(p.node);
		return v === undefined ? undefined : `=${v}`;
	}
	if (p.kind === "range") {
		const lo = lit(p.low);
		const hi = lit(p.high);
		return lo === undefined || hi === undefined
			? undefined
			: `${lo}..${p.inclusive ? "=" : ""}${hi}`;
	}
	return undefined;
}

function compile_test(rows: Row[], occs: Occ[], col: number, ctx: Ctx): BranchNode {
	const occ = occs[col];
	const p = rows[0].pats[col] as MatchPattern & { kind: "value" | "range" };
	const key = pattern_key(p);
	const same = (q: MatchPattern) => q === p || (key !== undefined && pattern_key(q) === key);
	// Test passed: arms with the same pattern (and arms that don't care)
	// settle the column; an arm with another test keeps it — that test may
	// still hold, and is re-tested if the arm is reached.
	const then_rows = rows.map((r) =>
		is_settled(r.pats[col]) || same(r.pats[col])
			? expand(r, col, [{ kind: "wild", start: p.start }], occ)
			: r,
	);
	const then_branch = compile(then_rows, occs, ctx);
	// Test failed: arms with this exact pattern can't match.
	const else_rows = rows.filter((r) => !same(r.pats[col]));
	const else_branch = compile(else_rows, occs, ctx);
	const if_node = new IfElseNode(ctx.start, test_condition(p, occ, ctx), then_branch, else_branch);
	return wrap(if_node, ctx);
}

function test_condition(
	p: MatchPattern & { kind: "value" | "range" },
	occ: Occ,
	ctx: Ctx,
): BaseNode {
	if (p.kind === "value") {
		return new OperationNode(ctx.start, "==", occ.make(), clone_node(p.node));
	}
	const low = new OperationNode(ctx.start, ">=", occ.make(), clone_node(p.low));
	const high = new OperationNode(
		ctx.start,
		p.inclusive ? "<=" : "<",
		occ.make(),
		clone_node(p.high),
	);
	return new OperationNode(ctx.start, "&&", low, high);
}

/** A clone of `node` with every bound name replaced by its occurrence read. */
function instantiate(
	node: BaseNode,
	binds: [string, () => BaseNode, number][],
	ctx: Ctx,
): BaseNode {
	// The first use of an arm's body (or guard) takes the original node —
	// the common case of an arm reached on one path is checked and built
	// exactly as written. Later uses clone a pristine copy taken before the
	// first use's renames.
	let copy: BaseNode;
	const pristine = ctx.pristine.get(node);
	if (pristine) {
		copy = clone_node(pristine);
	} else {
		ctx.pristine.set(node, clone_node(node));
		copy = node;
	}
	for (const [name, make, bind_start] of binds) {
		const read = make();
		if (read.node_type === "value" && (read as ValueNode).value === name) continue;
		if (redeclares(copy, name)) {
			add_error(
				ctx.status,
				"pattern_binding_redeclared",
				`The pattern binding '${name}' is redeclared inside its arm — rename one of them`,
				node.start,
			);
			ctx.failed = true;
			continue;
		}
		substitute(copy, name, make, bind_start);
	}
	return copy;
}

const SKIP = new Set(["parent", "scope", "type", "resolved_function"]);

function substitute(node: BaseNode, name: string, make: () => BaseNode, bind_start: number) {
	const is_ref = (v: unknown) =>
		is_ast_node(v) && v.node_type === "value" && (v as ValueNode).value === name;
	// The read takes the reference's place; the editor index (lsp/) still
	// shows the name there, pointing at the binding.
	const read_for = (v: unknown): BaseNode => {
		const read = make();
		read.source_binding = { name, def_start: bind_start, ref_start: (v as BaseNode).start };
		return read;
	};
	const visit_object = (obj: Record<string, unknown>) => {
		for (const key in obj) {
			if (SKIP.has(key)) continue;
			const v = obj[key];
			if (Array.isArray(v)) {
				for (let i = 0; i < v.length; i++) {
					if (is_ref(v[i])) v[i] = read_for(v[i]);
					else if (v[i] && typeof v[i] === "object") visit_object(v[i] as Record<string, unknown>);
				}
			} else if (is_ref(v)) {
				obj[key] = read_for(v);
			} else if (v && typeof v === "object") {
				visit_object(v as Record<string, unknown>);
			}
		}
	};
	visit_object(node as unknown as Record<string, unknown>);
}

/** Whether `node` declares `name` anywhere (a local, a parameter, a binding). */
function redeclares(node: BaseNode, name: string): boolean {
	let found = false;
	const visit = (v: unknown) => {
		if (found || !v || typeof v !== "object") return;
		if (Array.isArray(v)) {
			for (const x of v) visit(x);
			return;
		}
		const obj = v as Record<string, unknown>;
		if (is_ast_node(obj)) {
			const n = obj as unknown as { node_type: string; name?: string };
			if ((n.node_type === "declare" || n.node_type === "param") && n.name === name) {
				found = true;
				return;
			}
		}
		if (Array.isArray(obj.params) && (obj.params as unknown[]).includes(name)) {
			found = true;
			return;
		}
		for (const key in obj) {
			if (SKIP.has(key)) continue;
			visit(obj[key]);
		}
	};
	visit(node);
	return found;
}
