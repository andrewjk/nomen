import add_error from "../../add_error.ts";
import { enum_copy_is_deep } from "../../build_common/box_clone.ts";
import { enum_payload_destroy_struct } from "../../build_common/destroy_analysis.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { SCALAR_TYPES } from "../../built_in_types.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type BlockNode from "../../nodes/BlockNode.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import RootNode from "../../nodes/RootNode.ts";
import { set_resolved_function } from "../../nodes/set_resolved_function.ts";
import Type from "../../nodes/Type.ts";
import parse_statement from "../../parse/parse_statement.ts";
import type ParseStatus from "../../parse/ParseStatus.ts";
import tokenize from "../../tokenize.ts";
import type CheckStatus from "../CheckStatus.ts";

/** The free function an enum method `name` is hoisted to. */
export function enum_method_name(enum_name: string, method: string): string {
	// Lowercase lead: a Mach-O symbol starting with `L` is an
	// assembler-local label (`LayoutLength__copy` can't be global).
	return `enum__${enum_name}__${method}`;
}

/**
 * Enum methods and derived conformances (SPEC, "Enum Methods"). An enum body
 * may declare methods — `func area = (self, out int) { ... }` — and conform
 * to traits. The backends know nothing of enum methods: each method is
 * hoisted into a free function `<Enum>__<name>` whose first parameter is the
 * enum (`self`, read-only), and `e.area()` is rewritten to that call
 * (check_access_node). Three methods are derived when the enum doesn't
 * write its own:
 *
 * - `copy` — every enum whose payloads can all be deep-copied. A `mv enum`
 *   rebuilds the active case with each owning payload copied; a plain enum
 *   copies by value.
 * - `to_string` — for `Stringable` conformers: `Shape.rect(w=1, h=2)`.
 * - `hash` — for `Hashable` conformers: the case index combined with each
 *   payload, like the struct default.
 *
 * `Equatable` needs no method: enums compare with the built-in `==`.
 *
 * The derived bodies are generated as Nomen source once the payload types
 * are known, and parsed here; every node is stamped with the enum's start so
 * an error in one points at the declaration.
 */
export function synthesize_enum_methods(
	block: BlockNode,
	status: CheckStatus,
	gather: (nodes: BaseNode[]) => void,
): void {
	const generated: FunctionNode[] = [];
	for (const stmt of block.statements) {
		if (stmt.node_type !== "enum") continue;
		const enum_node = stmt as EnumNode;
		if (enum_node.methods_hoisted) continue;
		enum_node.methods_hoisted = true;
		if (enum_node.is_generic && (enum_node.functions.length || enum_node.traits.length)) {
			add_error(
				status,
				"generic_enum_methods_unsupported",
				`methods and traits on a generic enum are not supported yet ('${enum_node.source_name ?? enum_node.name}')`,
				enum_node.start,
			);
			continue;
		}
		// Generic instantiations (`Result<string, E>`) and variable-mode case
		// monos share their template's cases: no derived methods for them.
		if (enum_node.is_generic || enum_node.template_name || enum_node.is_case_mono) continue;

		const own = new Set(enum_node.functions.map((f) => f.name));
		for (const func of enum_node.functions) {
			const hoisted = hoist_method(enum_node, func, status);
			if (hoisted) generated.push(hoisted);
		}

		const sources: string[] = [];
		if (!own.has("copy")) {
			const copy = copy_source(enum_node, status);
			if (copy) sources.push(copy);
		}
		// An `Equatable` enum's `==` / `!=` compare the payloads too
		// (check_operation_node routes them to `eq` / `ne`); any other enum's
		// `==` compares the case alone (`r == .fail(0)` asks "is it a fail?").
		const comparable = payloads_comparable(enum_node, status, new Set());
		if (
			enum_node.traits.includes("Equatable") &&
			enum_node.has_associated_data &&
			comparable &&
			!own.has("eq")
		) {
			sources.push(eq_source(enum_node));
		}
		for (const trait_name of enum_node.traits) {
			const trait = status.traits.find((t) => t.name === trait_name);
			if (!trait) {
				add_error(status, "unknown_trait", `Unknown trait: ${trait_name}`, enum_node.start);
				continue;
			}
			if (trait_name === "Stringable" && !own.has("to_string")) {
				sources.push(to_string_source(enum_node));
				continue;
			}
			if (trait_name === "Hashable" && !own.has("hash")) {
				sources.push(hash_source(enum_node));
				continue;
			}
			if (trait_name === "Equatable") {
				if (enum_node.has_associated_data && !comparable && !own.has("eq")) {
					add_error(
						status,
						"type_cannot_derive",
						`Type '${enum_node.name}' can't derive 'Equatable': a payload has no '==' — write its own 'eq'`,
						enum_node.start,
					);
				}
				continue;
			}
			for (const required of trait.functions) {
				if (!own.has(required.name)) {
					add_error(
						status,
						"type_not_conform_trait_missing",
						`Type '${enum_node.source_name ?? enum_node.name}' does not conform to trait '${trait_name}': missing required method '${required.name}'`,
						enum_node.start,
					);
				}
			}
		}
		for (const source of sources) {
			for (const func of parse_snippet(source, enum_node)) generated.push(func);
		}
	}
	if (!generated.length) return;
	block.statements.push(...generated);
	gather(generated);
}

