import built_in_types from "../../built_in_types.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import Type from "../../nodes/Type.ts";
import { format_spec_names } from "./format_spec_arg.ts";
import { APPEND_NAMES } from "./split_append.ts";

/**
 * Dead library bodies: a whole-program compile checks and builds every
 * System library function the program links, used or not (`float`'s
 * parsing and printing methods alone are about 40 ms of checking). This
 * pass marks the library functions and methods that nothing live NAMES,
 * so the checker skips their bodies (check_function_node) and the
 * backends emit nothing for them (build_function_node, the struct method
 * loops).
 *
 * Liveness is by name, over-approximated. User code is live. A live
 * node's identifier-shaped strings and the types it names (a literal's
 * type included: `1.5` names `float`) are used names. A library function
 * is live once its name is used; a library struct (its declaration and
 * methods) and a library trait once their name is; a live struct's method
 * once its own name is used — or at once for a method the compiler calls
 * without the source naming it (a trait member, a protocol method such as
 * `to_string` or `hash`, a `#`-name). An operator names the method it calls,
 * and a format spec the `Format` functions it lowers to. Raw blocks name
 * methods by their labels (`String_concat`, `Buffer_int_push__int`), so
 * every `_`-prefix and `_`-suffix of a raw identifier counts as a name too.
 *
 * A built-in type is named by whatever can hold or make a value of it, which
 * an uncalled function's parameters can't: `StringBuilder.append(float)` waits
 * until something else names `float`, and an uncalled raw function (always
 * built) doesn't name the types in its signature. Without that, every program
 * checked the printing of decimals.
 *
 * A miss is never silent: a skipped function the build still reaches
 * leaves a reference to its label in the output, which the build reports
 * (BuildResult.skipped_reached) so the caller compiles again without
 * skipping (compile_program.ts). That is also why only functions whose
 * absence the output would show are skipped — an inline method splices
 * its body at call sites, and a raw body informs struct layout.
 */

/** Method names the compiler may call without the source spelling them. */
const PROTOCOL_NAMES = new Set([
	"append_slot_ptr",
	"at",
	"compare",
	"copy",
	"destroy",
	"drop",
	"equals",
	"get",
	"hash",
	"init",
	"iter",
	// `for [k, v] of map` walks the map's slots (check_for_loop_node), and a
	// loop item that borrows its slot takes the `_ptr` form.
	"key_at",
	"key_ptr",
	"len",
	"length",
	"next",
	"push",
	// `for x of channel` receives (check_for_loop_node).
	"receive",
	"reserve",
	"set",
	"slot_ptr",
	"to_string",
	"value_at",
	"value_ptr",
	"write",
]);

/** Instance methods the backends call on their own (lowering a push in
 *  place, boxing, destroying an element): no checked call names them. */
const BACKEND_CALLS = new Set([
	"box_clone",
	"free_payloads",
	"has",
	"init_take",
	"owning_destroy",
	"pop",
	"reclaim",
	"release",
	"set_slot_ptr",
]);

/** The method an operator calls (parse_function names `#op_add` `add`), for
 *  `a + b` and `a += b` alike. */
const OPERATOR_CALLS: Record<string, string[]> = {
	"+": ["add"],
	"-": ["sub"],
	"*": ["mul"],
	"/": ["div"],
	"%": ["mod"],
	"==": ["eq", "ne", "cmp"],
	"!=": ["eq", "ne", "cmp"],
	"<": ["cmp"],
	"<=": ["cmp"],
	">": ["cmp"],
	">=": ["cmp"],
};

const IDENT = /^[A-Za-z_]\w*$/;
const RAW_IDENT = /[A-Za-z_]\w*/g;

interface Unit {
	func: FunctionNode;
	live: boolean;
}

interface LibraryStruct {
	node: BaseNode;
	functions: FunctionNode[];
}

/**
 * Mark dead library bodies (`body_skipped`); returns how many. `raw_names`,
 * if given, collects the names the live raw blocks use (add_raw_names).
 * `entry_end` is where the entry file's text ends, if known: what that file
 * declares is live, even when it is itself a library file.
 */
