import add_error from "../../add_error.ts";
import {
	get_built_in_type,
	is_built_in_type,
	is_float_type,
	is_int_type,
	is_signed_int_type,
	type_bits,
} from "../../built_in_types.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import BranchNode from "../../nodes/BranchNode.ts";
import CastNode from "../../nodes/CastNode.ts";
import { is_ast_node } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type EnumNode from "../../nodes/EnumNode.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import type ForLoopNode from "../../nodes/ForLoopNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import IfElseNode from "../../nodes/IfElseNode.ts";
import type NamedTypeNode from "../../nodes/NamedTypeNode.ts";
import OperationNode, { type Operator } from "../../nodes/OperationNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import ReturnNode from "../../nodes/ReturnNode.ts";
import type RootNode from "../../nodes/RootNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { named_slot_struct } from "./generic_arg_wrap.ts";
import is_visible from "./is_visible.ts";
import { namespace_rank } from "./namespaces.ts";
import { matches_qualifier } from "./resolve_declared_type.ts";

/** One comparison of a named type's constraint, the value on the left. */
interface Term {
	op: Operator;
	/** The number it is compared with, as a literal. */
	limit: string;
	/** Whether it is about a string's `length` rather than the value. */
	of_length: boolean;
}

/** A named type with what it expands to. */
interface NamedType {
	node: NamedTypeNode;
	base: string;
	terms: Term[];
	/** The functions `Month.check` calls, for library and for program code. */
	checks: Map<boolean, string>;
	/** The structs that hold one as an element: `Month`, and `Month?`. */
	slots: Map<boolean, string>;
}

/** Where a reference is written, for finding what it names. */
interface Context {
	namespace?: string;
	file_id?: number;
	is_library: boolean;
	/** Names that mean something else here: type parameters, and the
	 *  variables and types declared in the enclosing function. */
	shadowed: ReadonlySet<string>;
}

const FLIPPED: Partial<Record<Operator, Operator>> = {
	"<": ">",
	"<=": ">=",
	">": "<",
	">=": "<=",
	"!=": "!=",
};

const TYPE_DECLARATIONS = new Set(["struct", "enum", "bitset", "trait"]);

/**
 * Replace every named type (`type Month = uint8: self >= 1 && self <= 12`) with
 * its base type, and give what holds the value the constraint: `Month m` becomes
 * `uint8 m: m >= 1 && m <= 12`. A named type is proved and trusted exactly where
 * an inline constraint is, because after this pass it is one.
 *
 * An element (`List<Month>`, `Month[]`, `[Month, int]`, an enum's payload) has no
 * constraint of its own, so it is held in a generated struct whose one field has
 * it: `struct _Wrap_Month_uint8 { var uint8 value: value >= 1 && value <= 12 }`.
 * The checker already puts an `int?` element in such a struct, and takes it out
 * again, without the program seeing it (generic_arg_wrap.ts). So each value put in
 * is proved as a field is, and each one read has the constraint as a fact.
 *
 * Anywhere else (`n as Month`, a function type) nothing would check the values, so
 * it is an error rather than the base type under another name.
 */
export function expand_named_types(root: RootNode, status: CheckStatus): void {
	const declared = root.statements.filter((n) => n.node_type === "named_type") as NamedTypeNode[];
	if (declared.length === 0) return;
	root.named_types = declared;
	root.named_type_uses = [];
	root.statements = root.statements.filter((n) => n.node_type !== "named_type");
	new Expander(root, status).run(declared);
}

class Expander {
	private types = new Map<string, NamedType[]>();
	private nodes = new Map<string, NamedTypeNode[]>();
	/** The other top-level types, by name: a nearer one hides a named type. */
	private others = new Map<string, BaseNode[]>();
	private consts = new Map<string, DeclarationNode[]>();
	private function_names = new Set<string>();
	private resolving = new Set<NamedTypeNode>();
	private resolved = new Map<NamedTypeNode, NamedType | undefined>();
	private seen = new Set<object>();
	private reported = new Set<string>();
	private added: BaseNode[] = [];
	private slot_names = new Set<string>();

