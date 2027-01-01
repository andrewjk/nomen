import add_error from "../../add_error.ts";
import { is_branch_expression } from "../../build_common/branching_join.ts";
import { mono_type_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type BranchNode from "../../nodes/BranchNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import clone_node, { clone_type } from "../../nodes/clone_node.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import type LetNode from "../../nodes/LetNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import OperationNode, { type Operator } from "../../nodes/OperationNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import type SwitchNode from "../../nodes/SwitchNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import { contract_note, proves_contract } from "../check_return_contract.ts";
import type CheckStatus from "../CheckStatus.ts";
import { invalidate_borrows_of_store } from "./borrow.ts";
import clone_status from "./clone_status.ts";
import evaluate_const_condition from "./evaluate_const_condition.ts";
import { field_can_displace } from "./field_effects.ts";
import {
	apply_bounds,
	clear_bounds,
	expr_to_string,
	find_struct,
	forget_scalar_facts,
	invalidate_token_facts,
	substitute_constraint,
} from "./flow_bounds.ts";
import { ungroup } from "./hoist_array_temp.ts";
import proves_linearly from "./linear_proof.ts";
import { overflow_note } from "./overflow.ts";
import reaches_end from "./reaches_end.ts";
import type_from_value_node from "./type_from_value_node.ts";
import { record_field_facts, sibling_field_facts } from "./value_facts.ts";

/**
 * A constraint on a variable or field holds for as long as the variable or
 * field does, so every write has to prove it: the initial value, an
 * assignment, a swap, and whatever a callee does through a `ref`.
 */

/** A constraint that a write has to keep, about the written value as `out`. */
interface Owed {
	/** What the constraint was declared on. */
	name: string;
	/** As declared, for a message. */
	declared: BaseNode;
	constraint: BaseNode;
	/** For a call: what each term says of the time before it, as its effects are declared. */
	before?: Map<BaseNode, { needs: BaseNode; is_known: boolean }>;
}

/** The name of a value that nothing is known about. */
const UNKNOWN = "_unknown";

/** The constraints that writing to `target` could break: its own, and those on what it's part of. */
function constraints_on(target: BaseNode, status: CheckStatus): Owed[] {
	target = ungroup(target);
	const written = expr_to_string(target);
	const owed: Owed[] = [];
	const add = (place: BaseNode, name: string, declared: BaseNode, names: Map<string, BaseNode>) => {
		const is_whole = place === target;
		names.set(name, is_whole ? new ValueNode(0, "out") : place);
		const about = substitute_constraint(clone_node(declared), "out", names);
		const constraint = is_whole ? about : written && with_written(about, written);
		if (constraint) owed.push({ name, declared, constraint });
	};
	for (let place = target; ; place = ungroup((place as AccessNode).target)) {
		if (place.node_type === "value") {
			const { value: name } = place as ValueNode;
			const at = status.values.findLastIndex((v) => v.name === name);
			const found = status.values[at];
			const constraint =
				found?.constraint && found.is_param && status.current_function
					? lasting_constraint(found.constraint, status.current_function)
					: found?.constraint;
			// A nearer declaration may hide a name that the constraint uses.
			const is_hidden = (used: string) => status.values.findLastIndex((v) => v.name === used) > at;
			if (constraint) add(place, name, constraint, hidden_names(constraint, is_hidden));
			return owed;
		}
		if (place.node_type !== "access") return owed;
		const { target: owner, access } = place as AccessNode;
		if (access.node_type !== "access_field") return owed;
		const type = type_from_value_node(owner, status);
		const struct =
			structs_named(status.structs, type?.name).at(-1) ??
			structs_named(status.structs, mono_type_name(type)).at(-1) ??
			status.traits.find((t) => t.name === type?.name);
		const { name } = access as AccessFieldNode;
		for (const { name: constrained, constraint } of struct?.fields ?? []) {
			if (!constraint) continue;
			const is_own = constrained === name;
			// The field's own constraint, and those of others that name it.
			let terms = is_own
				? [constraint]
				: terms_of(constraint).filter((term) => names_value(term, name));
			if (in_own_init(owner, status)) {
				// One that names a field with no value yet is proved when that gets its value.
				const without_value = struct!.fields
					.map((f) => f.name)
					.filter((f) => f !== name && !may_be_set(f, target, struct!, status));
				if (without_value.includes(constrained)) continue;
				terms = terms
					.flatMap(terms_of)
					.filter((term) => !without_value.some((field) => names_value(term, field)));
			}
			if (!terms.length) continue;
			// The fields it names are the owner's; anything else is at file scope.
			const names = hidden_names(constraint, (used) => {
				const value = status.values.findLast((v) => v.name === used);
				return !!value && !value.is_global && (!!value.is_param || value.decl_depth !== undefined);
			});
			for (const field of struct!.fields) {
				const sibling = new AccessFieldNode(0, field.name);
				names.set(field.name, new AccessNode(0, clone_node(owner), sibling));
			}
			const about = terms.reduce((l, r) => new OperationNode(l.start, "&&", l, r));
			add(place, name, about, names);
			const last = owed.at(-1);
			if (last?.declared === about) {
				last.name = constrained;
				last.declared = constraint;
			}
		}
	}
}

/**
 * What a write to the field `name` has to keep: its own constraint, and the
 * parts of the other fields' that name it.
 */
export function constraint_on_write(name: string, fields: DeclarationNode[]): BaseNode | undefined {
	const terms = fields.flatMap(({ name: constrained, constraint }) => {
		if (!constraint) return [];
		if (constrained === name) return [constraint];
		return terms_of(constraint).filter((term) => names_value(term, name));
	});
	if (!terms.length) return undefined;
	return terms.reduce((l, r) => new OperationNode(l.start, "&&", l, r));
}

/** Whether `node` reads the place at `path`, a part of it, or what it is part of. */
export function reads_place(node: BaseNode, path: string): boolean {
	const own = expr_to_string(node);
	if (own && (own === path || own.startsWith(`${path}.`) || path.startsWith(`${own}.`)))
		return true;
	return child_nodes(node).some((child) => reads_place(child, path));
}

/** Whether `node` reads the variable or field called `name`. */
export function names_value(node: BaseNode, name: string): boolean {
	if (node.node_type === "value") return (node as ValueNode).value === name;
	return child_nodes(node).some((child) => names_value(child, name));
}

function in_own_init(owner: BaseNode, status: CheckStatus): boolean {
	return status.current_function?.name === "#init" && expr_to_string(owner) === "self";
}

/** Whether the `#init` being checked may have given `field` its value before it sets `written`. */
function may_be_set(
	field: string,
	written: BaseNode,
	struct: { fields: DeclarationNode[] },
	status: CheckStatus,
): boolean {
	const init = status.current_function!;
	if (struct.fields.some((f) => f.name === field && f.value)) return true;
	// A loop may come back round to an earlier write.
	if (status.stack.some((n) => n.node_type === "while" || n.node_type === "for")) return true;
	const is_apart = branches_apart(init.statements, written);
	const sets_it = (node: BaseNode): boolean => {
		if (is_apart(node)) return false;
		if (node.start >= written.start && node.node_type === "assign") return false;
		if (node.node_type === "access") {
			const { target, access } = node as AccessNode;
			if (expr_to_string(target) === "self" && access.node_type === "access_field") {
				return node.start < written.start && (access as AccessFieldNode).name === field;
			}
		}
		// `self` passed on, or a method called on it, may set anything.
		if (node.node_type === "value" && (node as ValueNode).value === "self") {
			return node.start < written.start;
		}
		return child_nodes(node).some(sets_it);
	};
	return init.statements.some(sets_it);
}

/**
 * Which branches of `statements` don't lead to `target`: the other arms of what it is
 * in, and those before it that return.
 */
function branches_apart(statements: BaseNode[], target: BaseNode): (node: BaseNode) => boolean {
	const around = new Set<BaseNode>();
	const find = (node: BaseNode): boolean => {
		const found = node === target || child_nodes(node).some(find);
		if (found) around.add(node);
		return found;
	};
	if (!statements.some(find)) return () => false;
	const apart = new Set<BaseNode>();
	const visit = (node: BaseNode): void => {
		// (A `break` only leaves the loop, and a lambda's `return` only the lambda.)
		if (["for", "while", "func"].includes(node.node_type)) return;
		const branches = branches_of(node);
		const is_around = branches.some((b) => around.has(b));
		for (const branch of branches) {
			if (around.has(branch)) continue;
			if (is_around || !reaches_end(branch.statements)) apart.add(branch);
		}
		child_nodes(node).forEach(visit);
	};
	statements.forEach(visit);
	return (node) => apart.has(node);
}

function branches_of(node: BaseNode): BranchNode[] {
	if (node.node_type === "if") {
		const { if_branch, else_branch } = node as IfElseNode;
		return [if_branch, else_branch].filter((b) => b !== undefined);
	}
	if (node.node_type !== "switch" && node.node_type !== "match") return [];
	const { cases, else_branch } = node as SwitchNode | MatchNode;
	const branches = cases.map((c: { branch: BranchNode }) => c.branch);
	return else_branch ? [...branches, else_branch] : branches;
}

/**
 * A parameter's constraint less what `func` declares it changes: after
 * `out: xs.length -= 1`, `xs.length > 0` was only needed at the start.
 */
export function lasting_constraint(constraint: BaseNode, func: FunctionNode): BaseNode | undefined {
	const changed = (func.length_effects ?? [])
		.map((effect) => expr_to_string(effect.left_value))
		.filter((target) => target !== undefined);
	if (!changed.length) return constraint;
	const is_changed = (node: BaseNode): boolean =>
		changed.some((target) => target === expr_to_string(node)) || child_nodes(node).some(is_changed);
	const terms = terms_of(constraint).filter((term) => !is_changed(term));
	if (!terms.length) return undefined;
	return terms.reduce((left, right) => new OperationNode(left.start, "&&", left, right));
}

/** Stand-ins for the names in `constraint` that mean something else here. */
function hidden_names(
	constraint: BaseNode,
	is_hidden: (name: string) => boolean,
): Map<string, BaseNode> {
	const names = new Map<string, BaseNode>();
	const visit = (node: BaseNode): void => {
		if (node.node_type === "value") {
			const { value } = node as ValueNode;
			if (is_hidden(value)) names.set(value, new ValueNode(0, UNKNOWN));
		}
		child_nodes(node).forEach(visit);
	};
	visit(constraint);
	return names;
}

/** `node` with the path `written` read as `out`; undefined if it isn't in there. */
function with_written(node: BaseNode, written: string): BaseNode | undefined {
	if (expr_to_string(node) === written) return new ValueNode(node.start, "out");
	if (node.node_type === "access") {
		const { start, target, access } = node as AccessNode;
		const inner = with_written(target, written);
		return inner && new AccessNode(start, inner, access);
	}
	if (node.node_type !== "op") return undefined;
	const { start, op, left_value, right_value, type } = node as OperationNode;
	const left = with_written(left_value, written);
	const right = with_written(right_value, written);
	if (!left && !right) return undefined;
	// (The other side of an `&&` isn't about this write.)
	if (op === "&&" && !(left && right)) return left ?? right;
	return new OperationNode(start, op, left ?? left_value, right ?? right_value, type);
}

function prove(
	owed: Owed[],
	value: BaseNode,
	type: Type,
	start: number,
	status: CheckStatus,
): void {
	if (value.node_type === "value" && (value as ValueNode).value === "null") return;
	if (type.length) {
		// The length recorded on the target's type is its old value's.
		type = clone_type(type);
		type.length = type_from_value_node(value, status)?.length;
	}
	value = copied_string(value, status);
	for (const { name, declared, constraint } of owed) {
		const result = proves_contract(constraint, value, type, status, () => false);
		if (result === true) continue;
		const about = `${name}\n  ${expression_to_source(declared)}`;
		const note = contract_note(constraint, value, type, status, () => false);
		if (result === false) {
			add_error(
				status,
				"constraint_not_satisfied",
				`Constraint not satisfied: ${about}${note}`,
				start,
			);
		} else {
			add_error(
				status,
				"constraint_not_verified",
				`Constraint cannot be verified: ${about}${overflow_note(value, status) || note}`,
				start,
			);
		}
	}
}

/** `t` for `t.copy()`: a string has to be copied to be stored, and the copy is the same. */
function copied_string(value: BaseNode, status: CheckStatus): BaseNode {
	if (value.node_type !== "access") return value;
	const { target, access } = value as AccessNode;
	if (access.node_type !== "access_func") return value;
	const { name, params } = access as AccessFunctionCallNode;
	if ((name !== "copy" && name !== "to_string") || params.length) return value;
	const type = type_from_value_node(target, status);
	return type?.name === "string" && !type.is_array ? target : value;
}

/**
 * Each arm of a branch value is proved where it is yielded, with what its own
 * condition says. Called before the value is checked: `check_let_node` runs it.
 */
function prove_in_arms(
	value: BaseNode | undefined,
	prove_arm: (value: BaseNode, status: CheckStatus) => void,
): void {
	for (const arm of value ? arms_of(value) : []) {
		arm.on_value = (yielded, status) => {
			arm.is_proved = true;
			prove_arm(yielded, status);
		};
	}
}

function arms_of(value: BaseNode): LetNode[] {
	value = ungroup(value);
	if (!is_branch_expression(value)) return [];
	return child_nodes(value)
		.filter((n) => n.node_type === "branch")
		.flatMap((branch) => child_nodes(branch))
		.filter((n) => n.node_type === "let")
		.flatMap((arm) => {
			const inner = arms_of((arm as LetNode).value);
			return inner.length ? inner : [arm as LetNode];
		});
}

function arms_are_proved(value: BaseNode): boolean {
	const arms = arms_of(value);
	return arms.length > 0 && arms.every((arm) => arm.is_proved);
}

/** What `assign` leaves in its target, given what is on its right. */
function stored_value(assign: AssignmentNode, right: BaseNode, type: Type): BaseNode {
	if (!assign.operator) return right;
	const op = assign.operator.slice(0, -1) as Operator;
	return new OperationNode(right.start, op, assign.left_value, right, type);
}

/** Before the right side of `assign` is checked. */
export function watch_assigned_arms(assign: AssignmentNode, status: CheckStatus): void {
	if (!arms_of(assign.right_value).length) return;
	if (!constraints_on(assign.left_value, status).length) return;
	prove_in_arms(assign.right_value, (value, arm_status) => {
		const type = type_from_value_node(assign.left_value, arm_status);
		const owed = constraints_on(assign.left_value, arm_status);
		prove(owed, stored_value(assign, value, type), type, value.start, arm_status);
	});
}

/** Once the right side is checked, and before what was known of the target is forgotten. */
export function check_assigned_constraints(assign: AssignmentNode, status: CheckStatus): void {
	const owed = constraints_on(assign.left_value, status);
	if (!owed.length || arms_are_proved(assign.right_value)) return;
	const type = type_from_value_node(assign.left_value, status);
	const right = ungroup(assign.right_value);
	prove(owed, stored_value(assign, right, type), type, assign.right_value.start, status);
}

/** Before the initial value of `decl` is checked. */
export function watch_initial_arms(decl: DeclarationNode): void {
	if (!decl.constraint) return;
	prove_in_arms(decl.value, (value, status) =>
		prove(initial_constraint(decl), value, decl.type, value.start, status),
	);
}

/** `decl` itself isn't in scope: its name in its own value means another variable. */
export function check_initial_constraint(decl: DeclarationNode, status: CheckStatus): void {
	if (!decl.value || arms_are_proved(decl.value)) return;
	prove(initial_constraint(decl), ungroup(decl.value), decl.type, decl.value.start, status);
}

function initial_constraint(decl: DeclarationNode): Owed[] {
	const declared = decl.constraint!;
	const names = new Map([[decl.name, new ValueNode(0, "out")]]);
	const constraint = substitute_constraint(clone_node(declared), "out", names);
	return [{ name: decl.name, declared, constraint }];
}

/**
 * `mv place swap value` writes `value` to `place`: prove its constraints, and
 * forget what was known of the old value, borrows of it included. Runs once
 * that has been read; `taken_by` is the variable that now has it.
 */
export function check_swapped_in(
	place: BaseNode,
	value: BaseNode,
	status: CheckStatus,
	assigned?: BaseNode,
	taken_by?: string,
): void {
	place = ungroup(place);
	const root = root_name(place);
	const decl = root ? status.values.findLast((v) => v.name === root) : undefined;
	if (!root || !decl) return;
	const type = type_from_value_node(place, status);
	if (is_field(place) && field_can_displace(type, status)) {
		invalidate_borrows_of_store(status, place as AccessNode, taken_by);
	}
	const owed = constraints_on(place, status);
	// `value` is read before the assignment that this is part of.
	const reads_assigned = !!assigned && reads(value, root_name(assigned));
	const known = reads_assigned ? new ValueNode(value.start, UNKNOWN) : value;
	prove(owed, known, type, value.start, status);

	const kept = sibling_field_facts(place, decl, status);
	if (place.node_type === "value") forget_scalar_facts(root, status);
	clear_bounds(root, status);
	decl.nonzero_exprs = undefined;
	decl.path_bounds = kept;
	invalidate_token_facts(root, status);
	if (place.node_type === "access") record_field_facts(place, known, status);
}

function is_field(place: BaseNode): boolean {
	return place.node_type === "access" && (place as AccessNode).access.node_type === "access_field";
}

function root_name(place: BaseNode): string | undefined {
	while (place.node_type === "access") place = ungroup((place as AccessNode).target);
	return place.node_type === "value" ? (place as ValueNode).value : undefined;
}

function reads(node: BaseNode, name: string | undefined): boolean {
	if (node.node_type === "value") return (node as ValueNode).value === name;
	return child_nodes(node).some((child) => reads(child, name));
}

/**
 * A callee may write anything its parameter allows to a `ref` argument, so the
 * parameter's constraint has to imply the argument's own. `args` is what the
 * call passes for each parameter.
 */
export function check_ref_argument_constraints(
	arg: BaseNode,
	param: ParameterNode | undefined,
	callee: FunctionNode,
	args: Map<string, BaseNode>,
	status: CheckStatus,
): void {
	const owed = constraints_on(arg, status);
	if (!owed.length) return;
	const known = clone_status(status);
	known.values.push({
		declaration: "const",
		name: "out",
		type: type_from_value_node(arg, status),
		is_set: true,
		decl_depth: status.scope_depth,
	});
	const promised: string[] = [];
	const lasting = param?.constraint && lasting_constraint(param.constraint, callee);
	if (param && lasting) {
		const names = new Map(args).set(param.name, new ValueNode(0, "out"));
		const promise = substitute_constraint(clone_node(lasting), "out", names);
		apply_bounds(promise, known);
		promised.push(...terms_of(promise).map(expression_to_source));
	}
	// The same call may write what a term compares it with, through another `ref`.
	const others = callee.params
		.filter((p) => p !== param && (p.is_ref || p.type.is_ref))
		.map((p) => args.get(p.name))
		.map((other) => other && expr_to_string(other))
		.filter((other) => other !== undefined);
	for (const { name, declared, constraint } of owed) {
		const broken = terms_of(constraint).filter(
			(term) =>
				others.some((other) => reads_place(term, other)) ||
				(!promised.includes(expression_to_source(term)) &&
					evaluate_const_condition(term, known) !== true),
		);
		const needs = broken.map((term) =>
			param ? before_call(term, callee, param, arg, others, status) : undefined,
		);
		if (needs.every((n) => n !== undefined && holds_now(n, status))) continue;
		const advice =
			advice_before(callee, needs) ??
			`'${callee.name}' may write any value to it through 'ref' --> give its parameter the same constraint, or pass a copy and check it before storing it back`;
		const text = expression_to_source(declared);
		add_error(
			status,
			"constraint_not_verified",
			`Constraint cannot be verified: ${name}\n  ${text}\n  ${advice}`,
			arg.start,
		);
	}
}

export function terms_of(constraint: BaseNode): BaseNode[] {
	const { op, left_value, right_value } = constraint as OperationNode;
	if (constraint.node_type !== "op" || op !== "&&") return [constraint];
	return [...terms_of(left_value), ...terms_of(right_value)];
}

/**
 * The constraints that a `ref self` method could break by changing `receiver`,
 * in the caller's words. They hold before the call, so are recorded as facts for
 * its declared effects to change (`push` leaves `xs.length > 0` true).
 */
export function receiver_constraints(
	func: FunctionNode,
	receiver: BaseNode | undefined,
	args: BaseNode[],
	status: CheckStatus,
): Owed[] {
	const self = func.params[0];
	if (!receiver || !self?.is_self_param || !(self.is_ref || self.type.is_ref)) return [];
	const owed = constraints_on(receiver, status);
	const others: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const param = func.params[i + 1];
		if (!param || !(param.is_ref || param.type.is_ref)) continue;
		const text = expr_to_string(args[i]);
		if (text) others.push(text);
	}
	for (const o of owed) {
		o.before = new Map();
		for (const term of terms_of(o.constraint)) {
			const needs = before_call(term, func, self, receiver, others, status);
			if (!needs) continue;
			o.before.set(term, { needs, is_known: holds_now(needs, status) });
		}
	}
	for (const { constraint } of owed) {
		const names = new Map([["out", receiver]]);
		apply_bounds(substitute_constraint(constraint, "out", names), status);
	}
	return owed;
}