export function mark_dead_library_bodies(
	root: BaseNode,
	raw_names?: Set<string>,
	entry_end = 0,
): number {
	const statements = (root as unknown as { statements?: BaseNode[] }).statements ?? [];
	const units: Unit[] = [];
	const used = new Set<string>();
	const queue: BaseNode[] = [];
	/** Units waiting for a name: functions by their own, methods of a
	 *  named struct by theirs. */
	const waiting = new Map<string, Unit[]>();
	/** What to do when a name is first used, besides the above. */
	const on_name = new Map<string, (() => void)[]>();
	/** Library structs waiting for their name. */
	const structs = new Map<string, LibraryStruct[]>();
	/** Library traits and globals waiting for their name. */
	const declarations = new Map<string, BaseNode[]>();
	// Names every trait declares: a conformer's method of that name is
	// reachable through the trait's table.
	const trait_members = new Set<string>();
	for (const st of statements) {
		if (st.node_type !== "trait") continue;
		for (const f of (st as unknown as { functions: FunctionNode[] }).functions ?? []) {
			trait_members.add(f.name);
		}
	}

	/** The built-in types in the signatures of raw functions nothing calls. */
	const uncalled = new Set<Type>();

	const push_to = <T>(map: Map<string, T[]>, name: string, item: T): void => {
		let list = map.get(name);
		if (!list) {
			list = [];
			map.set(name, list);
		}
		list.push(item);
	};
	const make_live = (unit: Unit): void => {
		if (unit.live) return;
		unit.live = true;
		queue.push(unit.func);
	};
	const new_unit = (func: FunctionNode): Unit => {
		const unit: Unit = { func, live: false };
		units.push(unit);
		return unit;
	};
	// A library struct is named: its declaration is live, and so is each
	// method whose name is used (or that the compiler calls implicitly).
	const open_struct = (s: LibraryStruct): void => {
		queue.push(s.node);
		const seen = new Set<string>();
		const overloaded = new Set<string>();
		for (const { name } of s.functions) (seen.has(name) ? overloaded : seen).add(name);
		for (const f of s.functions) {
			const unit = new_unit(f);
			const can_skip = skippable(f);
			if (is_raw(f) && !used.has(f.name)) {
				const types = signature_types(f).filter((t) => built_in_types.includes(t.name));
				for (const type of types) uncalled.add(type);
				push_to(on_name, f.name, () => types.forEach((type) => add_name(type.name)));
			}
			const consider = (): void => {
				const implicit = PROTOCOL_NAMES.has(f.name) || trait_members.has(f.name);
				if (implicit || !can_skip || used.has(f.name)) make_live(unit);
				else push_to(waiting, f.name, unit);
			};
			// An overload for a built-in type nothing has a value of.
			const absent =
				can_skip &&
				overloaded.has(f.name) &&
				f.params.find((p) => built_in_types.includes(p.type.name) && structs.has(p.type.name));
			if (absent) push_to(on_name, absent.type.name, consider);
			else consider();
		}
	};
	const add_name = (name: string): void => {
		if (used.has(name)) return;
		used.add(name);
		// An `on_<event>` handler arm polls the control's `take_<event>`
		// (check/utils/handlers.ts), and a composite's own `tick` forwards it.
		// `map.add` with a `view` key is `add_lent` (check_access_node).
		if (name === "add") add_name("add_lent");
		if (name.startsWith("on_") && name.length > 3) {
			add_name(`take_${name.slice(3)}`);
			add_name("tick");
		}
		const units_waiting = waiting.get(name);
		if (units_waiting) {
			waiting.delete(name);
			for (const unit of units_waiting) make_live(unit);
		}
		const named_structs = structs.get(name);
		if (named_structs) {
			structs.delete(name);
			for (const s of named_structs) open_struct(s);
		}
		const actions = on_name.get(name);
		if (actions) {
			on_name.delete(name);
			for (const action of actions) action();
		}
		const named = declarations.get(name);
		if (named) {
			declarations.delete(name);
			queue.push(...named);
		}
	};

	const method_nodes = new Set<BaseNode>();
	for (const st of statements) {
		const in_entry = st.start >= 0 && st.start < entry_end;
		const library = !!(st as { is_library?: boolean }).is_library && !in_entry;
		if (st.node_type === "func") {
			const func = st as unknown as FunctionNode;
			const unit = new_unit(func);
			if (!library || !skippable(func)) make_live(unit);
			else push_to(waiting, func.name, unit);
		} else if (st.node_type === "struct") {
			const functions = (st as unknown as { functions: FunctionNode[] }).functions ?? [];
			// A struct's methods are walked as units of their own; its
			// declaration walk stops at them.
			for (const f of functions) method_nodes.add(f);
			const generic = st as unknown as { is_generic?: boolean; type_params?: string[] };
			if (library && (generic.is_generic || generic.type_params?.length)) {
				// The compiler instantiates some generics (`Buffer`) without
				// the source naming them: a generic's methods are judged by
				// their own names (an instance inherits `body_skipped`).
				open_struct({ node: st, functions });
			} else if (library) {
				const name = (st as unknown as { name: string }).name;
				push_to(structs, name, { node: st, functions });
			} else {
				queue.push(st);
				for (const f of functions) make_live(new_unit(f));
			}
		} else if ((st.node_type === "trait" || st.node_type === "declare") && library) {
			push_to(declarations, (st as unknown as { name: string }).name, st);
		} else {
			queue.push(st);
		}
	}

	while (queue.length) {
		collect_names(queue.pop()!, add_name, method_nodes, uncalled, raw_names);
	}

	let count = 0;
	const mark = (func: FunctionNode): void => {
		if (!skippable(func)) return;
		func.body_skipped = true;
		// Nothing reads a skipped body (a skip that proves wrong starts again
		// from the source), so no later pass should walk it either.
		func.statements = [];
		count++;
	};
	for (const unit of units) if (!unit.live) mark(unit.func);
	// The methods of the structs nothing names.
	for (const list of structs.values()) {
		for (const s of list) for (const f of s.functions) mark(f);
	}
	return count;
}

