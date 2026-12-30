import add_error from "../../add_error.ts";
import { mono_type_name } from "../../build_common/mono_name.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type WhileLoopNode from "../../nodes/WhileLoopNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { is_call, is_unwrap, unwrapped } from "./declared_facts.ts";
import { expr_to_string } from "./flow_bounds.ts";
import { ungroup } from "./hoist_array_temp.ts";
import { is_moved, moved_from_key } from "./moved_variables.ts";
import { clone_type } from "./tuple_struct.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Finishers (`final func`) and the values that must reach one.
 *
 * A value ends implicitly — `#destroy` (or the automatic field cleanup) at
 * scope exit — or explicitly, by a finisher. A type with finishers and no
 * `#destroy` has no implicit ending: each value must be passed to one of its
 * finishers (or moved on: returned, passed as `mv`, deliberately discarded
 * with `_ = mv x`) on every path before it goes out of scope.
 */
export function must_end_struct(
	type: Type | undefined,
	status: CheckStatus,
): StructNode | undefined {
	if (!type?.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) {
		return undefined;
	}
	// Runs for every live binding at every scope exit: look names up in a
	// per-struct-list index instead of scanning the (large) list each time.
	const index = must_end_index(status.structs);
	if (index.size === 0) return undefined;
	const name = type.type_args?.length ? mono_type_name(type) : type.name;
	return index.get(name) ?? index.get(type.name);
}

const INDEXES = new WeakMap<StructNode[], { length: number; map: Map<string, StructNode> }>();

/** The structs (by name) that have finishers and no `#destroy`. */
function must_end_index(structs: StructNode[]): Map<string, StructNode> {
	const cached = INDEXES.get(structs);
	if (cached && cached.length === structs.length) return cached.map;
	const map = cached?.map ?? new Map<string, StructNode>();
	for (let i = cached?.length ?? 0; i < structs.length; i++) {
		const s = structs[i];
		if (s.is_class || s.is_generic) continue;
		if (!s.functions.some((f) => f.is_final)) continue;
		if (s.functions.some((f) => f.name === "#destroy")) continue;
		if (!map.has(s.name)) map.set(s.name, s);
	}
	INDEXES.set(structs, { length: structs.length, map });
	return map;
}

/** The type of the elements that must be finished, when `type` is a `List` of them. */
export function must_end_element(
	type: Type | undefined,
	status: CheckStatus,
): StructNode | undefined {
	if (!type?.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) {
		return undefined;
	}
	if (must_end_index(status.structs).size === 0) return undefined;
	if (type.name === "List") return must_end_struct(type.type_args?.[0], status);
	if (!type.name.startsWith("List_")) return undefined;
	const list = status.structs.findLast((s) => s.name === type.name && s.generic_name === "List");
	return must_end_struct(list?.source_type_args?.[0], status);
}

/** The hidden list a `for mv` loop takes its elements from. */
export const TAKEN_LIST = "__take_";

/**
 * What a value of `type` called `name` still needs, for messages: a finisher,
 * or for a list of such values, a loop that takes each one out. Undefined when
 * it can end on its own.
 */
export function must_end_how(
	type: Type | undefined,
	name: string,
	status: CheckStatus,
): { how: string; why: string } | undefined {
	const struct = must_end_struct(type, status);
	if (struct) {
		return {
			how: `finished with ${finisher_list(struct)}`,
			why: `${struct.name} has no #destroy, so it can't end on its own`,
		};
	}
	const element = must_end_element(type, status);
	if (!element) return undefined;
	return {
		how: `emptied with 'for mv x of ${name}'`,
		why: `each ${element.name} in it must be finished with ${finisher_list(element)}`,
	};
}

/** `List` methods that keep every element, or hand it to the caller. */
const KEEPS_ELEMENTS = new Set([
	"push",
	"pop",
	"remove_at",
	"remove_at_or_panic",
	"insert",
	"insert_or_panic",
	"at",
	"at_or",
	"at_or_null",
	"at_or_panic",
	"slice",
	"reverse",
	"sort",
	"sort_by",
	"contains",
	"index_of",
	"copy",
]);