/** Turn a body-declared method into its free function: the enum becomes an
 *  ordinary read-only first parameter named `self`. */
function hoist_method(
	enum_node: EnumNode,
	func: FunctionNode,
	status: CheckStatus,
): FunctionNode | undefined {
	const self_param = func.params[0];
	if (self_param?.is_self_param && self_param.is_ref) {
		add_error(
			status,
			"enum_method_mutates_self",
			`enum methods take 'self' read-only — an enum value can't be changed in place; return a new one instead`,
			self_param.start,
		);
		return undefined;
	}
	if (func.name.startsWith("#")) {
		add_error(
			status,
			"not_allowed_on_enum",
			`'${func.name}' is not allowed on an enum`,
			func.start,
		);
		return undefined;
	}
	if (self_param?.is_self_param) {
		self_param.is_self_param = false;
		self_param.type = new Type(enum_node.name);
	}
	func.is_static = false;
	func.enum_method_of = enum_node.name;
	func.method_name = func.name;
	func.name = enum_method_name(enum_node.name, func.name);
	stamp_declaration(func, enum_node);
	return func;
}

/** Whether a payload copies by value (no owned heap state). */
function payload_is_plain(p: ParameterNode, status: CheckStatus): boolean {
	const type = p.type;
	if (type.is_array) return false;
	if (type.name && SCALAR_TYPES.includes(type.name)) return true;
	const payload_enum = status.enums.find((e) => e.name === type.name);
	if (payload_enum) return !payload_enum.is_owning || !payload_enum.has_associated_data;
	if (type.name === "string") return false;
	return !enum_payload_destroy_struct(p, status);
}

/** The derived `copy`, or undefined when a payload can't be deep-copied. */
function copy_source(enum_node: EnumNode, status: CheckStatus): string | undefined {
	const name = enum_node.name;
	const header = `func ${enum_method_name(name, "copy")} = (${name} _self, mv out ${name})`;
	if (!enum_node.is_owning || !enum_node.has_associated_data) {
		return `${header} {\n\treturn _self\n}\n`;
	}
	if (!enum_copy_is_deep(enum_node, status)) return undefined;
	const arms: string[] = [];
	for (const c of enum_node.cases) {
		if (!c.params.length) {
			arms.push(`\t\tcase .${c.name} {\n\t\t\treturn ${name}.${c.name}\n\t\t}`);
			continue;
		}
		const args: string[] = [];
		for (const p of c.params) {
			if (payload_is_plain(p, status)) {
				args.push(p.name);
				continue;
			}
			// An owning nullable payload has no copy spelling to synthesize.
			if (p.type.is_nullable) return undefined;
			args.push(`${p.name}.copy()`);
		}
		arms.push(
			`\t\tcase .${c.name}(${c.params.map((p) => p.name).join(", ")}) {\n\t\t\treturn ${name}.${c.name}(${args.join(", ")})\n\t\t}`,
		);
	}
	// Block arms that `return`: an expression arm producing a checked
	// (error) enum value is reported as discarded.
	return `${header} {\n\tmatch _self {\n${arms.join("\n")}\n\t}\n}\n`;
}

