import add_error from "../../add_error.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { declared_sets_disjoint, root_and_path_of } from "./field_effects.ts";

/**
 * The storage an argument names, as a path from its variable: `["b"]` for
 * `b`, `["b", "items"]` for `b.items`. Undefined for anything else (a call's
 * result, an element, a literal).
 */
export function place_of(node: BaseNode | undefined): string[] | undefined {
	if (node?.node_type === "grouped") return place_of((node as GroupedNode).value as BaseNode);
	const located = node && root_and_path_of(node);
	if (located?.root === "null") return undefined;
	// A Box's transparent `__value` hop isn't written in the source.
	return located && [located.root, ...located.path.filter((name) => name !== "__value")];
}

interface PassedPlace {
	param: ParameterNode;
	place: string[];
	start: number;
}

/**
 * Struct and array arguments are passed by pointer, so a call can hand one object to
 * two parameters (the receiver counts as one). If the callee can free
 * something through one of them while it borrows from the other, that's a
 * use after free: reject the call, whichever argument comes first.
 *
 * `places` are the arguments' places as written: by the end of the call's
 * check, a field argument may have been moved to a temporary that shares its
 * storage.
 */
export function check_param_aliasing(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
	places: (string[] | undefined)[],
	receiver: BaseNode | undefined,
	status: CheckStatus,
): void {
	const passed: PassedPlace[] = [];
	const add = (param: ParameterNode | undefined, place: string[] | undefined, start: number) => {
		if (!param || !place || param.is_variadic) return;
		const { name, is_array } = param.type;
		// A string array frees an element it replaces, as a struct frees a field.
		const owns =
			(is_array && name === "string") ||
			status.structs.some((s) => s.name === name && !s.is_simple_type);
		if (owns) passed.push({ param, place, start });
	};
	const self_offset = func.params[0]?.is_self_param ? 1 : 0;
	if (self_offset) add(func.params[0], place_of(receiver), node.start);
	node.params.forEach((arg, i) => add(func.params[i + self_offset], places[i], arg.start));

	for (let i = 1; i < passed.length; i++) {
		const later = passed[i];
		const earlier = passed.slice(0, i).find((p) => {
			// A System method may read its receiver as an operand too
			// (`x.mul_to(x, y, …)`): those bodies are written for it, reading
			// the operand's storage again after they grow the receiver.
			if (func.is_library && p.param.is_self_param && is_plain(later.param)) return false;
			return may_free_shared(p, later) || may_free_shared(later, p);
		});
		if (!earlier) continue;
		const [a, b] = [earlier.place.join("."), later.place.join(".")];
		add_error(
			status,
			"mutable_parameter_aliasing",
			a === b
				? `Aliasing: '${a}' passed as both '${earlier.param.name}' and '${later.param.name}' — mutable parameter aliasing can cause use-after-free`
				: `Aliasing: '${a}' passed as '${earlier.param.name}' and '${b}' as '${later.param.name}' overlap — mutable parameter aliasing can cause use-after-free`,
			later.start,
		);
	}
}

function is_ref(param: ParameterNode): boolean {
	return !!(param.is_ref || param.type.is_ref);
}

/** A read-only borrow: neither `ref` nor owned by the callee. */
function is_plain(param: ParameterNode): boolean {
	return !is_ref(param) && param.declaration !== "var" && !param.is_moved;
}

/** Whether the callee may free, through `a`, storage that `b` also reaches. */
function may_free_shared(a: PassedPlace, b: PassedPlace): boolean {
	const shared = Math.min(a.place.length, b.place.length);
	for (let i = 0; i < shared; i++) if (a.place[i] !== b.place[i]) return false;

	const { param } = a;
	if (is_plain(param)) return false;
	// An ownership parameter frees the whole object.
	if (!is_ref(param)) return true;
	const set = displaced_fields(param);
	if (!set) return true;
	if (!set.length) return false;
	// `b` is a part of `a`: only a declared field that overlaps it matters.
	const rest = b.place.slice(a.place.length);
	if (rest.length) return !declared_sets_disjoint(set, [rest.join(".")]);
	// `b` is the same object, or holds it. Through a `ref` with a declared
	// set the callee may touch disjoint fields; a plain borrow reads them all.
	if (is_ref(b.param) && a.place.length === b.place.length) {
		return !declared_sets_disjoint(set, displaced_fields(b.param));
	}
	return true;
}

/**
 * The fields a `ref` parameter declares it may displace, or undefined when it
 * may displace anything. A Buffer's elements aren't a field, so its set says
 * nothing about them (`Buffer<string>.set` frees the old string under `{}`).
 */
function displaced_fields(param: ParameterNode): string[] | undefined {
	return /^(?:Handle)?Buffer(?:_|$)/.test(param.type.name) ? undefined : param.field_set;
}