	constructor(
		private root: RootNode,
		private status: CheckStatus,
	) {}

	run(declared: NamedTypeNode[]): void {
		for (const node of this.root.statements) {
			const name = (node as { name?: string }).name;
			if (!name) continue;
			if (TYPE_DECLARATIONS.has(node.node_type)) push(this.others, name, node);
			else if (node.node_type === "func") this.function_names.add(name);
			else if (node.node_type === "declare") push(this.consts, name, node as DeclarationNode);
		}
		for (const node of declared) {
			if (this.is_name_free(node)) push(this.nodes, node.name, node);
		}
		for (const node of declared) {
			const named = this.resolve(node);
			if (named) push(this.types, node.name, named);
		}
		// Library code can only name a library type.
		const in_library = declared.some((node) => node.is_library);
		const context: Context = { is_library: false, shadowed: new Set() };
		for (const node of this.root.statements) {
			if (!in_library && (node as { is_library?: boolean }).is_library) continue;
			this.visit(node, { ...context, namespace: this.root.namespace, file_id: this.root.file_id });
		}
		this.root.statements.push(...this.added);
	}

	private is_name_free(node: NamedTypeNode): boolean {
		const { name } = node;
		const same_place = (n: BaseNode) =>
			(n as { namespace?: string }).namespace === (node as { namespace?: string }).namespace;
		const taken =
			is_built_in_type(name) ||
			this.others.get(name)?.some(same_place) ||
			this.nodes.get(name)?.some(same_place);
		if (taken) {
			add_error(
				this.status,
				"named_type_already_declared",
				`Type already declared: ${name}`,
				node.name_start,
			);
		}
		return !taken;
	}

	/** What a declaration expands to, or undefined once its problem is reported. */
	private resolve(node: NamedTypeNode): NamedType | undefined {
		if (this.resolved.has(node)) return this.resolved.get(node);
		if (this.resolving.has(node)) {
			add_error(
				this.status,
				"named_type_base",
				`Named type '${node.name}' is defined in terms of itself`,
				node.name_start,
			);
			return undefined;
		}
		this.resolving.add(node);
		const named = this.expand_declaration(node);
		this.resolving.delete(node);
		this.resolved.set(node, named);
		return named;
	}

	private expand_declaration(node: NamedTypeNode): NamedType | undefined {
		const base = node.base_type;
		const context = this.context_of(node, { is_library: false, shadowed: new Set() });
		const start = base.start ?? node.start;
		let name = base.name;
		let inherited: Term[] = [];
		const parent = this.nodes.has(name) ? this.find(name, base.qualifier, context) : undefined;
		if (parent) {
			const outer = this.resolve(parent);
			if (!outer) return undefined;
			this.record_use(parent, start);
			name = outer.base;
			inherited = outer.terms;
		}
		const is_plain =
			!has_shape(base) && !base.is_nullable && (is_numeric(name) || name === "string");
		if (!is_plain) {
			add_error(
				this.status,
				"named_type_base",
				`Named type '${node.name}' needs a number type or 'string' as its base`,
				start,
			);
			return undefined;
		}
		const own = this.terms_of(node.constraint!, name, context);
		if (!own) return undefined;
		const terms = [...inherited, ...own];
		if (has_no_values(name, terms)) {
			add_error(
				this.status,
				"named_type_has_no_values",
				`No '${name}' satisfies the constraint of '${node.name}': ${terms.map(term_text).join(" && ")}`,
				node.constraint!.start,
			);
			return undefined;
		}
		return { node, base: name, terms, checks: new Map(), slots: new Map() };
	}