/** Whether every payload of `enum_node` compares with `==`: scalars,
 *  strings, plain enums, comparable data enums, and `Equatable` structs. */
function payloads_comparable(enum_node: EnumNode, status: CheckStatus, seen: Set<string>): boolean {
	if (seen.has(enum_node.name)) return true;
	seen.add(enum_node.name);
	for (const c of enum_node.cases) {
		for (const p of c.params) {
			const type = p.type;
			if (type.is_array || !type.name) return false;
			if (SCALAR_TYPES.includes(type.name) || type.name === "string") continue;
			if (type.is_nullable) return false;
			const payload_enum = status.enums.find((e) => e.name === type.name);
			if (payload_enum) {
				if (payload_enum.has_associated_data && !payloads_comparable(payload_enum, status, seen))
					return false;
				continue;
			}
			const payload_struct = structs_named(status.structs, type.name).at(0);
			if (
				payload_struct &&
				!payload_struct.is_class &&
				(payload_struct.traits.includes("Equatable") ||
					payload_struct.functions.some((f) => f.name === "eq"))
			)
				continue;
			return false;
		}
	}
	return true;
}

/** The derived `eq` / `ne`: the same case, and equal payloads. */
function eq_source(enum_node: EnumNode): string {
	const name = enum_node.name;
	const multi = enum_node.cases.length > 1;
	const arms = enum_node.cases.map((c) => {
		const mine = c.params.map((p) => p.name);
		const theirs = c.params.map((p) => `other_${p.name}`);
		const test = c.params.length ? mine.map((m, i) => `${m} == ${theirs[i]}`).join(" && ") : "true";
		const pattern = (names: string[]) =>
			names.length ? `.${c.name}(${names.join(", ")})` : `.${c.name}`;
		const inner = [`\t\t\t\tcase ${pattern(theirs)} {\n\t\t\t\t\treturn ${test}\n\t\t\t\t}`];
		if (multi) inner.push(`\t\t\t\tcase _ {\n\t\t\t\t\treturn false\n\t\t\t\t}`);
		return `\t\tcase ${pattern(mine)} {\n\t\t\tmatch other {\n${inner.join("\n")}\n\t\t\t}\n\t\t}`;
	});
	const eq = `func ${enum_method_name(name, "eq")} = (${name} _self, ${name} other, out bool) {\n\tmatch _self {\n${arms.join("\n")}\n\t}\n}\n`;
	const ne = `func ${enum_method_name(name, "ne")} = (${name} _self, ${name} other, out bool) {\n\treturn !${enum_method_name(name, "eq")}(_self, other)\n}\n`;
	return eq + ne;
}

/** The derived `to_string`: `Shape.rect(w=1, h=2)`, `Shape.dot`. */
function to_string_source(enum_node: EnumNode): string {
	const name = enum_node.name;
	// Rendered as written: a body-declared enum relabelled apart (`f_Shape`)
	// still prints `Shape`.
	const shown = enum_node.source_name ?? name;
	const arms = enum_node.cases.map((c) => {
		if (!c.params.length) return `\t\tcase .${c.name} -> "${shown}.${c.name}"`;
		const fields = c.params.map((p) => `${p.name}=\\{${p.name}}`).join(", ");
		return `\t\tcase .${c.name}(${c.params.map((p) => p.name).join(", ")}) -> "${shown}.${c.name}(${fields})"`;
	});
	return `func ${enum_method_name(name, "to_string")} = (${name} _self, out string) {\n\treturn match _self {\n${arms.join("\n")}\n\t}\n}\n`;
}

/** The derived `hash`: the case index, then `acc * 31 + payload` per
 *  payload (scalars cast to `uint`, others call their own `hash`). */