/**
 * Whether a library generic's instance method can wait for a call before
 * its body is checked (monomorphize): only a resolved call or function
 * value reaches it, and its signature doesn't need its body. Raw code
 * calls methods by label, unseen by the checker: `raw_names` are the
 * names raw blocks use (raw_names_in, mark_dead_library_bodies).
 */
export function check_on_demand(
	func: FunctionNode,
	trait_members: ReadonlySet<string>,
	raw_names: ReadonlySet<string>[],
): boolean {
	const name = func.name;
	if (PROTOCOL_NAMES.has(name) || BACKEND_CALLS.has(name) || trait_members.has(name)) return false;
	return skippable(func, true) && !raw_names.some((names) => names.has(name));
}

/** Methods the compiler calls when a type has them, whoever declared them. */
const OPTIONAL_HOOKS = new Set([
	"compare",
	"copy",
	"destroy",
	"drop",
	"equals",
	"hash",
	"iter",
	"next",
	"to_string",
]);

/**
 * The same for a method the program adds to a library generic
 * (FunctionNode.is_extension). The library makes instances of its own
 * (`List<BigInt>`) that the program never uses, and an extension that works
 * for the program's may not for those.
 */
export function extension_on_demand(
	func: FunctionNode,
	trait_members: ReadonlySet<string>,
): boolean {
	return !OPTIONAL_HOOKS.has(func.name) && !trait_members.has(func.name) && skippable(func, true);
}

/** The names the raw blocks in `funcs` use (see add_raw_names). */
export function raw_names_in(funcs: FunctionNode[]): Set<string> {
	const names = new Set<string>();
	const add = (name: string): void => {
		names.add(name);
	};
	const stack: BaseNode[] = funcs.flatMap((f) => f.statements ?? []);
	while (stack.length) {
		const node = stack.pop()!;
		if (node.node_type === "raw") {
			const text = (node as unknown as { value?: unknown }).value;
			if (typeof text === "string") add_raw_names(text, add);
		}
		for (const child of child_nodes(node)) stack.push(child);
	}
	return names;
}

function is_raw(func: FunctionNode): boolean {
	return !!func.statements?.some((s) => s.node_type === "raw");
}

function signature_types(func: FunctionNode): Type[] {
	const types = func.params.map((p) => p.type);
	if (func.return_type) types.push(func.return_type);
	return types;
}

/** Whether a library function's body may be skipped when unnamed. */
function skippable(func: FunctionNode, raw_ok = false): boolean {
	const name = func.name;
	if (!name || !IDENT.test(name)) return false; // `#init`, operators
	if (func.is_generic || func.type_params?.length) return false;
	if (func.is_foreign || (func.is_inline && !raw_ok) || func.is_closure) return false;
	if (!func.has_body || !func.statements?.length) return false;
	// A raw body is cheap to check and build, and its presence decides the
	// owning struct's layout (struct_packing).
	if (!raw_ok && is_raw(func)) return false;
	// A body-inferred return type needs the body checked to be known.
	if (!func.return_type?.name && returns_value(func.statements)) return false;
	return true;
}