	private terms_of(node: BaseNode, base: string, context: Context): Term[] | undefined {
		if (node.node_type === "grouped") {
			return this.terms_of((node as GroupedNode).value, base, context);
		}
		if (node.node_type === "op") {
			const op = node as OperationNode;
			if (op.op === "&&") {
				const left = this.terms_of(op.left_value, base, context);
				const right = this.terms_of(op.right_value, base, context);
				return left && right && [...left, ...right];
			}
			const term = this.comparison(op, base, context);
			if (term) return [term];
		}
		add_error(
			this.status,
			"named_type_constraint",
			`A named type's constraint can't use '${expression_to_source(node) || "this expression"}'\n  It compares ${
				base === "string" ? "'self.length'" : "'self'"
			} with numbers, using '<', '<=', '>'${is_float_type(base) ? " or '>='" : ", '>=' or '!= 0'"}, joined by '&&'`,
			node.start,
		);
		return undefined;
	}

	private comparison(op: OperationNode, base: string, context: Context): Term | undefined {
		if (!FLIPPED[op.op]) return undefined;
		const on_left = this.is_subject(op.left_value, base);
		if (!on_left && !this.is_subject(op.right_value, base)) return undefined;
		const of_length = base === "string";
		const limit = this.number(
			on_left ? op.right_value : op.left_value,
			is_float_type(base),
			context,
		);
		if (limit === undefined) return undefined;
		// (Nothing proves `!=` of a float, or of any other number.)
		if (op.op === "!=" && (is_float_type(base) || Number(limit) !== 0)) return undefined;
		return { op: on_left ? op.op : FLIPPED[op.op]!, limit, of_length };
	}

	private is_subject(node: BaseNode, base: string): boolean {
		if (base !== "string") return is_self(node);
		const access = node as AccessNode;
		return (
			node.node_type === "access" &&
			is_self(access.target) &&
			access.access.node_type === "access_field" &&
			(access.access as AccessFieldNode).name === "length"
		);
	}

	/** A number known here: a literal, a top-level `const` holding one, or
	 *  arithmetic on those. Integers stay within what the checker counts in. */
	private number(node: BaseNode, is_float: boolean, context: Context): string | undefined {
		if (node.node_type === "grouped") {
			return this.number((node as GroupedNode).value, is_float, context);
		}
		if (node.node_type === "value") {
			const text = (node as ValueNode).value;
			if (/^[+-]?\d+$/.test(text)) {
				return Number.isSafeInteger(Number(text)) ? String(BigInt(text)) : undefined;
			}
			if (is_float && /^[+-]?\d+\.\d+$/.test(text)) return text;
			const found = nearest(this.consts.get(text), context, this.status);
			if (found?.declaration !== "const" || found.value?.node_type !== "value") return undefined;
			if (!/^[+-]?\d/.test((found.value as ValueNode).value)) return undefined;
			return this.number(found.value, is_float, context);
		}
		if (node.node_type !== "op") return undefined;
		const { op, left_value, right_value } = node as OperationNode;
		const left = this.number(left_value, false, context);
		const right = this.number(right_value, false, context);
		if (left === undefined || right === undefined) return undefined;
		const [a, b] = [Number(left), Number(right)];
		const result = op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : NaN;
		return Number.isSafeInteger(result) ? String(result) : undefined;
	}

	private context_of(node: BaseNode, outer: Context): Context {
		const n = node as { namespace?: string; file_id?: number; is_library?: boolean };
		if (n.namespace === undefined) return outer;
		return {
			...outer,
			namespace: n.namespace,
			file_id: n.file_id,
			is_library: n.is_library ?? outer.is_library,
		};
	}

	/**
	 * The named type `name` means at a place, or undefined when it means
	 * something else (or nothing). Reports one the place can't use.
	 */
	private find(
		name: string,
		qualifier: string | undefined,
		context: Context,
		start?: number,
	): NamedTypeNode | undefined {
		const named = this.nodes.get(name);
		if (!named || (!qualifier && context.shadowed.has(name))) return undefined;
		const candidates: BaseNode[] = [...named, ...(this.others.get(name) ?? [])];
		const matching = qualifier
			? candidates.filter((n) => matches_qualifier(n.namespace, qualifier))
			: candidates;
		const found = nearest(matching, context, this.status, true);
		if (found?.node_type !== "named_type") return undefined;
		const node = found as NamedTypeNode;
		if (start !== undefined) this.check_access(node, matching, qualifier, context, start);
		return node;
	}

