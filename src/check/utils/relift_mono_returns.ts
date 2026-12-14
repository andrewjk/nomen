import { mono_type_name } from "../../build_common/mono_name.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import ReturnNode from "../../nodes/ReturnNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { find_mono_enum } from "./enum_mono.ts";
import type_from_value_node from "./type_from_value_node.ts";

const GENERIC_CASE_CALL = /^(Result|UnitResult)_(ok|fail)$/;

/**
 * Lift the `return`s of a generic STRUCT method's mono clone into its
 * concrete `T ! E` Result (`Holder<int>.first` → `Result_int_BoxError`).
 *
 * The clone is never re-checked (monomorphize), so its returns keep
 * whatever the template's check left: a template checked first lifted them
 * against the GENERIC `Result` (`.fail(.empty)` with the shorthands
 * unresolved, `Result_ok(v)`), and a clone taken before the template was
 * checked still holds the bare `return .closed` / `return value`. Either
 * way the backends would emit the raw spelling (`adr x0, .closed`,
 * `Result_ok_init`). This rewrites each into the checked form
 * check_return_node produces for a non-generic body:
 * `<Mono>_fail(<E>_case)` / `<Mono>_ok(value)`.
 *
 * A shorthand naming a case of a composed error set's MEMBER enum, and
 * any other shape it can't classify, is left as is.
 */
export function relift_mono_result_returns(
	statements: BaseNode[],
	return_type: Type,
	status: CheckStatus,
): void {
	const result_enum =
		status.enums.findLast((e) => e.name === return_type.name) ??
		find_mono_enum(return_type.name, status);
	if (
		!result_enum ||
		(result_enum.template_name !== "Result" && result_enum.template_name !== "UnitResult")
	) {
		return;
	}
	const ok_case = result_enum.cases.find((c) => c.name === "ok");
	const fail_case = result_enum.cases.find((c) => c.name === "fail");
	const fail_type = fail_case?.params[0]?.type;
	if (!fail_type) return;
	const fail_name = mono_type_name(fail_type);
	const fail_enum =
		status.enums.findLast((e) => e.name === fail_name) ?? find_mono_enum(fail_name, status);
	const has_ok_payload = !!ok_case?.params[0];

	// Local types for a bare `return name`: the declared type, else the
	// initializer's own stamp (an untyped local the backends type from it).
	const locals = new Map<string, Type>();
	const collect = (node: BaseNode | undefined): void => {
		if (!node || node.node_type === "func") return;
		if (node.node_type === "declare") {
			const decl = node as DeclarationNode;
			const t = decl.type?.name ? decl.type : decl.value && initializer_stamp(decl.value);
			if (t?.name) locals.set(decl.name, t);
		}
		for (const child of child_nodes(node)) collect(child);
	};
	for (const statement of statements) collect(statement);

	const visit = (node: BaseNode | undefined): void => {
		if (!node) return;
		// A nested function or lambda has its own return type.
		if (node.node_type === "func") return;
		if (node.node_type === "return") relift(node as ReturnNode);
		for (const child of child_nodes(node)) visit(child);
	};

	const relift = (ret: ReturnNode): void => {
		const value = ret.value;
		if (!value) return;
		let kind: "ok" | "fail" | undefined;
		let payload: BaseNode | undefined;
		if (value.node_type === "func_call") {
			const call = value as FunctionCallNode;
			if (call.name.startsWith(`${result_enum.name}_`)) return;
			const generic = call.name.match(GENERIC_CASE_CALL);
			if (call.name === ".ok" || call.name === ".fail") {
				kind = call.name === ".ok" ? "ok" : "fail";
				payload = call.params[0];
			} else if (generic) {
				kind = generic[2] as "ok" | "fail";
				payload = call.params[0];
			} else if (call.name.startsWith(".") && case_of(fail_enum, call.name.slice(1))) {
				// An error case with a payload: `return .io(err)`.
				kind = "fail";
				payload = value;
			}
		} else if (
			value.node_type === "value" &&
			(value as ValueNode).value.startsWith(".") &&
			case_of(fail_enum, (value as ValueNode).value.slice(1))
		) {
			kind = "fail";
			payload = value;
		}
		if (!kind && value.node_type !== "func_call") {
			// A bare value from a clone taken before the template was checked:
			// lift by its (now concrete) type.
			const type =
				(value.node_type === "value" && locals.get((value as ValueNode).value)) ||
				type_from_value_node(value, status);
			if (!type?.name || type.name === result_enum.name) return;
			// Already a result (`Result<T, E>.fail(e)` spelled out).
			if (mono_type_name(type) === result_enum.name || type.name === result_enum.template_name) {
				return;
			}
			if (mono_type_name(type) === fail_name) kind = "fail";
			else if (has_ok_payload) kind = "ok";
			payload = value;
		}
		if (!kind) return;
		if (kind === "fail") {
			payload = resolve_error_shorthand(payload, fail_enum);
			if (!payload) return;
		}
		if (kind === "ok" && has_ok_payload && !payload) return;
		const lifted = new FunctionCallNode(
			value.start,
			`${result_enum.name}_${kind}`,
			new Type(result_enum.name),
			payload && (kind === "fail" || has_ok_payload) ? [payload] : [],
			true,
		);
		lifted.is_enum_shorthand = true;
		ret.value = lifted;
		ret.type = new Type(result_enum.name);
	};

	for (const statement of statements) visit(statement);
}

