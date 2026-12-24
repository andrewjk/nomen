import type BuildStatus from "../build_c/BuildStatus.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type EnumNode from "../nodes/EnumNode.ts";
import type Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { mono_type_name } from "./mono_name.ts";

/**
 * The tag a moved-out enum variable is left with. No case has it, so the
 * tag-guarded frees (scope exit, a later assignment) find nothing to free:
 * the move is known at run time, whichever branch it happened in.
 */
export const MOVED_ENUM_TAG = -1;

/**
 * `mv r` read as a value, where `r` holds an enum with payloads. A local
 * gives its payload up (`MOVED_ENUM_TAG`). A parameter can't: by the enum
 * argument convention the caller keeps (and frees) what it passed, so the
 * new owner takes a deep copy.
 */
export function moved_enum(
	node: ValueNode,
	status: BuildStatus,
): { enum_node: EnumNode; is_param: boolean } | undefined {
	if (!node.is_moved || node.is_enum_shorthand || !node.type?.name) return undefined;
	const t = node.type;
	if (t.is_array || t.is_ref || t.is_view || t.is_pointer || t.is_nullable) return undefined;
	const name = mono_type_name(t);
	const enum_node = status.enums.find((e) => e.name === name && e.has_associated_data);
	if (!enum_node) return undefined;
	const param = status.current_function?.params.find((p) => p.name === node.value);
	if (param?.is_ref || param?.type.is_ref) return undefined;
	return { enum_node, is_param: !!param };
}

/**
 * An enum variable moved into a case payload (`Wrap.of(mv r)`): the argument
 * is read as the move it is, so `r` gives its payload up only on the path
 * that builds the case. Returns false for any other argument.
 */
export function move_enum_payload_arg(
	arg: BaseNode,
	decl_type: Type | undefined,
	status: BuildStatus,
): boolean {
	const value = arg as ValueNode;
	const type = decl_type ?? value.type;
	if (value.node_type !== "value" || !type?.name) return false;
	const probe = Object.assign(Object.create(Object.getPrototypeOf(value)), value, {
		type,
		is_moved: true,
	});
	if (!moved_enum(probe, status)) return false;
	value.type = type;
	value.is_moved = true;
	return true;
}

/**
 * `const q = mv r swap x`: the store that gives `r` its replacement, to be
 * built right after the declaration.
 */
export function moved_enum_swap(
	node: { value?: BaseNode; swap?: BaseNode },
	status: BuildStatus,
): AssignmentNode | undefined {
	if (!node.swap || node.value?.node_type !== "value") return undefined;
	const donor = node.value as ValueNode;
	if (!moved_enum(donor, status)) return undefined;
	const slot = new ValueNode(donor.start, donor.value, donor.type);
	return new AssignmentNode(donor.start, slot, node.swap);
}