/**
 * What has to be true before a call of `func` for `term`, about `out`, to be true after
 * it, where `out` is the `receiver` passed as `param`, and `others` are passed by `ref`:
 * `pos <= xs.length - 1` for `pos <= xs.length`, with `out: self.length -= 1`.
 * Undefined if the call may change anything else that `term` reads. (A method may do less
 * than it declares, as `pop` does for an empty list, but then the constraint still holds.)
 */
function before_call(
	term: BaseNode,
	func: FunctionNode,
	param: ParameterNode,
	receiver: BaseNode,
	others: string[],
	status: CheckStatus,
): BaseNode | undefined {
	const fields = fields_read(term);
	if (!fields?.length || !func.length_effects?.length) return undefined;
	// A callee can write a global by its own name.
	if (status.values.findLast((v) => v.name === root_name(receiver))?.is_global) return undefined;
	if (others.some((other) => reads_place(term, other))) return undefined;

	const names = new Map<string, BaseNode>();
	for (const name of new Set(fields)) {
		const place = new AccessNode(0, receiver, new AccessFieldNode(0, name));
		const effects = func.length_effects.filter((effect) => {
			const path = expr_to_string(effect.left_value);
			return path === `${param.name}.${name}` || path?.startsWith(`${param.name}.${name}.`);
		});
		if (!effects.length) {
			if (!leaves_field(func, param.name, name, status)) return undefined;
			names.set(name, place);
			continue;
		}
		const [{ left_value, operator, right_value }] = effects;
		const amount = ungroup(right_value);
		const is_number = amount.node_type === "value" && /^\d+$/.test((amount as ValueNode).value);
		if (
			effects.length > 1 ||
			expr_to_string(left_value) !== `${param.name}.${name}` ||
			!is_number
		) {
			return undefined;
		}
		if (operator === undefined) names.set(name, amount);
		else if (operator === "+=" || operator === "-=") {
			const op = operator === "+=" ? "+" : "-";
			names.set(name, new OperationNode(0, op, place, amount, type_from_value_node(place, status)));
		} else return undefined;
	}
	return with_fields_of_out(term, names);
}