/** Reject a `List` method that would drop elements that must be finished. */
export function report_dropped_elements(
	list: Type | undefined,
	method: string,
	status: CheckStatus,
	at: number,
): void {
	if (status.is_library_instance || KEEPS_ELEMENTS.has(method)) return;
	const element = must_end_element(list, status);
	if (!element) return;
	add_error(
		status,
		"value_not_finished",
		`'${method}' can't be used on a list of ${element.name}: it could drop one without finishing it --> take them out with 'pop', 'remove_at' or a 'for mv' loop`,
		at,
	);
}

/**
 * Reject reading a field of, calling a method on, or lending out a value that
 * must be finished and that a call has just made: nothing would have it
 * afterwards to finish it. (`begin().commit()` finishes it.)
 */
export function report_dropped_temporary(
	value: BaseNode,
	status: CheckStatus,
	method?: string,
): void {
	if (status.is_library_instance || must_end_index(status.structs).size === 0) return;
	value = ungroup(value);
	const call = is_unwrap(value) ? unwrapped(value) : value;
	if (!is_call(value) && !is_unwrap(value)) return;
	// (`xs.at(0)` lends an element: the list still has it.)
	const inner = call.node_type === "access" ? (call as AccessNode).access : call;
	const { borrow_return, owned_return } = inner as AccessFunctionCallNode;
	if (borrow_return && !owned_return) return;
	const type = type_from_value_node(value, status);
	const struct = must_end_struct(type, status);
	const ends = (f: FunctionNode) =>
		f.name === method && (f.is_final || (!!f.params[0]?.is_self_param && f.params[0].is_moved));
	if (struct?.functions.some(ends)) return;
	const needs = must_end_how(type, "it", status);
	if (!needs) return;
	const what = struct ? struct.name : `list of ${must_end_element(type, status)!.name}`;
	add_error(
		status,
		"value_not_finished",
		`This ${what} is dropped without being finished — keep it in a variable, so it can be ${needs.how}`,
		value.start,
	);
}

/** Reject `place = …` when what it replaces must be finished first. */
export function report_overwritten(place: BaseNode, type: Type, status: CheckStatus): void {
	if (status.is_library_instance) return;
	const text = expr_to_string(place) ?? "This value";
	const func = status.current_function as FunctionNode | undefined;
	// A constructor's stores are the first ones.
	if (func?.name === "#init" && text.startsWith("self.")) return;
	if (is_moved(text, status)) return;
	const bare = clone_type(type);
	bare.is_ref = false;
	const needs = must_end_how(bare, text, status);
	if (!needs) return;
	add_error(
		status,
		"value_not_finished",
		`'${text}' must be ${needs.how} before it is replaced — ${needs.why}`,
		place.start,
	);
}

/**
 * Leaving a `for mv` loop early drops the elements it hasn't reached, so
 * `break` out of it, or `return` from inside it, is rejected when each of them
 * must be finished.
 */
export function report_left_in_loop(
	exit: "break" | "return",
	status: CheckStatus,
	at: number,
): void {
	for (let i = status.stack.length - 1; i >= 0; i--) {
		const node = status.stack[i];
		if (node.node_type === "func") return;
		if (node.node_type !== "for" && node.node_type !== "while") continue;
		const taken = (node as WhileLoopNode).takes_from;
		const element =
			taken && must_end_element(status.values.findLast((v) => v.name === taken)?.type, status);
		if (element) {
			add_error(
				status,
				"value_not_finished",
				`This ${exit} would leave the rest of the list unfinished — each ${element.name} in it must be finished with ${finisher_list(element)}, so let the loop reach the end`,
				at,
			);
			return;
		}
		if (exit === "break") return;
	}
}