	private check_access(
		node: NamedTypeNode,
		candidates: BaseNode[],
		qualifier: string | undefined,
		context: Context,
		start: number,
	): void {
		const { status } = this;
		if (node.namespace === undefined || context.namespace === undefined) return;
		const imports = imports_of(context, status);
		const roots = status.package_roots;
		if (!is_visible(node.namespace, node.visibility, context.namespace, imports, roots)) {
			const key = `${node.name}@${context.file_id}`;
			if (this.reported.has(key)) return;
			this.reported.add(key);
			if (node.visibility === "pub") {
				add_error(
					status,
					"namespace_not_imported",
					`Namespace ${node.namespace} is not imported: ${node.name} --> add 'import ${node.namespace}' to this file`,
					start,
				);
			} else {
				const kind = node.visibility;
				add_error(status, "cannot_access_type", `Can't access ${kind} type: ${node.name}`, start);
			}
			return;
		}
		if (qualifier) return;
		const place = { ns: context.namespace, imports, roots };
		const rank = namespace_rank(node.namespace, place);
		const tied = candidates.find((n) => {
			const other = n as NamedTypeNode;
			return (
				n !== node &&
				namespace_rank(other.namespace, place) === rank &&
				is_visible(other.namespace, other.visibility, context.namespace, imports, roots)
			);
		}) as NamedTypeNode | undefined;
		if (!tied) return;
		add_error(
			status,
			"ambiguous_name",
			`'${node.name}' is ambiguous: it is a type in both ${node.namespace} and ${tied.namespace} — qualify it (\`${node.namespace}::${node.name}\`)`,
			start,
		);
	}