function holds_now(term: BaseNode, status: CheckStatus): boolean {
	return proves_linearly(term, status) || evaluate_const_condition(term, status) === true;
}

function advice_before(func: FunctionNode, needs: (BaseNode | undefined)[]): string | undefined {
	if (!needs.every((n) => n !== undefined)) return undefined;
	const terms = needs.map(expression_to_source).join(" && ");
	return `'${func.name}' keeps it only if this is true before the call: ${terms} --> check that first`;
}

/** `node` with what `names` has for each `out.name`. */
function with_fields_of_out(node: BaseNode, names: Map<string, BaseNode>): BaseNode | undefined {
	node = ungroup(node);
	if (node.node_type === "op") {
		const { start, op, left_value, right_value, type } = node as OperationNode;
		const left = left_value && with_fields_of_out(left_value, names);
		const right = right_value && with_fields_of_out(right_value, names);
		return left && right ? new OperationNode(start, op, left, right, type) : undefined;
	}
	if (node.node_type !== "access") return node.node_type === "value" ? node : undefined;
	const { target, access } = node as AccessNode;
	if (access.node_type !== "access_field") return undefined;
	const is_out = target.node_type === "value" && (target as ValueNode).value === "out";
	if (is_out) return names.get((access as AccessFieldNode).name);
	return names_value(target, "out") ? undefined : node;
}

