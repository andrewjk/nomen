import add_error from "../../add_error.ts";
import { mono_type_name } from "../../build_common/mono_name.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";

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
	const func = status.current_function as FunctionNode | undefined;
	const reported = new Set<string>();
	for (let i = values.length - 1; i >= 0; i--) {
		const v = values[i];
		if (reported.has(v.name)) continue;
		reported.add(v.name);
		if (v.name === except || v.name.startsWith("_disc_")) continue;
		// Borrowed bindings own nothing: bare/`ref` params, `ref` locals.
		if (v.is_param && !v.is_moved) continue;
		if (v.is_ref_binding || v.is_slot_borrow) continue;
		if (status.moved_variables?.has(v.name)) continue;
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
		const struct = must_end_struct(v.type, status);
		if (!struct) continue;
		add_error(
			status,
			"value_not_finished",
			`'${v.name}' must be finished with ${finisher_list(struct)} ${where} — ${struct.name} has no #destroy, so it can't end on its own`,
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
		const inner = must_end_struct(field.type, status);
		if (!inner || status.moved_variables?.has(`self.${field.name}`)) continue;
		add_error(
			status,
			"value_not_finished",
			`'self.${field.name}' must be finished ${where} — move it out ('const ${field.name} = mv self.${field.name}') and call ${finisher_list(inner)} on it`,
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
	if (contributors.length < 2) return;
	const somewhere = new Set<string>();
	for (const set of contributors) for (const name of set ?? []) somewhere.add(name);
	for (const name of somewhere) {
		if (contributors.every((set) => set?.has(name))) continue;
		if (status.moved_variables?.has(name)) continue;
		const v = status.values.findLast((x) => x.name === name);
		if (!v || (v.is_param && !v.is_moved)) continue;
		const struct = must_end_struct(v.type, status);
		if (!struct) continue;
		add_error(
			status,
			"value_not_finished_every_path",
			`'${name}' is finished on some paths but not others — every path must end it with ${finisher_list(struct)} (${struct.name} has no #destroy)`,
			at,
		);
	}
}

/**
 * Where a value that must be finished may live: a local, a parameter, or a
 * field of a struct (`holder`) whose finishers move it out and finish it.
 * Not in a container, an array slot or a nullable — nothing could finish it
 * there yet. Reports once per declaration.
 */
export function report_must_end_holder(
	type: Type | undefined,
	status: CheckStatus,
	at: number,
	holder?: StructNode,
): void {
	if (!type?.name) return;
	const direct = must_end_struct(type, status);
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
					`${holder.name} holds a ${direct.name}, which must be finished with ${finisher_list(direct)} — give ${holder.name} a 'final func' that moves it out and finishes it${has_destroy ? ", instead of a #destroy" : ""}`,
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
			`A ${nested.name} can't be held in '${type_text(type)}' yet — it must be finished with ${finisher_list(nested)}, so keep it in a local or parameter`,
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
