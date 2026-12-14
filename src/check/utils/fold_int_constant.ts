import { is_int_type, is_unsigned_int_type, type_bits } from "../../built_in_types.ts";
import { parse_int_literal_bigint } from "../../int_literal.ts";
import BaseNode from "../../nodes/BaseNode.ts";
import GroupedNode from "../../nodes/GroupedNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { can_coerce_type } from "./check_type_and_value_match.ts";
import type_from_value_node from "./type_from_value_node.ts";
import value_from_value_node from "./value_from_value_node.ts";

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/**
 * The exact value of an integer constant expression, or undefined.
 *
 * A constant is an integer literal, or an expression built only from integer
 * literals, parentheses, unary `-` and the binary arithmetic and bitwise
 * operators (`4294967295 - 1000`, `1 << 40`, `-(1 << 3)`). With `status`, a
 * reference to a `const` local initialized from a constant counts too (see
 * StackValue.const_int).
 *
 * Constants convert implicitly to any integer type their value fits in (SPEC,
 * Type Coercion), which is why the fold must agree with what the program
 * computes at run time. The expression runs in 64-bit two's complement, and
 * the fold is exact: every value, intermediate or final, must lie in
 * `int`'s range or uint64's upper half, where the exact value and the run-time
 * bits agree for `+`, `-`, `*`, `<<`, the bitwise operators and negation.
 * `/`, `%` and `>>` read their operands as signed `int`s, so theirs must lie
 * in `int`'s range. A shift count must be 0–63, and a division by zero is not
 * a constant.
 */
export default function fold_int_constant(
	node: BaseNode | undefined,
	status?: CheckStatus,
): bigint | undefined {
	const value = fold(node, status);
	return value === undefined || value < INT64_MIN || value >= 2n ** 64n ? undefined : value;
}

/** Whether `node` is a constant expression with at least one operator, or a
 *  reference to a constant `const` (a bare literal already converts through
 *  the literal path). */
export function is_folded_constant_expression(node: BaseNode, status?: CheckStatus): boolean {
	let inner = node;
	while (inner.node_type === "grouped") inner = (inner as GroupedNode).value;
	if (inner.node_type === "value") {
		const literal = parse_int_literal_bigint((inner as ValueNode).value);
		return literal === null && fold_int_constant(inner, status) !== undefined;
	}
	return inner.node_type === "op" && fold_int_constant(inner, status) !== undefined;
}

/**
 * The value string a coercion check sees for `node` against `target`: into
 * an integer type, a folded constant expression's decimal value (so it
 * range-checks like a literal); otherwise the node's own value string.
 *
 * The constant rule only adds conversions: a constant that does not fit the
 * target still converts wherever its type would (`3037000500 * 3037000500`
 * into an `int64` wraps like the `int` it is), and is an out-of-range error
 * only where the type rule refuses too.
 */
export function coercion_value(node: BaseNode, status: CheckStatus, target: Type): string {
	const value_type = type_from_value_node(node, status);
	if (
		!target.is_array &&
		!target.is_ref &&
		is_int_type(target.name) &&
		is_int_type(value_type.name) &&
		is_folded_constant_expression(node, status)
	) {
		const value = fold_int_constant(node, status)!;
		if (fits_int_type(value, target.name) || !can_coerce_type(target.name, value_type.name)) {
			return value.toString();
		}
	}
	return value_from_value_node(node);
}

/** Whether `value` lies in the range of the integer type `name`. */
export function fits_int_type(value: bigint, name: string): boolean {
	if (!is_int_type(name)) return false;
	const bits = BigInt(type_bits(name));
	return is_unsigned_int_type(name)
		? value >= 0n && value < 2n ** bits
		: value >= -(2n ** (bits - 1n)) && value < 2n ** (bits - 1n);
}

function in_int_range(value: bigint | undefined): bigint | undefined {
	return value !== undefined && value >= INT64_MIN && value <= INT64_MAX ? value : undefined;
}

/** A value whose run-time bits the exact value names (`int` or uint64). */
function in_64_bits(value: bigint | undefined): bigint | undefined {
	return value !== undefined && value >= INT64_MIN && value < 2n ** 64n ? value : undefined;
}

function fold(node: BaseNode | undefined, status: CheckStatus | undefined): bigint | undefined {
	if (!node) return undefined;
	switch (node.node_type) {
		case "grouped":
			return fold((node as GroupedNode).value, status);
		case "value": {
			const vn = node as ValueNode;
			if (vn.type?.is_array || vn.type?.is_nullable) return undefined;
			const literal = parse_int_literal_bigint(vn.value);
			if (literal !== null) return in_64_bits(literal);
			if (!status) return undefined;
			const decl = status.values.findLast((v) => v.name === vn.value);
			return decl?.declaration === "const" ? decl.const_int : undefined;
		}
		case "op": {
			const op = node as OperationNode;
			if (op.op === "u-") {
				const inner = fold(op.left_value, status);
				return inner === undefined ? undefined : in_64_bits(-inner);
			}
			const left = fold(op.left_value, status);
			if (left === undefined) return undefined;
			const right = fold(op.right_value, status);
			if (right === undefined) return undefined;
			switch (op.op) {
				case "+":
					return in_64_bits(left + right);
				case "-":
					return in_64_bits(left - right);
				case "*":
					return in_64_bits(left * right);
				case "/":
				case "%": {
					// Signed division, truncating toward zero as the backends do.
					const a = in_int_range(left);
					const b = in_int_range(right);
					if (a === undefined || b === undefined || b === 0n) return undefined;
					return in_64_bits(op.op === "/" ? a / b : a % b);
				}
				case "<<":
					return right < 0n || right > 63n ? undefined : in_64_bits(left << right);
				case ">>": {
					// An arithmetic shift: the operands are signed `int`s.
					const a = in_int_range(left);
					return a === undefined || right < 0n || right > 63n ? undefined : a >> right;
				}
				case "&":
					return in_64_bits(left & right);
				case "|":
					return in_64_bits(left | right);
				case "^":
					return in_64_bits(left ^ right);
			}
			return undefined;
		}
	}
	return undefined;
}
