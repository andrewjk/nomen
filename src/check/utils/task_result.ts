import type BaseNode from "../../nodes/BaseNode.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import { parse_only } from "../../parse.ts";
import { check_late_method } from "../check_function_call_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_name from "./type_name.ts";

/**
 * A fallible task's `result()` composes the task's own errors with
 * `Cancelled` (SPEC, "Fallible Tasks"): a task running an
 * `out int ! FetchError` function gives `int ! FetchError, Cancelled`, not a
 * `Result` inside a `Result`.
 *
 * The generic `Task.result()` can't say that — a generic body can't compose
 * an error set over a type parameter — so when `Task<T>` is specialized with
 * a library `Result<U, E>` / `UnitResult<E>`, its `result` method is replaced
 * by a concrete one, parsed from source and checked like any late mono
 * method:
 *
 *   pub func result = (ref self {}, mv out U ! E, Cancelled) {
 *       if self.wait_cancelled() {
 *           return Cancelled.cancelled
 *       }
 *       return self.take()!
 *   }
 *
 * `take()!` widens the task's own error into the composed set. A composed
 * `E` contributes its members; an anonymous error set (`! [.a, .b]`) can't
 * join a set, so that task keeps the generic `Result<T, Cancelled>`.
 */
export function specialize_task_result(
	mono: StructNode,
	generic: StructNode,
	arg: Type | undefined,
	status: CheckStatus,
	bindings: CheckStatus["comptime_type_bindings"],
): void {
	if (generic.name !== "Task" || !generic.is_library || !arg) return;
	const result = status.enums.find(
		(e) =>
			e.name === arg.name &&
			!!e.checked &&
			(e.template_name === "Result" || e.template_name === "UnitResult"),
	);
	if (!result?.template_args) return;
	const unit = result.template_name === "UnitResult";
	const ok = unit ? undefined : result.template_args[0];
	const err = result.template_args[unit ? 0 : 1];
	if (!err) return;
	const members = error_members(err, status);
	if (!members) return;
	// A set that already holds `Cancelled` is the result's own set: the
	// task's result passes through as is (no retag, which can't move an
	// owning error member out of its nested match yet).
	const same_set = members.includes("Cancelled");
	if (!same_set) members.push("Cancelled");

	const old_index = mono.functions.findIndex((f) => f.name === "result" && !f.is_static);
	if (old_index < 0) return;
	const old = mono.functions[old_index];

	const out = `${ok ? type_name(ok) + " " : ""}! ${members.join(", ")}`;
	const tail = same_set
		? "return self.take()"
		: composed_cases(err, status)
			? retag_tail(unit, composed_cases(err, status)!)
			: unit
				? "self.take()!"
				: "return self.take()!";
	const source = `struct __TaskResult {
	pub func result = (ref self {}, mv out ${out}) {
		if self.wait_cancelled() {
			return Cancelled.cancelled
		}
		${tail}
	}
}
`;
	const parsed = parse_only(source);
	if (parsed.errors.length) return;
	const holder = (parsed.root as unknown as { statements: BaseNode[] }).statements.find(
		(s) => s.node_type === "struct",
	) as StructNode | undefined;
	const fn = holder?.functions.find((f) => f.name === "result") as FunctionNode | undefined;
	if (!fn) return;

	// A composed set names each case after its member enum's SOURCE name
	// (`case .FetchError(e)`); a function-local member is spelled by its
	// label above, so name its case as the declaration does.
	for (const arg of fn.return_type?.type_args ?? []) {
		if (!arg.is_composed_error_set) continue;
		for (const c of arg.enum_cases ?? []) {
			const member = status.enums.find((e) => e.name === c.types?.[0]?.name);
			if (member && is_local(member) && member.source_name) c.name = member.source_name;
		}
	}
	restamp(fn, old);
	fn.doc = old.doc;
	fn.is_library = true;
	const self_param = fn.params.find((p) => p.is_self_param);
	if (self_param) self_param.type = new Type(mono.name);
	mono.functions[old_index] = fn;
	check_late_method(fn, mono, status, bindings);
}

/** The case names of a composed error set, or undefined for a single error enum. */
function composed_cases(err: Type, status: CheckStatus): string[] | undefined {
	const en = status.enums.find((e) => e.name === err.name) as EnumNode | undefined;
	return en?.is_composed_error_set ? en.cases.map((c) => c.name) : undefined;
}

/**
 * `!` can't widen one set into a larger one, so a composed task error is
 * unpacked by hand: each member returns on its own and widens into the
 * flattened set.
 */
function retag_tail(unit: boolean, cases: string[]): string {
	const ok = unit ? "case .ok {\n\t\t\t}" : "case .ok(v) {\n\t\t\t\treturn v\n\t\t\t}";
	const arms = cases
		.map((c) => `\t\t\t\tcase .${c}(x) {\n\t\t\t\t\treturn x\n\t\t\t\t}`)
		.join("\n");
	return `match self.take() {
			${ok}
			case .fail(e) {
				match e {
${arms}
				}
			}
		}`;
}

/** The error enums a task's error type spells, or undefined if it can't compose. */
function error_members(err: Type, status: CheckStatus): string[] | undefined {
	const en = status.enums.find((e) => e.name === err.name) as EnumNode | undefined;
	if (!en) return undefined;
	if (en.is_composed_error_set) {
		return en.cases.map((c) => {
			const t = c.params[0]?.type;
			return t ? type_name(t) : c.name;
		});
	}
	// An anonymous error set is its own generated enum, which can't join a set.
	if (en.name === "anon_enum" || en.name.startsWith("_AnonEnum_")) return undefined;
	// A function-local enum is spelled by its unique label: the composed
	// method is checked outside the declaring body.
	return [is_local(en) ? en.name : (en.source_name ?? en.name)];
}

/** Whether an enum is declared in a function body (labelled by gather). */
function is_local(en: EnumNode): boolean {
	return !!(en as { emission_scope?: string }).emission_scope;
}

/** Give the parsed method the source position and file of the one it replaces. */
function restamp(node: unknown, at: BaseNode): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const n of node) restamp(n, at);
		return;
	}
	const n = node as Record<string, unknown>;
	const src = at as unknown as Record<string, unknown>;
	if (typeof n.node_type === "string") {
		n.start = at.start;
		if (src.file_id !== undefined) n.file_id = src.file_id;
		if (src.namespace !== undefined) n.namespace = src.namespace;
	}
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope") continue;
		const value = n[key];
		if (value && typeof value === "object") restamp(value, at);
	}
}
