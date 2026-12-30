import collect_allocations from "../build_common/collect_allocations.ts";
import { ALL_INT_TYPES } from "../built_in_types.ts";
import { is_int_literal } from "../int_literal.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import ContinueNode from "../nodes/ContinueNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type IfElseNode from "../nodes/IfElseNode.ts";
import OperationNode, { type Operator } from "../nodes/OperationNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";

/**
 * Accumulator tail-recursion elimination (aarch64).
 *
 * A self-recursive function whose returns have the shape
 *
 *     return fib(n - 1) + fib(n - 2)      // L op f(args)
 *     return n + sum(n - 1)               // L op f(args)
 *     return count(n - 1) + 1             // f(args) op K, K pure
 *
 * makes one call per return that only feeds an associative operator. The
 * last call can become a jump back to the top of the body with an
 * accumulator carrying everything to its left (LLVM's
 * TailRecursionElimination with accumulator — clang already does this for
 * the C backend):
 *
 *     func fib = (int _tre_p0, out int) {
 *         var n = _tre_p0
 *         var _tre_acc = 0
 *         while true {
 *             if n == 0 { return _tre_acc + 0 }
 *             if n == 1 { return _tre_acc + 1 }
 *             _tre_acc = _tre_acc + fib(_param_0)   // carries const _param_0 = n - 1
 *             n = n - 2
 *         }
 *     }
 *
 * The accumulator update carries every allocation the return carried. A
 * tail argument's hoisted temp (`_param_1 = n - 2`) whose value is a pure
 * int expression is sunk into the parameter assignment, so it is not held
 * across the left call; any other hoisted temp read by a parameter
 * assignment refuses the function (a temp is only ever read inside the
 * statement that carries it).
 *
 * Every other return `R` becomes `return _tre_acc op R`, and a plain tail
 * self-call `return f(args)` becomes the parameter assignment and a
 * `continue`. The rewrite builds a new FunctionNode (parameters renamed,
 * statements rebuilt) and never mutates the original: the AST is shared
 * with the C build.
 *
 * Soundness:
 * - the accumulator and every operand are `int`/`uint` (64-bit, wrapping:
 *   SPEC "Integer Overflow"), and the operator is `+`, `*`, `|` or `^`
 *   with no operator overload — associative, so `acc op (L op f(a))` is
 *   exactly `(acc op L) op f(a)`, the value the loop computes;
 * - evaluation order is unchanged: L (and every hoisted allocation) still
 *   runs before the right call's work, which is now the next iteration's
 *   body run with the call's arguments. Side effects of other calls (or of
 *   the left self-call) therefore happen in the original order. The
 *   commuted form `f(args) op K` is taken only when K is a pure,
 *   panic-free expression over int locals and literals (it cannot observe
 *   or be observed by the call);
 * - the body is whitelisted: declarations of scalar locals, assignments to
 *   scalar locals, `if`/`else`, `return`, and expressions over scalar
 *   values, non-overloaded operators and static calls of functions whose
 *   parameters and result are by-value scalars. No loops (a `continue`
 *   must reach the synthesized loop), closures, raw blocks, defers or
 *   references; parameters are scalar, by value, never `ref`/`mv`, so
 *   nothing can hold their address across the reassignment;
 * - no body declaration shadows a parameter (the reassignment would write
 *   the shadow), and every name the rewrite introduces is fresh;
 * - arguments that read other parameters are evaluated into temps before
 *   any parameter changes (simultaneous assignment);
 * - a function the program takes the address of (a coroutine body, a
 *   function value) is left alone.
 *
 * Kill switch: `set_accumulator_tre_enabled(false)`.
 */

let enabled = true;

export function set_accumulator_tre_enabled(on: boolean): void {
	enabled = on;
}

export function accumulator_tre_enabled(): boolean {
	return enabled;
}

