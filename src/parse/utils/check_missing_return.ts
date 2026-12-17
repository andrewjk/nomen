import add_error from "../../add_error.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type PragmaIfNode from "../../nodes/PragmaIfNode.ts";
import type ParseStatus from "../ParseStatus.ts";

/**
 * A block body with a declared return type must contain at least one
 * `return` (a body consisting only of `#raw` blocks is exempt —
 * it returns through the backend, not Nomen `return`; a body consisting
 * only of `#if`-wrapped raw blocks is the same shape — stage 5 wraps each
 * fence in a pragma arm, and arms may nest: `#if META.arch` around
 * `#if META.platform`). Shared by named functions and block-bodied
 * anonymous functions; call it right after the closing brace is consumed.
 * `#init`/`#destroy` are exempt only because the named-function call site
 * gates them, not here.
 */
export default function check_missing_return(func: FunctionNode, status: ParseStatus): void {
	if (!func.return_type.name || func.has_return) {
		return;
	}
	// ERRORS_PLAN: a unit-result function (`out ! E`) falls through as
	// SUCCESS — no explicit return is required.
	if (func.unit_result) {
		return;
	}
	const statements = func.statements;
	const is_raw_only = statements.length > 0 && statements.every(is_raw_only_statement);
	if (is_raw_only) {
		return;
	}
	add_error(status, "missing_return", `Missing return`, status.tokens[status.i - 2].i);
}

/** A raw block, or an `#if` whose every arm holds only raw-only statements. */
function is_raw_only_statement(s: BaseNode): boolean {
	if (s.node_type === "raw") return true;
	if (s.node_type !== "pragma_if") return false;
	return (s as PragmaIfNode).branches.every((b) =>
		(b.block.statements ?? []).every(is_raw_only_statement),
	);
}