	private visit(value: unknown, context: Context): void {
		if (!value || typeof value !== "object" || this.seen.has(value)) return;
		this.seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) this.visit(item, context);
			return;
		}
		if (value instanceof Type) {
			this.reject_type(value, context);
			return;
		}
		if (value instanceof Map || value instanceof Set) return;
		if (is_ast_node(value)) {
			context = this.context_of(value, context);
			context = this.scope_of(value, context);
			this.expand_node(value, context);
		}
		for (const key of Object.keys(value)) {
			if (key === "parent" || key === "scope") continue;
			const inner = (value as Record<string, unknown>)[key];
			if (inner && typeof inner === "object") this.visit(inner, context);
		}
	}

	/** Names a node declares for what is inside it. */
	private scope_of(node: BaseNode, context: Context): Context {
		const names = [...((node as { type_params?: string[] }).type_params ?? [])];
		if (node.node_type === "func") {
			for (const p of (node as FunctionNode).params) names.push(p.name);
			for (const name of declared_in(node as FunctionNode)) names.push(name);
		}
		const hiding = names.filter((name) => this.nodes.has(name));
		if (hiding.length === 0) return context;
		return { ...context, shadowed: new Set([...context.shadowed, ...hiding]) };
	}

	private expand_node(node: BaseNode, context: Context): void {
		for (const arg of (node as { type_args?: Type[] }).type_args ?? []) {
			if (!has_shape(arg)) this.hold_in_slot(arg, context);
		}
		switch (node.node_type) {
			case "func":
				this.expand_function(node as FunctionNode, context);
				break;
			case "declare": {
				const decl = node as DeclarationNode;
				if (!decl.name || decl.comptime_name || decl.is_ref_binding || decl.is_view_keyword) break;
				if (decl.declaration !== "const" && decl.declaration !== "var") break;
				decl.constraint = this.expand_holder(decl.type, decl.name, decl.constraint, context);
				break;
			}
			case "access":
				this.expand_check(node as AccessNode, context);
				break;
			case "enum":
				for (const { params } of (node as EnumNode).cases) {
					for (const { type } of params) {
						if (type && !has_shape(type)) this.hold_in_slot(type, context);
					}
				}
				break;
			case "cast": {
				const type = (node as CastNode).target_type;
				const named = this.named(type, context);
				if (!named) break;
				const { name } = named.node;
				const value = expression_to_source((node as CastNode).value) || "value";
				this.reject(
					type,
					named,
					`A cast doesn't check a constraint, so it can't make a '${name}' --> use '${name}.check(${value})', which gives a '${name}?'`,
				);
				break;
			}
			case "func_call": {
				const call = node as FunctionCallNode;
				if (this.function_names.has(call.name)) break;
				const found = this.find(call.name, call.qualifier, context, call.start);
				if (!found) break;
				this.record_use(found, call.start);
				const value = call.params[0] ? expression_to_source(call.params[0]) : "value";
				this.report(
					`'${call.name}' has no constructor: a value that breaks its constraint would have to stop the program --> use '${call.name}.check(${value})', which gives a '${call.name}?'`,
					call.start,
				);
				const named = this.resolve(found);
				// (As a value of the base type it causes no second error.)
				if (named && call.params.length === 1) this.become_cast(call, named);
				break;
			}
			case "value": {
				const value = node as ValueNode;
				const found = this.find(value.value, value.qualifier, context, value.start);
				if (!found) break;
				this.record_use(found, value.start);
				this.report(
					`A named type can't be used as a value or a type argument: ${value.value}\n  Nothing would check its constraint there --> use its base type, '${found.base_type.name}'`,
					value.start,
				);
				value.value = "0";
				break;
			}
		}
	}

	private become_cast(call: FunctionCallNode, named: NamedType): void {
		const value = call.params[0];
		replace_node(call, new CastNode(call.start, value, new Type(named.base)));
	}

	private expand_function(func: FunctionNode, context: Context): void {
		// (A function value is called through its type, which has no constraints.)
		if (func.is_closure || !func.name) return;
		for (const param of func.params) {
			if (param.is_variadic || param.comptime_name || !param.type) continue;
			this.seen.add(param);
			// (What a `ref` leaves in the caller's variable is proved too.)
			const { is_ref } = param.type;
			param.type.is_ref = undefined;
			param.constraint = this.expand_holder(param.type, param.name, param.constraint, context);
			param.type.is_ref = is_ref;
			// The rest of the parameter: its default, its constraint.
			for (const key of Object.keys(param)) {
				if (key === "parent" || key === "scope") continue;
				const inner = (param as unknown as Record<string, unknown>)[key];
				if (inner && typeof inner === "object") this.visit(inner, context);
			}
		}
		const result = func.return_type;
		if (!result) return;
		const slot =
			(func.returns_result || result.is_result_form) &&
			result.name === "Result" &&
			result.type_args?.length === 2
				? result.type_args[0]
				: result;
		func.return_constraint = this.expand_holder(slot, "out", func.return_constraint, context);
	}

	/** The constraint of something of type `type` called `name`, whose type
	 *  becomes the base type when it is a named one. */
	private expand_holder(
		type: Type,
		name: string,
		constraint: BaseNode | undefined,
		context: Context,
	): BaseNode | undefined {
		if (!type || has_shape(type)) return constraint;
		const named = this.named(type, context);
		if (!named) return constraint;
		const start = type.start ?? named.node.start;
		type.name = named.base;
		type.qualifier = undefined;
		type.named_type = named.node.name;
		this.seen.add(type);
		// (Its declaration was wrong, which has been reported.)
		if (!named.terms.length) return constraint;
		const full = constraint_for(named.terms, name, start);
		return constraint ? new OperationNode(constraint.start, "&&", full, constraint) : full;
	}

	/** The named type `type` itself names, reporting one out of reach. */
	private named(type: Type, context: Context): NamedType | undefined {
		const start = type.start ?? 0;
		const node = this.find(type.name, type.qualifier, context, start);
		if (!node) return undefined;
		this.record_use(node, start);
		return (
			this.resolve(node) ?? {
				node,
				base: node.base_type.name,
				terms: [],
				checks: new Map(),
				slots: new Map(),
			}
		);
	}

	/** Make an element's type, if it is a named one, the struct that holds one. */
	private hold_in_slot(type: Type, context: Context): void {
		const named = this.named(type, context);
		if (!named) return;
		type.name = this.slot(named, !!type.is_nullable);
		type.qualifier = undefined;
		type.is_nullable = undefined;
	}

	/**
	 * The struct that holds an element, made on first use. Its name has the base type
	 * in it, so what it stands for is the same in every program.
	 */
	private slot({ node, base, terms, slots }: NamedType, is_nullable: boolean): string {
		const existing = slots.get(is_nullable);
		if (existing) return existing;
		const start = node.start;
		const inner = new Type(base);
		inner.is_nullable = is_nullable || undefined;
		inner.named_type = node.name;
		const stem = `_Wrap_${node.name}_${base}${is_nullable ? "_opt" : ""}`;
		let name = stem;
		for (let i = 2; this.slot_names.has(name); i++) name = `${stem}_${i}`;
		this.slot_names.add(name);
		slots.set(is_nullable, name);
		const struct = named_slot_struct(name, inner, start);
		(struct.fields[0] as DeclarationNode).constraint = terms.length
			? constraint_for(terms, "value", start)
			: undefined;
		// It is a key where its base is one, and in the same order.
		const base_struct = this.others.get(base)?.find((n) => n.node_type === "struct");
		for (const trait of (base_struct as StructNode | undefined)?.traits ?? []) {
			if (trait === "Hashable" || trait === "Equatable") struct.traits.push(trait);
		}
		if (!is_nullable && base !== "bool" && get_built_in_type(base)) {
			struct.functions.push(comparison_of(name, start));
		}
		this.added.push(struct);
		return name;
	}

	/** Report every named type in a type nothing would check it in. */
	private reject_type(type: Type, context: Context): void {
		if (type.is_array || type.is_view) this.hold_in_slot(type, context);
		const named = this.named(type, context);
		if (named) {
			const { name } = named.node;
			this.reject(
				type,
				named,
				`'${name}' can't be the type of a cast, a function type or a variadic parameter\n  Nothing would check its constraint here --> use its base type, '${named.base}', and '${name}.check' where a value is read`,
			);
		}
		if (type.case_enum && this.nodes.has(type.case_enum)) {
			const found = this.find(type.case_enum, type.qualifier, context, type.start);
			if (found) this.report(`Named type '${type.case_enum}' has no cases`, type.start ?? 0);
		}
		const elements = [
			...(type.type_args ?? []),
			...(type.tuple_types ?? []),
			...(type.enum_cases ?? []).flatMap((c) => c.types),
		];
		for (const element of elements) if (!has_shape(element)) this.hold_in_slot(element, context);
		const parts: unknown[] = [
			type.type_args,
			type.tuple_types,
			type.elem,
			type.length,
			type.func_params,
			type.func_return_type,
			...(type.enum_cases ?? []).map((c) => c.types),
		];
		for (const part of parts) this.visit(part, context);
	}

	private reject(type: Type, named: NamedType, message: string): void {
		this.report(message, type.start ?? 0);
		type.name = named.base;
		type.qualifier = undefined;
	}

	private report(message: string, start: number): void {
		const key = `position@${start}`;
		if (this.reported.has(key)) return;
		this.reported.add(key);
		add_error(this.status, "named_type_not_allowed_here", message, start);
	}

	private record_use(node: NamedTypeNode, start: number): void {
		this.root.named_type_uses!.push({ start, type: node });
	}

	/** `Month.check(n)` becomes a call of the function that checks. */
	private expand_check(access: AccessNode, context: Context): void {
		const target = access.target as ValueNode;
		if (target.node_type !== "value") return;
		const found = this.find(target.value, target.qualifier, context, target.start);
		if (!found) return;
		this.record_use(found, target.start);
		this.seen.add(target);
		const call = access.access as AccessFunctionCallNode;
		if (call.node_type !== "access_func" || call.name !== "check") {
			const member = (call as { name?: string }).name;
			this.report(
				`Named type '${found.name}' has no '${member}': it only has 'check'`,
				call.start ?? target.start,
			);
			// (So the name isn't reported again as an unknown value.)
			replace_node(access, new ValueNode(target.start, "0"));
			return;
		}
		const named = this.resolve(found);
		if (!named) return;
		const name = this.check_function(named, context.is_library);
		const { params, param_names } = call;
		const replacement = new FunctionCallNode(target.start, name, undefined, params);
		replacement.param_names = param_names;
		replace_node(access, replacement);
	}

	/**
	 * The function `Month.check` calls, made on first use:
	 *
	 *   func Month_check = (int value, out uint8?: out >= 1 && out <= 12) {
	 *       if value >= 1 && value <= 12 { return value as uint8 }
	 *       return null
	 *   }
	 *
	 * A small integer type takes an `int`, so a number that doesn't fit the
	 * type is outside the constraint rather than wrapped into it.
	 */
	private check_function(named: NamedType, is_library: boolean): string {
		const existing = named.checks.get(is_library);
		if (existing) return existing;
		const { node, base } = named;
		let name = `${node.name}_check`;
		while (this.function_names.has(name)) name += "_";
		this.function_names.add(name);
		named.checks.set(is_library, name);

		const start = node.start;
		const narrow = is_int_type(base) && type_bits(base) < 64;
		const terms = narrow ? [...range_terms(base), ...named.terms] : named.terms;
		const value = () => new ValueNode(start, "value");
		const result = narrow ? new CastNode(start, value(), new Type(base)) : value();
		const out = new Type(base);
		out.is_nullable = true;
		const func = new FunctionNode(
			start,
			"pub",
			name,
			out,
			[new ParameterNode(start, "value", new Type(narrow ? "int" : base))],
			[
				new IfElseNode(
					start,
					constraint_for(terms, "value", start),
					new BranchNode(start, [new ReturnNode(start, result)]),
				),
				new ReturnNode(start, new ValueNode(start, "null")),
			],
		);
		func.has_body = true;
		func.has_return = true;
		func.is_static = true;
		func.is_library = is_library || undefined;
		func.return_constraint = constraint_for(named.terms, "out", start);
		this.added.push(func);
		return name;
	}
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}