const ACC = "_tre_acc";
const PARAM_PREFIX = "_tre_p";
const TEMP_PREFIX = "_tre_t";

/** Accumulating operators and their identities. */
const IDENTITY: Record<string, string> = { "+": "0", "*": "1", "|": "0", "^": "0" };

/** Operators a whitelisted expression may use (`??`, `!!`, `p!` and the
 *  like carry nullable/error semantics and are refused). */
const SAFE_OPS = new Set([
	"+",
	"-",
	"*",
	"/",
	"%",
	"<<",
	">>",
	"&",
	"|",
	"^",
	"==",
	"!=",
	">",
	">=",
	"<",
	"<=",
	"&&",
	"||",
	"!",
	"u-",
]);

/** Panic-free int operators for the commuted `f(args) op K` operand. */
const PURE_OPS = new Set(["+", "-", "*", "&", "|", "^"]);

const SCALAR_NAMES = new Set([...ALL_INT_TYPES, "bool", "char"]);

function plain(t: Type | undefined): boolean {
	return (
		!!t &&
		typeof t.name === "string" &&
		!t.storage_kind &&
		!t.is_ref &&
		!t.is_nullable &&
		!t.is_pointer &&
		!(t as { is_array?: boolean }).is_array &&
		!(t as { is_view?: boolean }).is_view &&
		!(t as { type_args?: unknown[] }).type_args?.length
	);
}

function is_scalar(t: Type | undefined): boolean {
	return plain(t) && SCALAR_NAMES.has(t!.name);
}

/** The accumulator types: 64-bit, wrapping. */
function is_acc_type(t: Type | undefined): boolean {
	return plain(t) && (t!.name === "int" || t!.name === "uint");
}

interface Scan {
	func: FunctionNode;
	params: Set<string>;
	declared: Set<string>;
}

function unwrap(n: BaseNode): BaseNode {
	while (n.node_type === "grouped") n = (n as unknown as { value: BaseNode }).value;
	return n;
}

function allocations_ok(n: BaseNode, s: Scan): boolean {
	for (const a of n.allocations ?? []) {
		if (a.node_type !== "declare" || !declare_ok(a as DeclarationNode, s)) return false;
	}
	return true;
}

function declare_ok(d: DeclarationNode, s: Scan): boolean {
	if (d.declaration !== "const" && d.declaration !== "var") return false;
	if (d.is_moved || !is_scalar(d.type) || !d.value) return false;
	if (typeof d.name !== "string" || d.name.startsWith("_tre_")) return false;
	if (s.params.has(d.name)) return false;
	s.declared.add(d.name);
	return allocations_ok(d, s) && expr_ok(d.value, s);
}

function call_ok(c: FunctionCallNode, s: Scan): boolean {
	const f = c.resolved_function;
	if (!f || f.is_generic || f.is_closure || f.is_foreign) return false;
	if (c.is_func_param || c.ref_param_indices?.length || c.move_param_indices?.length) return false;
	if (c.swap_params?.size || c.field_overrides?.length || c.variadic_param_name) return false;
	if (!is_scalar(f.return_type) || f.returns_result || f.return_type.is_ref) return false;
	if (f.params.length !== c.params.length) return false;
	for (const p of f.params) {
		if (p.is_ref || p.is_moved || p.is_variadic || p.is_self_param || !is_scalar(p.type)) {
			return false;
		}
	}
	return c.params.every((a) => expr_ok(a, s));
}

/**
 * A name the rewrite may read or write: a parameter, a local declared earlier
 * in the function, or a literal. Never a file-scope global: the rewrite moves
 * the commuted operand and the tail call's argument temps across the left
 * call's work, which is only order-safe for values no call can change.
 */
function local_name(name: string, s: Scan): boolean {
	if (s.params.has(name) || s.declared.has(name)) return true;
	if (is_int_literal(name)) return true;
	return name === "true" || name === "false" || name.startsWith("'");
}

