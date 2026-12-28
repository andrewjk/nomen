import add_error from "../add_error.ts";
import {
	call_returns_borrow,
	collect_expression_branch_values,
} from "../build_common/string_return_analysis.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type ReturnNode from "../nodes/ReturnNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import type CheckStatus from "./CheckStatus.ts";
import type QuickFix from "./utils/QuickFix.ts";
import { wrapped_type_arg } from "./utils/wrapped_args.ts";

/**
 * Which values a function can LEND (hand back without the caller owning
 * them): literals, its non-`mv` parameters (including `self`), field and
 * element reads rooted at those, `ref out` calls on them, and locals bound
 * to any of these. Anything else is a new value the function owns.
 */
class Lender {
	private params = new Set<string>();
	private locals = new Set<string>();

	constructor(func: FunctionNode) {
		for (const p of func.params) {
			if (p.name && !p.is_moved) this.params.add(p.name);
		}
		this.scan(func.statements ?? []);
	}

	/** Bind the locals initialized from (and only reassigned to) lendable values. */
	private scan(statements: BaseNode[]) {
		const visit = (node: BaseNode | undefined | null) => {
			if (!node || node.node_type === "func" || node.node_type === "raw") return;
			if (node.node_type === "declare") {
				const decl = node as DeclarationNode;
				if (decl.declaration !== "mv" && decl.value && this.lendable(decl.value)) {
					this.locals.add(decl.name);
				}
			} else if (node.node_type === "assign") {
				const assign = node as AssignmentNode;
				const lhs = assign.left_value;
				if (lhs?.node_type === "value") {
					const name = (lhs as ValueNode).value;
					if (assign.operator || !this.lendable(assign.right_value)) this.locals.delete(name);
				}
			}
			for (const child of child_nodes(node)) visit(child);
		};
		for (const stmt of statements) visit(stmt);
	}

	lendable(node: BaseNode | undefined | null): boolean {
		if (!node) return false;
		// A scalar owns nothing: its copy is the value.
		if (is_scalar((node as { type?: Type }).type)) return true;
		if (node.node_type === "access" && is_scalar((node as AccessNode).access.type)) return true;
		switch (node.node_type) {
			case "value": {
				const v = (node as ValueNode).value;
				if (is_literal(v)) return true;
				return this.params.has(v) || this.locals.has(v);
			}
			case "grouped":
				return this.lendable((node as unknown as { value: BaseNode }).value);
			case "index":
				return this.lendable((node as unknown as { target: BaseNode }).target);
			case "access": {
				const access = node as AccessNode;
				if (access.access.node_type === "access_field") return this.lendable(access.target);
				if (access.access.node_type === "access_func") {
					return (
						call_returns_borrow(access) &&
						this.lendable(access.target) &&
						this.args_lendable(access.access)
					);
				}
				return false;
			}
			case "func_call":
				return call_returns_borrow(node) && this.args_lendable(node);
			case "if":
			case "match":
			case "switch": {
				const values = collect_expression_branch_values(node);
				return values.length > 0 && values.every((v) => this.lendable(v));
			}
			default:
				return false;
		}
	}

	/**
	 * A `ref out` call may lend any of its arguments (`at_or` lends its
	 * fallback), so its result is only as lendable as every argument: a
	 * temporary argument dies with this function's frame.
	 */
	/** A `ref out` call on lendable storage whose only fault is a temporary argument. */
	lends_temporary_argument(node: BaseNode): boolean {
		if (!call_returns_borrow(node)) return false;
		if (node.node_type === "func_call") return !this.args_lendable(node);
		if (node.node_type !== "access") return false;
		const access = node as AccessNode;
		return this.lendable(access.target) && !this.args_lendable(access.access);
	}

	private args_lendable(call: BaseNode): boolean {
		const params = (call as { params?: BaseNode[] }).params ?? [];
		return params.every((p) => this.lendable(p));
	}
}

function is_literal(v: string): boolean {
	return (
		v.startsWith('"') ||
		v.startsWith("'") ||
		/^[+-]?\d/.test(v) ||
		v === "null" ||
		v === "true" ||
		v === "false"
	);
}