/** The type an initializer carries on its own nodes (its outermost stamp). */
function initializer_stamp(node: BaseNode): Type | undefined {
	const any_node = node as any;
	if (node.node_type === "access") return initializer_stamp(any_node.access);
	if (node.node_type === "grouped") return initializer_stamp(any_node.value);
	return any_node.type?.name ? any_node.type : undefined;
}

/**
 * A unit-result (`out ! E`) clone falls through as success: append the bare
 * `return` check_function_node gives every unit-result body, unless the
 * clone already carries it (a clone of a checked template).
 */
export function ensure_unit_result_fallthrough(func: FunctionNode): void {
	if (!func.returns_result || !func.unit_result || !func.has_body) return;
	const last = func.statements[func.statements.length - 1] as ReturnNode | undefined;
	if (last?.node_type === "return" && !last.value) return;
	func.statements.push(new ReturnNode(func.start + 1, null));
	func.has_return = true;
}

function case_of(e: EnumNode | undefined, name: string) {
	return e?.cases.find((c) => c.name === name);
}

/**
 * An error payload as the fail case wants it: a `.case` / `.case(args)`
 * shorthand resolved against the error enum (`BoxError_empty`), anything
 * else unchanged. Undefined when a shorthand names no case of the enum.
 */
function resolve_error_shorthand(
	payload: BaseNode | undefined,
	fail_enum: EnumNode | undefined,
): BaseNode | undefined {
	if (!payload) return undefined;
	if (payload.node_type === "value") {
		const v = payload as ValueNode;
		if (!v.value.startsWith(".")) return payload;
		const name = v.value.slice(1);
		if (!fail_enum || !case_of(fail_enum, name)) return undefined;
		const resolved = new ValueNode(v.start, `${fail_enum.name}_${name}`, new Type(fail_enum.name));
		resolved.is_enum_shorthand = true;
		return resolved;
	}
	if (payload.node_type === "func_call") {
		const call = payload as FunctionCallNode;
		if (!call.name.startsWith(".")) return payload;
		const name = call.name.slice(1);
		if (!fail_enum || !case_of(fail_enum, name)) return undefined;
		const resolved = new FunctionCallNode(
			call.start,
			`${fail_enum.name}_${name}`,
			new Type(fail_enum.name),
			call.params,
			true,
		);
		resolved.is_enum_shorthand = true;
		return resolved;
	}
	return payload;
}

/**
 * Stamp `Enum.case(args)` / `Enum.case` reads in a mono clone the way the
 * checker would: the enum-typed target, the case access typed as the enum
 * and static. A clone taken before its template was checked has none of
 * this, and the backends then lower the access as a method call on a value
 * (`_code(&BoxError, i)` in C).
 */
export function stamp_mono_enum_case_access(statements: BaseNode[], status: CheckStatus): void {
	// Untyped locals initialized from a case ctor take the enum type, as a
	// checked body's do (and their reads with them): the aarch64 backend
	// otherwise sizes the local from the bare initializer.
	const typed_locals = new Map<string, Type>();
	const visit = (node: BaseNode | undefined): void => {
		if (!node) return;
		if (node.node_type === "func") return;
		if (node.node_type === "value") {
			const v = node as ValueNode;
			const t = typed_locals.get(v.value);
			if (t && !v.type?.name) v.type = new Type(t.name);
			return;
		}
		if (node.node_type === "access") {
			const any_node = node as any;
			const target = any_node.target as BaseNode | undefined;
			const access = any_node.access as any;
			if (
				target?.node_type === "value" &&
				!(target as ValueNode).type?.name &&
				(access?.node_type === "access_func" || access?.node_type === "access_field") &&
				!access.type?.name
			) {
				const name = (target as ValueNode).value;
				const e = status.enums.findLast((x) => x.name === name && !x.is_generic);
				if (e && case_of(e, access.name)) {
					(target as ValueNode).type = new Type(e.name);
					access.type = new Type(e.name);
					if (access.node_type === "access_func") access.is_static = true;
				}
			}
		}
		for (const child of child_nodes(node)) visit(child);
		if (node.node_type === "declare") {
			const decl = node as DeclarationNode;
			const value = decl.value as any;
			if (
				!decl.type?.name &&
				value?.node_type === "access" &&
				value.access?.is_static !== false &&
				value.target?.node_type === "value" &&
				value.target.type?.name &&
				value.access?.type?.name === value.target.type.name &&
				status.enums.some((e) => e.name === value.target.type.name)
			) {
				decl.type = new Type(value.target.type.name);
				typed_locals.set(decl.name, decl.type);
			}
		}
	};
	for (const statement of statements) visit(statement);
}