function expr_ok(n: BaseNode | undefined, s: Scan): boolean {
	if (!n || n.is_moved || !allocations_ok(n, s)) return false;
	switch (n.node_type) {
		case "grouped":
			return expr_ok((n as unknown as { value: BaseNode }).value, s);
		case "value": {
			const v = n as ValueNode;
			if (typeof v.value !== "string" || v.is_struct_zero || v.qualifier) return false;
			if (v.value.startsWith("_tre_")) return false;
			if (!local_name(v.value, s)) return false;
			return is_scalar(v.type);
		}
		case "op": {
			const o = n as OperationNode;
			if (!SAFE_OPS.has(o.op) || o.operator_func || !is_scalar(o.type)) return false;
			if (o.left_value && !expr_ok(o.left_value, s)) return false;
			if (o.right_value && !expr_ok(o.right_value, s)) return false;
			return !!(o.left_value || o.right_value);
		}
		case "func_call":
			return call_ok(n as FunctionCallNode, s);
		default:
			return false;
	}
}

function stmts_ok(list: BaseNode[], s: Scan): boolean {
	for (const st of list) {
		switch (st.node_type) {
			case "declare":
				if (!declare_ok(st as DeclarationNode, s)) return false;
				break;
			case "assign": {
				const a = st as AssignmentNode;
				const left = a.left_value;
				if (a.swap || !allocations_ok(a, s) || left.node_type !== "value") return false;
				if (!is_scalar((left as ValueNode).type)) return false;
				const target = (left as ValueNode).value;
				if (typeof target !== "string" || !local_name(target, s)) return false;
				if (a.operator && !SAFE_OPS.has(a.operator)) return false;
				if (!expr_ok(a.right_value, s)) return false;
				break;
			}
			case "if": {
				const i = st as IfElseNode;
				if (!allocations_ok(i, s) || !expr_ok(i.condition, s)) return false;
				if (i.if_branch && !stmts_ok(i.if_branch.statements, s)) return false;
				if (i.else_branch && !stmts_ok(i.else_branch.statements, s)) return false;
				break;
			}
			case "return": {
				const r = st as ReturnNode;
				if (!r.value || r.unit_discard || r.nrvo_elided || r.from_inline) return false;
				if (!allocations_ok(r, s) || !expr_ok(r.value, s)) return false;
				break;
			}
			default:
				return false;
		}
	}
	return true;
}

function is_self_call(n: BaseNode, func: FunctionNode): n is FunctionCallNode {
	return n.node_type === "func_call" && (n as FunctionCallNode).resolved_function === func;
}

/** Pure, panic-free int expression over identifiers and literals. */
function pure_int(n: BaseNode): boolean {
	n = unwrap(n);
	if (n.allocations?.length) return false;
	if (n.node_type === "value") return is_acc_type((n as ValueNode).type);
	if (n.node_type === "op") {
		const o = n as OperationNode;
		return (
			PURE_OPS.has(o.op) &&
			!o.operator_func &&
			!!o.left_value &&
			!!o.right_value &&
			is_acc_type(o.type) &&
			pure_int(o.left_value) &&
			pure_int(o.right_value)
		);
	}
	return false;
}

function int_literal(n: BaseNode): boolean {
	const u = unwrap(n);
	return u.node_type === "value" && is_int_literal((u as ValueNode).value);
}

function type_name(n: BaseNode): string | undefined {
	return (unwrap(n) as unknown as { type?: Type }).type?.name;
}

interface TailShape {
	/** The operand folded into the accumulator (null: plain tail call). */
	left: BaseNode | null;
	op: string | null;
	call: FunctionCallNode;
}