function returns_value(statements: BaseNode[]): boolean {
	const stack = [...statements];
	while (stack.length) {
		const node = stack.pop()!;
		if (node.node_type === "func") continue; // a nested function's returns
		if (node.node_type === "return" && (node as { value?: unknown }).value) return true;
		for (const child of child_nodes(node)) stack.push(child);
	}
	return false;
}

function add_type_names(type: Type, add: (name: string) => void): void {
	if (type.name) add(type.name);
	for (const arg of type.type_args ?? []) add_type_names(arg, add);
	for (const p of type.func_params ?? []) if (p.type) add_type_names(p.type, add);
	if (type.func_return_type) add_type_names(type.func_return_type, add);
}

/**
 * Every identifier-shaped string and type name under `node`, to `add`.
 * `skip` holds nodes not to enter below `node`, `skip_types` types to leave out.
 */
function collect_names(
	node: BaseNode,
	add: (name: string) => void,
	skip: Set<BaseNode>,
	skip_types: ReadonlySet<Type>,
	raw_names?: Set<string>,
): void {
	const stack: BaseNode[] = [node];
	const seen = new Set<BaseNode>();
	while (stack.length) {
		const n = stack.pop()!;
		if (seen.has(n)) continue;
		seen.add(n);
		const record = n as unknown as Record<string, unknown>;
		for (const key in record) {
			if (key === "parent" || key === "scope") continue;
			// A function's own name declares it; it names nothing else.
			if (n === node && (key === "name" || key === "label_name")) continue;
			const value = record[key];
			if (value instanceof Type) {
				if (!skip_types.has(value)) add_type_names(value, add);
				continue;
			}
			if (Array.isArray(value)) {
				// Type lists (`type_args`) and name lists (a struct's `traits`).
				for (const item of value) {
					if (item instanceof Type) add_type_names(item, add);
					else if (typeof item === "string" && IDENT.test(item)) add(item);
				}
				continue;
			}
			if (typeof value !== "string") continue;
			if (key === "op" || key === "operator") {
				for (const name of OPERATOR_CALLS[value.replace(/(?<=^[-+*/%])=$/, "")] ?? []) add(name);
				continue;
			}
			if (n.node_type === "raw" && key === "value") {
				add_raw_names(value, (name) => {
					raw_names?.add(name);
					add(name);
				});
			} else if (IDENT.test(value)) {
				add(value);
			}
		}
		for (const spec of (n as Partial<FunctionCallNode>).format_specs ?? []) {
			if (spec) for (const name of format_spec_names(spec)) add(name);
		}
		// `sb.append("\{x:.2}")` appends each piece (split_append.ts).
		if (n.node_type === "access_func" && (n as AccessFunctionCallNode).name === "append") {
			const value = (n as AccessFunctionCallNode).params[0] as FunctionCallNode | undefined;
			if (value?.node_type === "func_call" && value.name.startsWith("_string_interpolate_")) {
				for (const name of APPEND_NAMES) add(name);
			}
		}
		for (const child of child_nodes(n)) {
			if (!skip.has(child)) stack.push(child);
		}
	}
}

/** The names a raw block's identifiers may spell: each identifier, and
 *  for a label (`Buffer_int_push__int`) its `_`-prefixes (`Buffer`,
 *  `Buffer_int`) and `_`-suffixes (`int_push`, `push`). */
function add_raw_names(text: string, add: (name: string) => void): void {
	for (const m of text.matchAll(RAW_IDENT)) {
		add(m[0]);
		// An overload's parameter types follow a double underscore.
		const ident = m[0].replace(/^_+/, "");
		const dbl = ident.indexOf("__");
		const label = dbl > 0 ? ident.slice(0, dbl) : ident;
		add(label);
		for (let i = label.indexOf("_"); i >= 0; i = label.indexOf("_", i + 1)) {
			if (i > 0) add(label.slice(0, i));
			if (i + 1 < label.length) add(label.slice(i + 1));
		}
	}
}
