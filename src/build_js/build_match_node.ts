import type MatchNode from "../nodes/MatchNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { branch_body, capture_expression, emit, expr, next_temp } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { find_enum_case } from "./enums.ts";
import { js_name } from "./names.ts";
import { is_value_struct } from "./types.ts";

/** `match` as a statement: an if/else chain over a hoisted scrutinee. Enum
 *  cases test the tag and bind the payload positionally. */
export function build_match_statement(node: MatchNode, status: BuildStatus): void {
	emit_match(node, status, false);
}

/** `match` in expression position: an IIFE whose branches return. */
export function build_match_expression(node: MatchNode, status: BuildStatus): string {
	return capture_expression(status, () => emit_match(node, status, true));
}

function emit_match(node: MatchNode, status: BuildStatus, value_mode: boolean): void {
	const temp = next_temp(status, "match");
	emit(status, "{");
	status.indent += 1;
	const scrutinee = expr(node.value, status);
	emit(status, `const ${temp} = ${scrutinee};`);

	node.cases.forEach((match_case, index) => {
		const enum_hit =
			match_case.match_value.node_type === "value"
				? find_enum_case(status.enums, (match_case.match_value as ValueNode).value)
				: undefined;
		const condition = enum_hit
			? `${temp}.$tag === ${enum_hit.case_index}`
			: `${temp} === ${expr(match_case.match_value, status)}`;
		emit(status, `${index === 0 ? "if" : "else if"} (${condition}) {`);
		const outer_ref_params = status.ref_params;
		const ref_params = new Set(outer_ref_params);
		status.ref_params = ref_params;
		status.indent += 1;
		if (enum_hit) {
			const case_def = enum_hit.enum_node.cases[enum_hit.case_index];
			(match_case.params ?? []).forEach((param, i) => {
				const field = case_def.params[i]?.name ?? `$${i}`;
				const name = js_name(param);
				if (match_case.lent_params?.includes(param)) {
					// The arm changes it: write through to the payload, as a
					// `ref` parameter does to its box.
					const place = `${temp}.${field}`;
					emit(
						status,
						`const __ref_${name} = { get v() { return ${place}; }, set v(x) { ${place} = x; } };`,
					);
					emit(status, `let ${name} = __ref_${name}.v;`);
					ref_params.add(name);
					return;
				}
				const type_name = case_def.params[i]?.type?.name;
				const value = is_value_struct(type_name, status)
					? `__copy(${temp}.${field})`
					: `${temp}.${field}`;
				ref_params.delete(name);
				emit(status, `let ${name} = ${value};`);
			});
		}
		branch_body(match_case.branch.statements ?? [], status, value_mode);
		status.ref_params = outer_ref_params;
		status.indent -= 1;
		emit(status, "}");
	});

	// A match whose arms were all lowered into its catch-all (rich
	// patterns, check/utils/match_patterns.ts) is just that body.
	emit(status, node.cases.length === 0 ? "{" : "else {");
	status.indent += 1;
	if (node.else_branch) {
		branch_body(node.else_branch.statements ?? [], status, value_mode);
	} else if (value_mode) {
		emit(status, `return __unsupported("match: no matching case");`);
	} else {
		emit(status, `__panic("no matching match case");`);
	}
	status.indent -= 1;
	emit(status, "}");

	status.indent -= 1;
	emit(status, "}");
}