function tail_shape(value: BaseNode, func: FunctionNode, ret_type: string): TailShape | null {
	const v = unwrap(value);
	if (is_self_call(v, func)) return { left: null, op: null, call: v };
	if (v.node_type !== "op") return null;
	const o = v as OperationNode;
	if (!(o.op in IDENTITY) || o.operator_func || !o.left_value || !o.right_value) return null;
	if (o.type?.name !== ret_type) return null;
	const right = unwrap(o.right_value);
	const left = unwrap(o.left_value);
	// The folded operand has the accumulator's own type (no widening).
	if (is_self_call(right, func) && type_name(o.left_value) === ret_type) {
		return { left: o.left_value, op: o.op, call: right };
	}
	if (
		is_self_call(left, func) &&
		pure_int(o.right_value) &&
		type_name(o.right_value) === ret_type
	) {
		return { left: o.right_value, op: o.op, call: left };
	}
	return null;
}

/** The accumulating operator: the first matching return's. */
function find_op(list: BaseNode[], func: FunctionNode, ret_type: string): string | null {
	for (const st of list) {
		if (st.node_type === "return") {
			const t = tail_shape((st as ReturnNode).value!, func, ret_type);
			if (t?.op) return t.op;
		} else if (st.node_type === "if") {
			const i = st as IfElseNode;
			const a = i.if_branch ? find_op(i.if_branch.statements, func, ret_type) : null;
			if (a) return a;
			const b = i.else_branch ? find_op(i.else_branch.statements, func, ret_type) : null;
			if (b) return b;
		}
	}
	return null;
}

function shallow<T extends BaseNode>(n: T): T {
	return Object.assign(Object.create(Object.getPrototypeOf(n)), n) as T;
}

interface Rewrite {
	func: FunctionNode;
	op: string;
	acc_type: Type;
	params: ParameterNode[];
	temp: number;
	failed: boolean;
	/** Returns that leave the loop (`return _tre_acc op R`). */
	exits: number;
}

function acc_value(rw: Rewrite): ValueNode {
	return new ValueNode(0, ACC, rw.acc_type);
}

function assign(start: number, name: string, type: Type, value: BaseNode): AssignmentNode {
	const a = new AssignmentNode(start, new ValueNode(start, name, type), value);
	a.has_live_borrow = false;
	return a;
}

function declare(
	start: number,
	kind: "const" | "var",
	name: string,
	type: Type,
	value: BaseNode,
): DeclarationNode {
	const d = new DeclarationNode(start, "private", kind, name, type, value);
	d.is_readonly = false;
	d.is_view_keyword = false;
	d.is_ref_binding = false;
	return d;
}

/** Reads of `name` in a whitelisted expression tree (and the allocations
 *  hanging off it). */
function count_reads(n: BaseNode | undefined, name: string): number {
	if (!n) return 0;
	let k = 0;
	for (const a of n.allocations ?? []) k += count_reads((a as DeclarationNode).value, name);
	switch (n.node_type) {
		case "grouped":
			return k + count_reads((n as unknown as { value: BaseNode }).value, name);
		case "value":
			return k + ((n as ValueNode).value === name ? 1 : 0);
		case "op": {
			const o = n as OperationNode;
			return k + count_reads(o.left_value, name) + count_reads(o.right_value, name);
		}
		case "func_call":
			for (const a of (n as FunctionCallNode).params) k += count_reads(a, name);
			return k;
		case "return":
			return k + count_reads((n as ReturnNode).value ?? undefined, name);
		default:
			return k;
	}
}

/**
 * Hoisted temps of the tail call's arguments (`const _param_1 = n - 2`,
 * one of the return's own allocations) whose value is a pure, panic-free
 * int expression and which nothing else reads. The parameter assignment
 * takes the expression itself, after the accumulator update, so the temp
 * is not held across the left call. Its leaves are locals and parameters,
 * which that call cannot write (every argument is by value), and literals.
 */