/** Turn a node into another kind in place: its parent may hold it anywhere. */
function replace_node(node: BaseNode, replacement: BaseNode): void {
	for (const key of Object.keys(node)) delete (node as unknown as Record<string, unknown>)[key];
	Object.setPrototypeOf(node, Object.getPrototypeOf(replacement));
	Object.assign(node, replacement);
}

function is_numeric(name: string): boolean {
	return is_int_type(name) || is_float_type(name);
}

function is_self(node: BaseNode): boolean {
	return node.node_type === "value" && (node as ValueNode).value === "self";
}

/** Whether a type is more than a name and a `?`. */
function has_shape(type: Type): boolean {
	return !!(
		type.storage_kind ||
		type.is_pointer ||
		type.is_ref ||
		type.length ||
		type.elem ||
		type.type_args?.length ||
		type.tuple_types ||
		type.func_params ||
		type.func_return_type ||
		type.enum_cases ||
		type.case_enum
	);
}

function imports_of(context: Context, status: CheckStatus): Set<string> {
	const id = context.file_id;
	return (id === undefined ? undefined : status.namespace_imports?.get(id)) ?? new Set();
}

/** The declaration nearest a place (its own namespace, then its parents, then
 *  its imports). `any` falls back on one out of reach, for its error. */
function nearest<T extends BaseNode>(
	candidates: T[] | undefined,
	context: Context,
	status: CheckStatus,
	any = false,
): T | undefined {
	if (!candidates) return undefined;
	const place =
		context.namespace === undefined
			? undefined
			: {
					ns: context.namespace,
					imports: imports_of(context, status),
					roots: status.package_roots,
				};
	let best: T | undefined;
	let best_rank = Infinity;
	for (const node of candidates) {
		const rank = namespace_rank((node as { namespace?: string }).namespace, place);
		if (rank < best_rank || (any && !best)) {
			best = node;
			best_rank = rank;
		}
	}
	return best;
}

