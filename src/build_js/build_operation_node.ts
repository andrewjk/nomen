import { structs_named } from "../build_common/structs_named.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import { expr } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { is_native_library_type, library_method, library_method_call } from "./library_queue.ts";
import { user_call_label } from "./names.ts";
import { kind_of, stamped_type, wrap_int_expression } from "./types.ts";

/** Emit a JS expression for a Nomen operator node. Ints are bigints and
 *  floats are numbers, so the same JS operator serves both; the one special
 *  case is string repetition (`"x" * n` → `.repeat(n)`). */
export default function build_operation_node(node: OperationNode, status: BuildStatus): string {
	const op = node.op;
	if (op === "u-") return `(-${expr(node.left_value, status)})`;
	// The operand is `right_value`, the side the checker stamps: a method of a generic
	// instance is a clone, whose two sides are separate nodes.
	if (op === "!") return `(!${expr(node.right_value ?? node.left_value, status)})`;
	// ERRORS_PLAN: postfix `!` propagation returns early from inside an
	// expression: the fail case throws `__NomenReturn` (the non-local return
	// the IIFE paths use), which the enclosing function's body wrapper turns
	// into its return value; the ok case yields the payload.
	if (op === "p!") return build_propagate(node, status);

	let left = expr(node.left_value, status);
	let right = expr(node.right_value, status);
	const result_kind = kind_of(node);
	const left_kind = kind_of(node.left_value);
	const right_kind = kind_of(node.right_value);
	const arithmetic = ["+", "-", "*", "/", "%", "<<", ">>", "&", "|", "^"].includes(op);

	// `result !! fallback` (ERRORS_PLAN): enum values are plain objects
	// (`{ $tag, <param>: value, … }`), so the coalesce is a tag test. The
	// left expression is evaluated once via an IIFE-local (JS evaluates
	// Built in place, where the operator already runs it only when needed.
	if (node.null_array_fallback) return expr(node.right_value, status);
	// `??` operands lazily; `!!` mirrors the native backends' single
	// evaluation discipline).
	if (op === "!!") {
		const field = node.coalesce_ok_field || "value";
		// The lowered `!! return` unwrap: the ok case is proven.
		if (node.unchecked_ok) return `(${left}).${field}`;
		return `((__rco => __rco.$tag === 0 ? __rco.${field} : ${right})(${left}))`;
	}

	// Char operands in an int operation are byte values in Nomen (C promotes
	// a char to int); JS chars are one-character strings.
	if (arithmetic && result_kind === "int") {
		if (left_kind === "char") left = `BigInt(${left}.charCodeAt(0))`;
		if (right_kind === "char") right = `BigInt(${right}.charCodeAt(0))`;
	}
	if (arithmetic && result_kind === "char") {
		const l = left_kind === "char" ? `BigInt(${left}.charCodeAt(0))` : left;
		const r = right_kind === "char" ? `BigInt(${right}.charCodeAt(0))` : right;
		return `__char_from_code((${l} ${op} ${r}) & 255n)`;
	}

	if (op === "*" && kind_of(node.left_value) === "string") {
		return `(${left}.repeat(Math.max(0, Number(${right}))))`;
	}

	// Array concatenation (`[1, 2] + [3, 4]`) — JS `+` would stringify.
	if (op === "+" && kind_of(node.left_value) === "array") {
		return `(${left}.concat(${right}))`;
	}

	// A user struct operator (`Equatable`'s `eq`, `String`'s `add`, …): the
	// checker resolved the method; call it. Library types the runtime models
	// itself (string) keep the native lowering.
	if (node.operator_func && !node.operator_func.deferred) {
		const { struct_name, func_name, invert, mangled_name } = node.operator_func;
		const struct = structs_named(status.structs, struct_name).at(0);
		if (struct) {
			const call = `${user_call_label(struct, struct_name, func_name, mangled_name)}(${left}, ${right})`;
			return invert ? `(!${call})` : `(${call})`;
		}
		const library_struct = status.library_structs.find(
			(s) => s.name === struct_name && !is_native_library_type(s.name),
		);
		const func =
			library_struct && library_method(library_struct, func_name, 1, false, mangled_name);
		if (library_struct && func) {
			const call = library_method_call(library_struct, func, undefined, [left, right], status);
			return invert ? `(!${call})` : call;
		}
	}

	// Enum values are objects: `==` compares tag + payload, not identity.
	if ((op === "==" || op === "!=") && is_enum(node.left_value, status)) {
		const compare = `__enum_eq(${left}, ${right})`;
		return op === "==" ? compare : `(!${compare})`;
	}

	// Value equality on the JS representations is exact (bigint vs bigint,
	// string vs string); use the strict forms so a null check can't be
	// satisfied by undefined.
	if (op === "==") return `(${left} === ${right})`;
	if (op === "!=") return `(${left} !== ${right})`;

	// A shift count is taken modulo 64, as the native backends take it (a
	// bigint shift by 70 or by a negative count would not wrap).
	if ((op === "<<" || op === ">>") && result_kind === "int") right = `(${right} & 63n)`;
	const result = `(${left} ${op} ${right})`;
	if (arithmetic && result_kind === "int") {
		return wrap_int_expression(result, stamped_type(node)?.name);
	}
	return result;
}

function is_enum(node: Parameters<typeof kind_of>[0], status: BuildStatus): boolean {
	const type = stamped_type(node);
	if (!type?.name) return false;
	return status.enums.some((e) => e.name === type.name);
}

/** `expr!`: the ok payload, or an early return of the failure. `Result` and
 *  `UnitResult` both keep `fail` at tag 1 with field `err`, so a plain
 *  propagation returns the operand itself; a composed set wraps the error
 *  in its member's origin case, then in the enclosing result's `fail`. */
function build_propagate(node: OperationNode, status: BuildStatus): string {
	const left = expr(node.left_value, status);
	const ok_field = node.coalesce_ok_field || "value";
	const fail_field = node.propagate_fail_field || "err";
	status.nonlocal_return_used = true;
	let failure = "__rp";
	const into = node.propagate_into;
	if (into) {
		const inner = status.enums.find((e) => e.name === into.mono);
		const outer = status.enums.find((e) => e.name === into.outer_mono);
		const inner_tag = inner?.cases.findIndex((c) => c.name === into.case) ?? -1;
		const outer_tag = outer?.cases.findIndex((c) => c.name === "fail") ?? 1;
		failure = `({ $tag: ${outer_tag}, ${into.outer_field}: ({ $tag: ${inner_tag}, ${into.field}: __rp.${fail_field} }) })`;
	}
	const set = node.propagate_set;
	if (set) {
		// The same from a smaller set: whichever member it holds.
		const tag_of = (mono: string, name: string) =>
			status.enums.find((e) => e.name === mono)?.cases.findIndex((c) => c.name === name) ?? -1;
		const cases = set.cases.map(
			(c) =>
				`${tag_of(set.mono, c.from)}: (e) => ({ $tag: ${tag_of(set.into, c.to)}, ${c.to_field}: e.${c.from_field} })`,
		);
		failure = `({ $tag: ${tag_of(set.outer_mono, "fail")}, ${set.outer_field}: ({ ${cases.join(", ")} })[__rp.${fail_field}.$tag](__rp.${fail_field}) })`;
	}
	return `((__rp) => __rp.$tag === 0 ? __rp.${ok_field} : (() => { throw new __NomenReturn(${failure}); })())(${left})`;
}