function sinkable_temps(r: ReturnNode, t: TailShape): Map<DeclarationNode, BaseNode> {
	const out = new Map<DeclarationNode, BaseNode>();
	const own = (r.allocations ?? []) as DeclarationNode[];
	for (const arg of t.call.params) {
		const u = unwrap(arg);
		if (u.node_type !== "value") continue;
		const name = (u as ValueNode).value;
		const decl = own.find((d) => d.node_type === "declare" && d.name === name);
		if (!decl?.value || decl.declaration !== "const" || !pure_int(decl.value)) continue;
		if (type_name(decl.value) !== decl.type.name) continue;
		if (count_reads(r, name) !== 1) continue;
		out.set(decl, decl.value);
	}
	// A sunk value reading another sunk temp would read it after it was
	// dropped: sink nothing then.
	const names = [...out.keys()].map((d) => d.name);
	for (const value of out.values()) {
		if (names.some((name) => count_reads(value, name) > 0)) return new Map();
	}
	return out;
}

/** The statements replacing a tail return (null: refuse the function). */
function rewrite_tail(r: ReturnNode, t: TailShape, rw: Rewrite, last: boolean): BaseNode[] | null {
	const out: BaseNode[] = [];
	// Every allocation the return carried (its own and its children's, in
	// emission order) runs first, as it did before the return's value —
	// except a tail argument's pure temp, sunk below.
	const sunk = sinkable_temps(r, t);
	const allocations = collect_allocations(r).filter((a) => !sunk.has(a as DeclarationNode));
	if (t.left) {
		const sum = new OperationNode(r.start, t.op as Operator, acc_value(rw), t.left, rw.acc_type);
		const a = assign(r.start, ACC, rw.acc_type, sum);
		out.push(a);
	}
	const args = t.call.params;
	if (args.length !== rw.params.length) return null;
	// Hoisted temps are read only inside the statement that carries them
	// (the accumulator update, which holds every allocation): a parameter
	// assignment reading one would be a second statement's read, a shape
	// the checker never produces. Such a function is refused.
	const hoisted = allocations
		.filter((a) => a.node_type === "declare")
		.map((a) => (a as DeclarationNode).name);
	const changes: { param: ParameterNode; arg: BaseNode }[] = [];
	for (let i = 0; i < args.length; i++) {
		let arg = args[i];
		const p = rw.params[i];
		for (const [decl, value] of sunk) {
			const u = unwrap(arg);
			if (u.node_type === "value" && (u as ValueNode).value === decl.name) arg = value;
		}
		const u = unwrap(arg);
		if (u.node_type === "value" && (u as ValueNode).value === p.name) continue;
		if (!is_scalar((arg as ValueNode).type) || (arg as ValueNode).type.name !== p.type.name) {
			return null;
		}
		if (hoisted.some((name) => count_reads(arg, name) > 0)) return null;
		changes.push({ param: p, arg });
	}
	// `return f(n)`: an endless loop where the original overflowed its stack.
	if (!t.left && changes.length === 0) return null;
	const names = new Set(rw.params.map((p) => p.name));
	const stable = (n: BaseNode): boolean => {
		const u = unwrap(n);
		if (u.node_type !== "value") return false;
		const v = (u as ValueNode).value;
		return is_int_literal(v) || v === "true" || v === "false" || !names.has(v);
	};
	const assigns: BaseNode[] = [];
	for (const c of changes) {
		let value = c.arg;
		if (changes.length > 1 && !stable(c.arg)) {
			// Simultaneous assignment: evaluate every argument before any
			// parameter changes.
			const name = `${TEMP_PREFIX}${rw.temp++}`;
			out.push(declare(r.start, "const", name, c.param.type, c.arg));
			value = new ValueNode(r.start, name, c.param.type);
		}
		assigns.push(assign(r.start, c.param.name, c.param.type, value));
	}
	out.push(...assigns);
	if (allocations.length) out[0].allocations = [...(out[0].allocations ?? []), ...allocations];
	if (!last) out.push(new ContinueNode(r.start));
	return out;
}