/** The variables and types a function's body declares, at any depth. */
function declared_in(func: FunctionNode): string[] {
	const names: string[] = [];
	const visit = (value: unknown): void => {
		if (!value || typeof value !== "object" || value instanceof Type) return;
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		const node = value as BaseNode & { name?: string };
		if (TYPE_DECLARATIONS.has(node.node_type) || node.node_type === "declare") {
			if (node.name) names.push(node.name);
		} else if (node.node_type === "for") {
			names.push(((node as ForLoopNode).item as ValueNode).value);
		}
		for (const key of Object.keys(value)) {
			if (key === "parent" || key === "scope") continue;
			visit((value as Record<string, unknown>)[key]);
		}
	};
	visit(func.statements);
	return names;
}

function range_terms(base: string): Term[] {
	const [lower, upper] = int_range(base);
	return [
		{ op: ">=", limit: String(lower), of_length: false },
		{ op: "<=", limit: String(upper), of_length: false },
	];
}

/** The smallest and largest value of an integer type. */
function int_range(base: string): [number, number] {
	const bits = type_bits(base);
	return is_signed_int_type(base) ? [-(2 ** (bits - 1)), 2 ** (bits - 1) - 1] : [0, 2 ** bits - 1];
}

function has_no_values(base: string, terms: Term[]): boolean {
	const whole = !is_float_type(base);
	let [lower, upper] = whole
		? base === "string"
			? [0, Infinity]
			: int_range(base)
		: [-Infinity, Infinity];
	// (A float has no next value to move the limit of a `<` or `>` to.)
	for (const { op, limit } of terms) {
		const n = Number(limit);
		const step = whole ? 1 : 0;
		if (op === ">=" || op === ">") lower = Math.max(lower, op === ">" ? n + step : n);
		if (op === "<=" || op === "<") upper = Math.min(upper, op === "<" ? n - step : n);
	}
	if (lower > upper) return true;
	if (lower !== upper) return false;
	// One value is left: it has to be allowed by the comparisons that exclude theirs.
	return terms.some(
		(t) =>
			(t.op === "!=" || (!whole && (t.op === "<" || t.op === ">"))) && Number(t.limit) === lower,
	);
}