/** Once the effects of the call are applied. */
export function check_receiver_constraints(
	owed: Owed[],
	func: FunctionNode,
	receiver: BaseNode | undefined,
	start: number,
	status: CheckStatus,
): void {
	if (!receiver || !owed.length) return;
	const type = type_from_value_node(receiver, status);
	const is_kept = (term: BaseNode): boolean => {
		if (proves_contract(term, receiver, type, status, () => false) === true) return true;
		const fields = fields_read(term);
		const own = find_struct(type, status)?.fields ?? [];
		return (
			!!fields?.length &&
			fields.every(
				(name) => own.some((f) => f.name === name) && leaves_field(func, "self", name, status),
			)
		);
	};
	const doubt = status.owner_constraints_in_doubt;
	status.owner_constraints_in_doubt = true;
	const broken = owed.flatMap((o) => {
		const terms = terms_of(o.constraint).filter(
			(term) => !o.before?.get(term)?.is_known && !is_kept(term),
		);
		return terms.length ? [{ ...o, terms }] : [];
	});
	status.owner_constraints_in_doubt = doubt;
	for (const { name, declared, terms, before } of broken) {
		const needs = terms.map((term) => before?.get(term)?.needs);
		const advice =
			advice_before(func, needs) ??
			`'${func.name}' may change it --> call it on a copy, and check that before storing it back`;
		add_error(
			status,
			"constraint_not_verified",
			`Constraint cannot be verified: ${name}\n  ${expression_to_source(declared)}\n  ${advice}`,
			start,
		);
	}
}