/** `commit() or rollback()` — the finishers, for messages. */
export function finisher_list(struct: StructNode): string {
	const names = [...new Set(struct.functions.filter((f) => f.is_final).map((f) => `${f.name}()`))];
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/**
 * Report every binding in `values` whose type must be ended and which isn't
 * (moved) at this exit. `except` is a name the exit itself moves on (the
 * `return x` value).
 */
export function report_unended(
	values: StackValue[],
	status: CheckStatus,
	at: number,
	exit: "scope" | "return" | "break" | "continue",
	except?: string,
): void {
	if (status.is_library_instance) return;
	const func = status.current_function as FunctionNode | undefined;
	const reported = new Set<string>();
	for (let i = values.length - 1; i >= 0; i--) {
		const v = values[i];
		if (reported.has(v.name)) continue;
		reported.add(v.name);
		if (v.name === except || v.name.startsWith("_disc_") || v.name.startsWith(TAKEN_LIST)) {
			continue;
		}
		// Borrowed bindings own nothing: bare/`ref` params, `ref` locals.
		if (v.is_param && !v.is_moved) continue;
		if (v.is_ref_binding || v.is_slot_borrow) continue;
		if (is_moved(v.name, status)) continue;
		const where =
			exit === "scope"
				? "before it goes out of scope"
				: exit === "return"
					? "before this return"
					: `before this ${exit} leaves the loop`;
		// A finisher's own `self` is what it ends — but the fields that must
		// be finished themselves have to be moved out (and finished) first.
		if (v.name === "self" && v.is_param && func?.is_final) {
			report_unended_fields(v, status, at, where);
			continue;
		}
		// `for x of make_list()` keeps its list in a hidden local.
		const is_hidden = v.name.startsWith("_list_");
		const needs = must_end_how(v.type, is_hidden ? "…" : v.name, status);
		if (!needs) continue;
		add_error(
			status,
			"value_not_finished",
			`${is_hidden ? "This list" : `'${v.name}'`} must be ${needs.how} ${where} — ${needs.why}`,
			exit === "scope" ? (v.start ?? at) : at,
		);
	}
}

function report_unended_fields(
	self: StackValue,
	status: CheckStatus,
	at: number,
	where: string,
): void {
	const name = self.type.type_args?.length ? mono_type_name(self.type) : self.type.name;
	const owner =
		status.structs.findLast((s) => s.name === name) ??
		status.structs.findLast((s) => s.name === self.type.name);
	for (const field of owner?.fields ?? []) {
		if (is_moved(`self.${field.name}`, status)) continue;
		const inner = must_end_struct(field.type, status);
		const needs = must_end_how(field.type, field.name, status);
		if (!needs) continue;
		const then = inner ? `call ${finisher_list(inner)} on it` : `loop 'for mv x of ${field.name}'`;
		add_error(
			status,
			"value_not_finished",
			`'self.${field.name}' must be finished ${where} — move it out ('const ${field.name} = mv self.${field.name}') and ${then}`,
			at,
		);
	}
}

/**
 * Whether control can never fall off the end of `statements`: the last
 * statement leaves (return / break / continue / panic / todo), or is a
 * nested block, an `if`/`else`, or a `match`/`switch` all of whose arms do.
 */
export function never_falls_through(statements: BaseNode[] | undefined): boolean {
	const last = statements?.at(-1);
	if (!last) return false;
	switch (last.node_type) {
		case "return":
		case "break":
		case "continue":
		case "panic":
		case "todo":
			return true;
		case "block":
			return never_falls_through((last as unknown as { statements: BaseNode[] }).statements);
		case "if": {
			const n = last as unknown as {
				if_branch?: { statements: BaseNode[] };
				else_branch?: { statements: BaseNode[] };
			};
			return (
				!!n.else_branch &&
				never_falls_through(n.if_branch?.statements) &&
				never_falls_through(n.else_branch.statements)
			);
		}
		case "match": {
			const n = last as unknown as {
				cases: { branch: { statements: BaseNode[] } }[];
				else_branch?: { statements: BaseNode[] };
			};
			return (
				n.cases.every((c) => never_falls_through(c.branch.statements)) &&
				(!n.else_branch || never_falls_through(n.else_branch.statements))
			);
		}
		case "switch": {
			const n = last as unknown as {
				cases: { branch: { statements: BaseNode[] } }[];
				else_branch?: { statements: BaseNode[] };
			};
			return (
				!!n.else_branch &&
				n.cases.every((c) => never_falls_through(c.branch.statements)) &&
				never_falls_through(n.else_branch.statements)
			);
		}
		default:
			return false;
	}
}

/**
 * At a branch merge: a value with no implicit ending that some falling-
 * through arms end (move) and others don't would be left unended on those
 * paths. `contributors` are the arms' moved sets, as the merge unions them
 * (the parent's own set stands for an implicit else / no-arm path).
 */
export function report_partially_ended(
	contributors: Array<Set<string> | undefined>,
	status: CheckStatus,
	at: number,
): void {
	if (contributors.length < 2 || status.is_library_instance) return;
	const somewhere = new Set<string>();
	for (const set of contributors) for (const key of set ?? []) somewhere.add(key);
	for (const key of somewhere) {
		if (contributors.every((set) => set?.has(key))) continue;
		if (status.moved_variables?.has(key)) continue;
		const { name, index } = moved_from_key(key);
		const v = name.includes(".") ? undefined : status.values[index];
		if (!v || (v.is_param && !v.is_moved)) continue;
		const struct = must_end_struct(v.type, status);
		const needs = must_end_how(v.type, name, status);
		if (!needs) continue;
		add_error(
			status,
			"value_not_finished_every_path",
			struct
				? `'${name}' is finished on some paths but not others — every path must end it with ${finisher_list(struct)} (${struct.name} has no #destroy)`
				: `'${name}' is emptied on some paths but not others — it must be ${needs.how} on every path, because ${needs.why}`,
			at,
		);
	}
}

/**
 * Where a value that must be finished may live: a local, a parameter, a
 * `List` (which must then be emptied with a `for mv` loop), or a field of a
 * struct (`holder`) whose finishers move it out and finish it. Not in another
 * container, an array slot or a nullable — nothing could finish it there yet.
 * Reports once per declaration.
 */
export function report_must_end_holder(
	type: Type | undefined,
	status: CheckStatus,
	at: number,
	holder?: StructNode,
): void {
	if (!type?.name || status.is_library_instance) return;
	// A borrow owns nothing; the library's containers are judged as a whole.
	if (type.is_ref || type.is_view || (holder?.is_library && holder.generic_name)) return;
	const element = must_end_element(type, status);
	const direct = element ?? must_end_struct(type, status);
	if (direct) {
		// A field is finished by its holder's finishers (which move it out):
		// the holder needs some, and no `#destroy` that would drop it.
		if (holder) {
			const has_destroy = holder.functions.some((f) => f.name === "#destroy");
			const has_finishers = holder.functions.some((f) => f.is_final);
			if (has_destroy || !has_finishers) {
				add_error(
					status,
					"must_finish_value_in_field",
					`${holder.name} holds a ${element ? `list of ${direct.name}` : direct.name}, which must be finished with ${finisher_list(direct)} — give ${holder.name} a 'final func' that moves it out and finishes it${has_destroy ? ", instead of a #destroy" : ""}`,
					at,
				);
			}
		}
		return;
	}
	const nested = find_nested_must_end(type, status);
	if (nested) {
		add_error(
			status,
			"must_finish_value_held",
			`A ${nested.name} can't be held in '${type_text(type)}' yet — it must be finished with ${finisher_list(nested)}, so keep it in a local, a parameter or a List`,
			at,
		);
	}
}

function find_nested_must_end(type: Type, status: CheckStatus): StructNode | undefined {
	const bare = (t: Type): Type => {
		const c = Object.assign(Object.create(Object.getPrototypeOf(t)), t) as Type;
		c.is_nullable = false;
		c.is_array = false;
		c.is_ref = false;
		c.is_view = false;
		return c;
	};
	if (type.is_nullable || type.is_array) {
		const hit = must_end_struct(bare(type), status);
		if (hit) return hit;
	}
	if (type.elem) {
		const hit = must_end_struct(type.elem, status) ?? find_nested_must_end(type.elem, status);
		if (hit) return hit;
	}
	for (const arg of type.type_args ?? []) {
		const hit = must_end_struct(arg, status) ?? find_nested_must_end(arg, status);
		if (hit) return hit;
	}
	return undefined;
}

function type_text(type: Type): string {
	const args = type.type_args?.length ? `<${type.type_args.map(type_text).join(", ")}>` : "";
	return `${type.name}${args}${type.is_array ? "[]" : ""}${type.is_nullable ? "?" : ""}`;
}