function term_text(term: Term): string {
	return `self${term.of_length ? ".length" : ""} ${term.op} ${term.limit}`;
}

/** The constraint `terms` make on `name`, every part placed at `start`. */
function constraint_for(terms: Term[], name: string, start: number): BaseNode {
	const parts = terms.map((term) => {
		const source = term.of_length ? length_of(name, start) : new ValueNode(start, name);
		const limit = new ValueNode(start, term.limit, literal_type(term.limit));
		return new OperationNode(start, term.op, source, limit) as BaseNode;
	});
	return parts.reduce((left, right) => new OperationNode(start, "&&", left, right));
}

/**
 *   func #op_cmp = (self, _Wrap_Month_uint8 other, out int) {
 *       if self.value < other.value { return -1 }
 *       if self.value > other.value { return 1 }
 *       return 0
 *   }
 */
function comparison_of(slot: string, start: number): FunctionNode {
	const self = new ParameterNode(start, "self", new Type(slot));
	self.is_self_param = true;
	const value_of = (name: string) =>
		new AccessNode(start, new ValueNode(start, name), new AccessFieldNode(start, "value"));
	const give = (text: string) =>
		new ReturnNode(start, new ValueNode(start, text, literal_type(text)));
	const when = (op: Operator, text: string) =>
		new IfElseNode(
			start,
			new OperationNode(start, op, value_of("self"), value_of("other")),
			new BranchNode(start, [give(text)]),
		);
	const func = new FunctionNode(
		start,
		"pub",
		"cmp",
		new Type("int"),
		[self, new ParameterNode(start, "other", new Type(slot))],
		[when("<", "-1"), when(">", "1"), give("0")],
	);
	func.has_body = true;
	func.has_return = true;
	return func;
}

function literal_type(text: string): Type {
	return new Type(text.includes(".") ? "float" : "int", true);
}

function length_of(name: string, start: number): BaseNode {
	return new AccessNode(start, new ValueNode(start, name), new AccessFieldNode(start, "length"));
}