/** The fields of `out` that `term` reads; undefined if it reads it whole. */
function fields_read(term: BaseNode): string[] | undefined {
	const is_out = (node: BaseNode) =>
		node.node_type === "value" && (node as ValueNode).value === "out";
	if (is_out(term)) return undefined;
	if (term.node_type === "access") {
		const { target, access } = term as AccessNode;
		if (is_out(target)) {
			return access.node_type === "access_field" ? [(access as AccessFieldNode).name] : undefined;
		}
	}
	const inner = child_nodes(term).map(fields_read);
	return inner.includes(undefined) ? undefined : (inner.flat() as string[]);
}

/**
 * Whether the body of a method shows that it leaves `self.field` alone: it is
 * only read, and `self` isn't passed on, or used other than for its fields.
 */
function leaves_field(
	func: FunctionNode,
	param: string,
	field: string,
	status: CheckStatus,
): boolean {
	if (!func.has_body || status.traits.some((t) => t.functions.includes(func))) {
		return false;
	}
	const is_self = (node: BaseNode) =>
		node.node_type === "value" && (node as ValueNode).value === param;
	const is_harmless = (node: BaseNode): boolean => {
		if (node.node_type === "raw" || is_self(node)) return false;
		if (node.node_type === "access") {
			const { target, access } = node as AccessNode;
			if (is_self(target)) {
				if (access.node_type !== "access_field") return false;
				return (access as AccessFieldNode).name !== field;
			}
		}
		return child_nodes(node).every(is_harmless);
	};
	return func.statements.every(is_harmless);
}