function hash_source(enum_node: EnumNode): string {
	const name = enum_node.name;
	const arms = enum_node.cases.map((c, i) => {
		const lines = [`\t\t\tacc = ${i}`];
		for (const p of c.params) {
			const value =
				p.type.name && SCALAR_TYPES.includes(p.type.name) && !p.type.is_array
					? `(${p.name} as uint)`
					: `${p.name}.hash()`;
			lines.push(`\t\t\tacc = acc * 31 + ${value}`);
		}
		const pattern = c.params.length
			? `.${c.name}(${c.params.map((p) => p.name).join(", ")})`
			: `.${c.name}`;
		return `\t\tcase ${pattern} {\n${lines.join("\n")}\n\t\t}`;
	});
	return `func ${enum_method_name(name, "hash")} = (${name} _self, out uint) {\n\tvar uint acc = 0\n\tmatch _self {\n${arms.join("\n")}\n\t}\n\treturn acc\n}\n`;
}

/** Parse generated functions, with every node placed at `start`. */
export function parse_functions(source: string, start: number): FunctionNode[] {
	const root = new RootNode();
	const status: ParseStatus = {
		tokens: tokenize(source),
		source,
		i: 0,
		stack: [root],
		namespace: "",
		qualified_paths: [],
		errors: [],
	};
	parse_statement(status);
	if (status.errors.length) {
		throw new Error(
			`enum_methods: generated source failed to parse: ${status.errors[0].message}\n${source}`,
		);
	}
	const funcs = root.statements.filter((s) => s.node_type === "func") as FunctionNode[];
	for (const func of funcs) restamp_starts(func, start);
	return funcs;
}

/** Parse generated declarations and mark them as the enum's methods. */
function parse_snippet(source: string, enum_node: EnumNode): FunctionNode[] {
	const funcs = parse_functions(source, enum_node.start);
	for (const func of funcs) {
		func.enum_method_of = enum_node.name;
		func.method_name = func.name.substring(enum_method_name(enum_node.name, "").length);
		func.is_derived = true;
		func.visibility = enum_node.visibility;
		stamp_declaration(func, enum_node);
	}
	return funcs;
}

/** Carry the enum's file, namespace and library stamps onto a hoisted or
 *  generated function (parse stamps them on declarations it saw). */
function stamp_declaration(func: FunctionNode, enum_node: EnumNode): void {
	const from = enum_node as unknown as Record<string, unknown>;
	const to = func as unknown as Record<string, unknown>;
	for (const key of ["file_id", "namespace", "is_library"]) {
		if (from[key] !== undefined && to[key] === undefined) to[key] = from[key];
	}
}

/** Point every node of a generated tree at `start` (the enum declaration). */
function restamp_starts(node: unknown, start: number, seen = new Set<unknown>()): void {
	if (!node || typeof node !== "object" || seen.has(node)) return;
	seen.add(node);
	if (Array.isArray(node)) {
		for (const child of node) restamp_starts(child, start, seen);
		return;
	}
	const record = node as Record<string, unknown>;
	if (typeof record.node_type === "string" && typeof record.start === "number") {
		record.start = start;
	}
	for (const key in record) {
		if (!Object.hasOwn(record, key)) continue;
		const value = record[key];
		if (key === "scope" || key === "parent") continue;
		if (value && typeof value === "object") restamp_starts(value, start, seen);
	}
}

/**
 * Rewrite enum method calls the statement walk couldn't see as such: a
 * monomorphized generic body (`Map<Shape, int>`'s `key.hash()`) is checked
 * with its type parameters (`TK`) and only carries the concrete type once
 * the specialization substitutes it. After checking, any `x.method()` whose
 * receiver is now an enum with that method becomes the hoisted call
 * `Enum__method(x, ...)`, which every backend builds as a plain call.
 */
export function rewrite_enum_method_calls(root: BaseNode, status: CheckStatus): void {
	const methods = new Map<string, FunctionNode>();
	for (const func of status.functions) {
		if (func.enum_method_of) methods.set(func.name, func);
	}
	rewrite_and_drop_derived(root, status, methods);
}

/** Rewrite one node, its children already walked: a deferred `==` / `!=`
 *  or an `x.method()` on an enum becomes the hoisted call. True when it
 *  rewrote the node. */