function rewrite_list(list: BaseNode[], rw: Rewrite, top: boolean): BaseNode[] {
	const out: BaseNode[] = [];
	for (let i = 0; i < list.length; i++) {
		const st = list[i];
		const last = top && i === list.length - 1;
		if (st.node_type === "return") {
			const r = st as ReturnNode;
			const t = tail_shape(r.value!, rw.func, rw.acc_type.name);
			if (t && (t.op === null || t.op === rw.op)) {
				const repl = rewrite_tail(r, t, rw, last);
				if (!repl) {
					rw.failed = true;
					return list;
				}
				out.push(...repl);
				continue;
			}
			if (type_name(r.value!) !== rw.acc_type.name && !int_literal(r.value!)) {
				rw.failed = true;
				return list;
			}
			rw.exits++;
			const nr = shallow(r);
			nr.value = new OperationNode(
				r.start,
				rw.op as Operator,
				acc_value(rw),
				r.value!,
				rw.acc_type,
			);
			out.push(nr);
			continue;
		}
		if (st.node_type === "if") {
			const old = st as IfElseNode;
			const ni = shallow(old);
			if (old.if_branch) {
				const b = shallow(old.if_branch);
				b.statements = rewrite_list(old.if_branch.statements, rw, false);
				ni.if_branch = b;
			}
			if (old.else_branch) {
				const b = shallow(old.else_branch);
				b.statements = rewrite_list(old.else_branch.statements, rw, false);
				ni.else_branch = b;
			}
			out.push(ni);
			continue;
		}
		out.push(st);
	}
	return out;
}

/**
 * The rewritten function, or null when `func` is not a candidate (the
 * caller builds the original).
 */
export function accumulator_tre(func: FunctionNode): FunctionNode | null {
	if (!enabled) return null;
	if (!func.has_body || func.is_generic || func.is_foreign || func.is_closure) return null;
	if (func.captures?.length || func.is_inline || func.returns_result || func.returns_move) {
		return null;
	}
	if (func.returns_borrow || func.address_escaped || func.method_template) return null;
	if (!is_acc_type(func.return_type) || func.params.length === 0) return null;
	for (const p of func.params) {
		if (p.is_self_param || p.is_ref || p.is_moved || p.is_variadic || p.default_value) {
			return null;
		}
		if (p.is_comptime_type || !is_scalar(p.type) || p.name.startsWith("_tre_")) return null;
	}
	const scan: Scan = {
		func,
		params: new Set(func.params.map((p) => p.name)),
		declared: new Set(),
	};
	if (!stmts_ok(func.statements, scan)) return null;
	const op = find_op(func.statements, func, func.return_type.name);
	if (!op) return null;

	const acc_type = new Type(func.return_type.name, func.return_type.is_static);
	const rw: Rewrite = { func, op, acc_type, params: func.params, temp: 0, failed: false, exits: 0 };
	const body = rewrite_list(func.statements, rw, true);
	// Every return recursing again (`dive(n + 1) + 1`, no base case): the
	// loop would spin forever where the recursion overflows its stack.
	if (rw.failed || rw.exits === 0) return null;

	const start = func.statements[0]?.start ?? 0;
	const params: ParameterNode[] = [];
	const prologue: BaseNode[] = [];
	func.params.forEach((p, i) => {
		const np = shallow(p);
		np.name = `${PARAM_PREFIX}${i}`;
		params.push(np);
		const t = new Type(p.type.name, p.type.is_static);
		prologue.push(declare(start, "var", p.name, t, new ValueNode(start, np.name, t)));
	});
	prologue.push(declare(start, "var", ACC, acc_type, new ValueNode(start, IDENTITY[op], acc_type)));
	const loop = new WhileLoopNode(start, new ValueNode(start, "true", new Type("bool", true)), body);

	const out = shallow(func);
	out.params = params;
	out.statements = [...prologue, loop];
	return out;
}
