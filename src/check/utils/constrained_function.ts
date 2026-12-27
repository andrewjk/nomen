import add_error from "../../add_error.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import type TraitNode from "../../nodes/TraitNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { is_library_start } from "./callee_effects.ts";
import clone_status from "./clone_status.ts";
import evaluate_const_condition from "./evaluate_const_condition.ts";
import { apply_bounds, path_to_node, substitute_constraint } from "./flow_bounds.ts";

/**
 * A constraint is checked where the function is called by name. A call through
 * a function value or a trait only sees the function type or the trait's
 * method, so a constraint those don't state would never be checked.
 */

/** The first parameter whose arguments every caller has to prove something about. */
function constrained_param(func: FunctionNode): ParameterNode | undefined {
	return func.params.find((p) => p.constraint);
}

/** `func` is used as a value: a function type can't state its constraints. */
export function reject_constrained_function_value(
	func: FunctionNode,
	start: number,
	status: CheckStatus,
): void {
	const param = constrained_param(func);
	if (!param) return;
	const has_error = status.errors.some(
		(e) => e.code === "constraint_lost_in_conversion" && e.start === start,
	);
	if (has_error) return;
	const text = param.constraint ? ` (${expression_to_source(param.constraint)})` : "";
	add_error(
		status,
		"constraint_lost_in_conversion",
		`'${func.name}' constrains '${param.name}'${text}, but a function type can't carry that, so calls through it wouldn't be checked --> wrap it in a lambda that checks the value first`,
		start,
	);
}

/** Every constraint an override puts on a parameter has to follow from the trait's. */
export function check_override_constraints(
	override: FunctionNode,
	trait_func: FunctionNode,
	trait_name: string,
	status: CheckStatus,
): void {
	if (!constrained_param(override)) return;
	const names = new Map<string, BaseNode>();
	trait_func.params.forEach((param, k) => {
		const name = override.params[k]?.name;
		if (param.name && name) names.set(param.name, path_to_node(name));
	});
	const promised = trait_func.params.flatMap((p) =>
		p.constraint ? [substitute_constraint(p.constraint, "_return", names)] : [],
	);
	const known = clone_status(status);
	for (const p of override.params) {
		known.values.push({ declaration: "const", name: p.name, type: p.type, is_set: true });
	}
	for (const constraint of promised) apply_bounds(constraint, known);
	const texts = promised.map(expression_to_source);
	for (const param of override.params) {
		const { constraint } = param;
		if (!constraint) continue;
		const text = expression_to_source(constraint);
		if (texts.includes(text) || evaluate_const_condition(constraint, known) === true) continue;
		add_error(
			status,
			"stricter_than_trait",
			`'${override.name}' constrains '${param.name}' (${text}), but the trait '${trait_name}' doesn't, so a call through the trait wouldn't be checked --> add the constraint to the trait's method, or handle every value here`,
			param.start,
		);
	}
}

/**
 * `xs.at(i)` where `xs` is an `Indexable<int>`. A library trait may leave a bound
 * to the types that have it (`List.at` knows its length), so nothing can check it here.
 */
export function reject_unchecked_trait_call(
	func: FunctionNode,
	trait: TraitNode,
	start: number,
	status: CheckStatus,
): void {
	if (!trait.is_library || is_library_start(status.current_function?.start, status)) return;
	const override = status.structs
		.filter((s) => s.traits.includes(trait.name))
		.flatMap((s) => s.functions.filter((f) => f.name === func.name))
		.find((f) => f.params.some((p, i) => p.constraint && !func.params[i]?.constraint));
	if (!override) return;
	const param = constrained_param(override)!;
	add_error(
		status,
		"constraint_lost_in_conversion",
		`'${func.name}' can't be called through '${trait.name}': the types that have it constrain '${param.name}', and the trait doesn't, so the call wouldn't be checked --> take a type that states the constraint, such as 'List<T>'`,
		start,
	);
}