function rewrite_call_node(
	node: unknown,
	record: Record<string, unknown>,
	methods: Map<string, FunctionNode>,
): boolean {
	if (record.node_type === "op") {
		// A deferred `==` / `!=` in a generic body (`keys.load(i) == key`).
		const op = node as OperationNode;
		if (op.op !== "==" && op.op !== "!=") return false;
		// A call operand (`keys.load(i)`) carries no stamped type: the
		// other side (`key`) does.
		const left_type =
			(op.left_value as { type?: Type }).type?.name !== undefined &&
			(op.left_value as { type?: Type }).type?.name !== ""
				? (op.left_value as { type?: Type }).type
				: (op.right_value as { type?: Type }).type;
		if (!left_type?.name || left_type.is_array || left_type.is_nullable) return false;
		const func = methods.get(enum_method_name(left_type.name, op.op === "==" ? "eq" : "ne"));
		if (!func) return false;
		// A container's key compare (`keys.load(i) == key` in Map/Set)
		// loads an owning enum as a deep copy that nothing frees once it
		// is a call argument: compare the slot itself (the raw bitwise
		// `load_from`) — `eq` only reads it.
		for (const side of [op.left_value, op.right_value]) {
			if (side?.node_type !== "access") continue;
			const load = (side as AccessNode).access as AccessFunctionCallNode;
			if (load.node_type === "access_func" && load.name === "load") load.name = "load_from";
		}
		const rewritten = new FunctionCallNode(op.start, func.name, func.return_type, [
			op.left_value,
			op.right_value,
		]);
		Object.assign(op, rewritten);
		Object.setPrototypeOf(op, Object.getPrototypeOf(rewritten));
		set_resolved_function(op as unknown as FunctionCallNode, func);
		return true;
	}
	if (record.node_type !== "access") return false;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_func") return false;
	const target_type = (access.target as { type?: Type }).type;
	if (!target_type?.name || target_type.is_array || target_type.is_nullable) return false;
	const call = access.access as AccessFunctionCallNode;
	const func = methods.get(enum_method_name(target_type.name, call.name));
	if (!func) return false;
	const rewritten = new FunctionCallNode(access.start, func.name, func.return_type, [
		access.target,
		...call.params,
	]);
	Object.assign(access, rewritten);
	Object.setPrototypeOf(access, Object.getPrototypeOf(rewritten));
	set_resolved_function(access as unknown as FunctionCallNode, func);
	return true;
}

/**
 * One walk does both post-check enum jobs:
 *
 * - enum method calls inside monomorphized generic bodies become hoisted
 *   calls (every reachable node, derived bodies included);
 * - derived enum methods (`copy`, `to_string`, `hash`, `eq`) are
 *   synthesized for every eligible enum, but only the ones something calls
 *   (directly, or through another live derived method — a payload enum's
 *   `copy`) are emitted.
 *
 * The walk visits each node once. A node is rewritten after its children
 * and before its name is read, so the rewritten calls count as references.
 * Derived function bodies are deferred: the GATHERING phase (the roots,
 * struct methods, and any derived function no statement list holds) only
 * reads names from nodes reachable without crossing a listed derived body;
 * the listed bodies are walked last, for the rewrite alone. That is the
 * same rewrite and the same root references the separate rewrite, collect
 * and refs walks produced (each node's rewrite is local, so visit order
 * doesn't matter).
 */
