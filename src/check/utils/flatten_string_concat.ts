import type BaseNode from "../../nodes/BaseNode.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import { set_resolved_function } from "../../nodes/set_resolved_function.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { arg_makes_call } from "./interp_arg_kinds.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * `a + ":" + b + "!"` parses as `((a + ":") + b) + "!"`, and each `+` makes
 * a new string and frees the one before it: n pieces cost n - 1 allocations,
 * and the first pieces are copied again at every step. Once the checker has
 * accepted a string `+` whose left side is already a concat, the chain is
 * rewritten in place into one `_string_interpolate_N` call with a pattern of
 * N `%s`s, which sizes the result from the pieces' lengths and copies each
 * piece once.
 *
 * Pieces that name a string (a variable, a field, a literal, a borrowed
 * `.to_string()`) are passed as they are and read when the call runs. Any
 * other piece makes a new string, so it is bound to a `_param_N` temp first,
 * which the scope exit frees, as for an ordinary call argument. Temps run
 * before the call, so a chain stays a chain only while no named piece comes
 * before a piece that makes a call: `s + f(ref s)` must read `s` before `f`
 * runs.
 */
export default function flatten_string_concat(op: OperationNode, status: CheckStatus): void {
	const left = op.left_value;
	let pieces: Piece[];
	if (is_concat_call(left)) {
		// Literals folded into its pattern hold no `%`, so splitting the
		// pattern on `%s` gives them back between the parameters.
		const call = left as FunctionCallNode;
		const segments = (call.params[0] as ValueNode).value.slice(1, -1).split("%s");
		pieces = [];
		for (let i = 0; i < segments.length; i++) {
			if (segments[i]) {
				const literal = new ValueNode(call.start, `"${segments[i]}"`, new Type("string", true));
				pieces.push({ node: literal, done: true });
			}
			if (i + 1 < segments.length) pieces.push({ node: call.params[i + 1], done: true });
		}
	} else if (is_string_concat(left)) {
		const inner = left as OperationNode;
		pieces = [
			{ node: inner.left_value, done: false },
			{ node: inner.right_value, done: false },
		];
	} else {
		return;
	}
	pieces.push({ node: op.right_value, done: false });

	// Every piece must be a plain string (the helper takes fat pairs).
	for (const piece of pieces) {
		const t = type_from_value_node(piece.node, status);
		if (t.name !== "string" || t.is_array || t.is_ref || t.is_view || t.is_nullable) return;
		if (t.is_pointer || t.is_nullable_array) return;
	}
	// A chain of literals folds elsewhere (comptime string `+`).
	if (pieces.every((piece) => is_string_literal(piece.node))) return;

	const kinds = pieces.map((piece) => piece_kind(piece, status));
	const last_call = kinds.lastIndexOf("call");
	for (let i = 0; i < last_call; i++) {
		if (kinds[i] === "named") return;
	}

	// A literal piece joins the pattern (`"%s:%s!"`) unless it holds a `%`,
	// which the helper would read as a slot.
	let pattern_text = "";
	const params: BaseNode[] = [];
	for (let i = 0; i < pieces.length; i++) {
		const { node, done } = pieces[i];
		if (kinds[i] === "literal" && PATTERN_SAFE_LITERAL.test((node as ValueNode).value)) {
			pattern_text += (node as ValueNode).value.slice(1, -1);
			continue;
		}
		pattern_text += "%s";
		if (done || (kinds[i] !== "call" && kinds[i] !== "fresh")) {
			params.push(node);
			continue;
		}
		const type = type_from_value_node(node, status);
		const temp_type = new Type("string");
		temp_type.type_args = type.type_args;
		const name = `_param_${status.var_name_counter.value++}`;
		status.allocations.push(
			new DeclarationNode(node.start, "private", "const", name, temp_type, node),
		);
		params.push(new ValueNode(node.start, name, temp_type));
	}

	const count = params.length;
	const call_name = `_string_interpolate_${count}`;
	const pattern = new ValueNode(0, `"${pattern_text}"`, new Type("string", true));
	const call = new FunctionCallNode(op.start, call_name, op.type, [pattern, ...params]);
	call.concat_chain = true;
	set_resolved_function(
		call,
		new FunctionNode(0, "pub", call_name, op.type, [
			new ParameterNode(0, "pattern"),
			...Array.from({ length: count }, (_, i) => new ParameterNode(0, `arg${i + 1}`)),
		]),
	);

	// Turn the operation node into the call in place: its parent holds it.
	const resolved = call.resolved_function;
	for (const key of Object.keys(op)) delete (op as unknown as Record<string, unknown>)[key];
	Object.assign(op, call);
	Object.setPrototypeOf(op, Object.getPrototypeOf(call));
	set_resolved_function(op as unknown as FunctionCallNode, resolved);
}

/** A plain one-line literal with no `%` and no interpolation. */
const PATTERN_SAFE_LITERAL = /^"(?:[^"\\%\n]|\\[^{])*"$/;

interface Piece {
	node: BaseNode;
	/** Already a parameter of a flattened chain: passed as it is. */
	done: boolean;
}

/** literal: static bytes; named: read when the call runs; call: makes a
 *  call (bound to a temp first); fresh: makes a new string without a call
 *  (bound to a temp). */
type PieceKind = "literal" | "named" | "call" | "fresh";

function piece_kind(piece: Piece, status: CheckStatus): PieceKind {
	const node = piece.node;
	if (piece.done) {
		// A temp of an earlier link already ran; a named piece still reads late.
		if (is_string_literal(node)) return "literal";
		if (node.node_type === "value" && (node as ValueNode).value.startsWith("_param_")) {
			return "fresh";
		}
		return "named";
	}
	if (is_string_literal(node)) return "literal";
	if (is_named_string(node)) return "named";
	return arg_makes_call(node, status) ? "call" : "fresh";
}

function is_named_string(node: BaseNode): boolean {
	if (node.node_type === "value") return true;
	if (node.node_type !== "access") return false;
	const access = (node as unknown as { access: BaseNode; target: BaseNode }).access;
	const target = (node as unknown as { access: BaseNode; target: BaseNode }).target;
	if (access.node_type === "access_func") {
		// A borrowed `x.to_string()` passes x's bytes.
		return !!(access as unknown as { borrow_to_string?: boolean }).borrow_to_string;
	}
	return access.node_type === "access_field" && is_named_string(target);
}

function is_string_literal(node: BaseNode): boolean {
	return node.node_type === "value" && (node as ValueNode).value.startsWith('"');
}

function is_string_concat(node: BaseNode): boolean {
	if (node.node_type !== "op") return false;
	const op = node as OperationNode;
	return op.op === "+" && op.type?.name === "string" && op.operator_func?.struct_name === "string";
}

function is_concat_call(node: BaseNode): boolean {
	return node.node_type === "func_call" && !!(node as FunctionCallNode).concat_chain;
}