/** The values of the function's own `return` statements (not nested functions'). */
function return_values(func: FunctionNode): BaseNode[] {
	const out: BaseNode[] = [];
	const visit = (node: BaseNode | undefined | null) => {
		if (!node || node.node_type === "func" || node.node_type === "raw") return;
		if (node.node_type === "return") {
			const value = (node as ReturnNode).value;
			if (value) out.push(value);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const stmt of func.statements ?? []) visit(stmt);
	return out;
}

/** The types whose ownership doesn't matter: a copy of one is the value. */
const SCALARS = new Set([
	"bool",
	"char",
	"int",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
	"float",
	"float32",
	"float64",
	"byte",
]);

function is_scalar(type: Type | undefined): boolean {
	return !!type?.name && SCALARS.has(type.name) && !type.is_array && !type.is_pointer;
}

function type_text(type: Type): string {
	const args = type.type_args?.length ? `<${type.type_args.map(type_text).join(", ")}>` : "";
	return `${type.name}${args}${type.is_nullable ? "?" : ""}`;
}

/**
 * The `ref out T` contract (SPEC, "Borrowed Returns"): a function that lends
 * its result may only return what it can lend — storage reached from `self`
 * or a parameter, a `ref out` call on it, or a literal. A new value (a
 * concatenation, a constructor, a plain call's result, an owned local)
 * would have no owner once the caller drops the borrow.
 */
export default function check_return_ownership(func: FunctionNode, status: CheckStatus) {
	if (!func.returns_borrow || !func.has_body || func.is_foreign) return;
	const lender = new Lender(func);
	for (const value of return_values(func)) {
		if (lender.lendable(value)) continue;
		const type = func.return_type ? type_text(func.return_type) : "T";
		const message = lender.lends_temporary_argument(value)
			? `'${func.name}' is declared 'ref out' but may lend a temporary argument here, which is freed when '${func.name}' returns --> pass a field or parameter, or declare 'out ${type}' to hand over a copy`
			: `'${func.name}' is declared 'ref out' but returns a new value here, which nothing would free --> return a borrow of 'self' or a parameter, or declare 'out ${type}' to hand the value over`;
		add_error(
			status,
			"ref_out_returns_unowned",
			message,
			value.start,
			drop_ref_quick_fix(func, type),
		);
	}
}

function drop_ref_quick_fix(func: FunctionNode, type: string): QuickFix | undefined {
	if (func.return_slot_start === undefined || func.out_start === undefined) return undefined;
	return {
		title: `Declare \`out ${type}\``,
		changes_signature: true,
		replace_start: func.return_slot_start,
		replace_end: func.out_start,
		replace_text: "",
	};
}

/**
 * A function that forwards a `ref out` borrow (`return self.items.at(i)`)
 * through a plain `out T` hands its caller a COPY of the element. That is
 * safe, but an accessor almost always means to lend it: the warning (with a
 * quick fix adding `ref`) catches the forgotten marker. Only for types whose
 * ownership matters (a scalar's copy is the value).
 */
export function missing_ref_out_warning(
	func: FunctionNode,
): { message: string; start: number; quick_fix?: QuickFix } | undefined {
	if (func.returns_borrow || func.returns_move || !func.has_body || func.is_foreign) return;
	const type = func.return_type;
	if (!type?.name || SCALARS.has(type.name) || type.is_view || type.is_pointer) return;
	if (func.name.startsWith("#") || SCALARS.has(wrapped_type_arg(type.name)?.name ?? "")) return;
	const values = return_values(func);
	if (values.length === 0) return;
	const lender = new Lender(func);
	if (!values.every((v) => lender.lendable(v))) return;
	const forwarded = values.find((v) => call_returns_borrow(v));
	if (!forwarded) return;
	const shown = type_text(type);
	const quick_fix: QuickFix | undefined =
		func.out_start !== undefined
			? {
					title: `Declare \`ref out ${shown}\``,
					changes_signature: true,
					insert_offset: func.out_start,
					insert_text: "ref ",
				}
			: undefined;
	return {
		message: `'${func.name}' returns a borrowed element as a copy --> declare 'ref out ${shown}' to lend it instead`,
		start: forwarded.start,
		quick_fix,
	};
}