function rewrite_and_drop_derived(
	root: BaseNode,
	status: CheckStatus,
	methods: Map<string, FunctionNode>,
): void {
	const rewrite = methods.size > 0;
	const derived = new Map<string, FunctionNode>();
	const lists: BaseNode[][] = [];
	// Nodes the gathering phase visited (the root-skip set below).
	const skip = new Set<unknown>();
	// Nodes only the final rewrite-only phase visited.
	const rewrite_seen = new Set<unknown>();
	const named = new Set<string>();
	const deferred: FunctionNode[] = [];
	let in_root = true;
	let gathering = true;
	const scan_fields = (record: Record<string, unknown>): void => {
		for (const key in record) {
			if (!Object.hasOwn(record, key)) continue;
			const value = record[key];
			if (key === "scope" || key === "parent") continue;
			if (value && typeof value === "object") scan(value);
		}
	};
	const scan = (node: unknown): void => {
		// A Type holds no calls or derived functions to find.
		if (!node || typeof node !== "object" || node instanceof Type) return;
		if (skip.has(node) || rewrite_seen.has(node)) return;
		(gathering ? skip : rewrite_seen).add(node);
		if (Array.isArray(node)) {
			for (const child of node) scan(child);
			return;
		}
		const record = node as Record<string, unknown>;
		if (record.is_derived && record.enum_method_of && record.node_type === "func") {
			deferred.push(node as FunctionNode);
			return;
		}
		if (in_root && Array.isArray(record.statements)) {
			const list = record.statements as BaseNode[];
			if (list.some((s) => (s as FunctionNode).is_derived && (s as FunctionNode).enum_method_of)) {
				lists.push(list);
				for (const s of list) {
					const f = s as FunctionNode;
					if (f.is_derived && f.enum_method_of) derived.set(f.name, f);
				}
			}
		}
		scan_fields(record);
		// A rewrite adds fields (the resolved function, the return type) the
		// separate reference walk used to see: gather through them too.
		if (rewrite && rewrite_call_node(node, record, methods) && gathering) scan_fields(record);
		if (!gathering) return;
		const name = record.name;
		if (typeof name === "string" && record.node_type !== "func" && name.startsWith("enum__")) {
			named.add(name);
		}
	};
	scan(root);
	in_root = false;
	for (const struct of status.structs) scan(struct.functions);
	// Derived functions outside every list are no root-skip nodes: their
	// bodies gather like roots (and may reach further unlisted ones, hence
	// the growing loop). Listed ones wait for the rewrite-only phase.
	const listed: FunctionNode[] = [];
	for (let k = 0; k < deferred.length; k++) {
		const f = deferred[k];
		if (derived.get(f.name) === f) listed.push(f);
		else scan_fields(f as unknown as Record<string, unknown>);
	}
	// Rewrite-only: the listed derived bodies, plus whatever they alone
	// reach (derived functions found there included).
	gathering = false;
	const rewrite_from = deferred.length;
	for (const f of listed) scan_fields(f as unknown as Record<string, unknown>);
	for (let k = rewrite_from; k < deferred.length; k++) {
		const f = deferred[k];
		if (!listed.includes(f)) scan_fields(f as unknown as Record<string, unknown>);
	}
	if (!derived.size) return;
	for (const f of derived.values()) skip.add(f);
	const live = new Set<string>();
	for (const name of named) if (derived.has(name)) live.add(name);
	// Each live derived body is walked once more for the names it reaches.
	// `skip` now holds every node the gathering phase visited plus all
	// derived functions: a root-visited node only reaches names already live
	// (or, through this derived body, names this same walk finds), so the
	// walk stays inside the body instead of re-crossing the whole program
	// through resolved-function pointers. The final live set is unchanged.
	const root_skip = skip;
	const queue = [...live];
	while (queue.length) {
		const name = queue.pop()!;
		const found = new Set<string>();
		const self = derived.get(name);
		const visited = new Set<unknown>();
		const refs_from = (node: unknown): void => {
			if (!node || typeof node !== "object" || visited.has(node)) return;
			if (node !== self && root_skip.has(node)) return;
			visited.add(node);
			if (Array.isArray(node)) {
				for (const child of node) refs_from(child);
				return;
			}
			const record = node as Record<string, unknown>;
			if (
				typeof record.name === "string" &&
				record.node_type !== "func" &&
				derived.has(record.name)
			) {
				found.add(record.name);
			}
			for (const key in record) {
				if (!Object.hasOwn(record, key)) continue;
				if (key === "scope" || key === "parent") continue;
				const value = record[key];
				if (value && typeof value === "object") refs_from(value);
			}
		};
		refs_from(self);
		for (const n of found) {
			if (!live.has(n)) {
				live.add(n);
				queue.push(n);
			}
		}
	}
	for (const list of lists) {
		for (let i = list.length - 1; i >= 0; i--) {
			const f = list[i] as FunctionNode;
			if (f.is_derived && f.enum_method_of && !live.has(f.name)) list.splice(i, 1);
		}
	}
}
