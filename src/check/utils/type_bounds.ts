import add_error from "../../add_error.ts";
import { structs_named, structs_removed } from "../../build_common/structs_named.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import clone_node from "../../nodes/clone_node.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import type RootNode from "../../nodes/RootNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import type TraitNode from "../../nodes/TraitNode.ts";
import Type from "../../nodes/Type.ts";
import type CompileError from "../../types/CompileError.ts";
import { substitute_param_signature, substitute_type } from "../check_function_call_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { DERIVED_BOUNDS } from "./derived_bounds.ts";
import { functions_removed } from "./functions_named.ts";
import is_visible from "./is_visible.ts";
import { decl_namespace } from "./namespaces.ts";
import type_name from "./type_name.ts";
import { written_type } from "./wrapped_args.ts";

/** A generic struct or function: type parameters, and each one's trait bounds. */
interface Bounded {
	name: string;
	start: number;
	type_params: string[];
	/** Parallel to `type_params`, or empty when none has a bound. */
	type_param_bounds: string[][];
}

export function has_bounds(node: Bounded): boolean {
	return node.type_param_bounds.some((bounds) => bounds.length > 0);
}

/**
 * Each bound must be a trait the declaration can see: like a conformance
 * clause, it can't name an `internal` trait of another package (System's
 * derived `ChannelElement`).
 */
export function check_bound_names(
	node: Bounded & { namespace?: string; file_id?: number },
	status: CheckStatus,
): void {
	for (const bound of node.type_param_bounds.flat()) {
		const trait = status.traits.find((t) => t.name === bound);
		if (!trait) {
			add_error(status, "unknown_trait_bound", `Unknown trait bound: ${bound}`, node.start);
			continue;
		}
		if (
			!status.allow_internal &&
			trait.visibility !== "pub" &&
			!is_visible(
				decl_namespace(trait),
				trait.visibility,
				node.namespace,
				node.file_id !== undefined ? status.namespace_imports?.get(node.file_id) : undefined,
				status.package_roots,
			)
		) {
			add_error(
				status,
				"cannot_access_type",
				`Can't access ${trait.visibility} type: ${bound}`,
				node.start,
			);
		}
	}
}

/**
 * `<T: Comparable, Copyable>` declares a second type parameter named
 * `Copyable`, where a second bound was meant: say so, and carry on as if it had
 * been joined with `+`.
 */
export function reject_comma_bounds(node: Bounded, status: CheckStatus): void {
	for (let i = 1; i < node.type_params.length; i++) {
		const name = node.type_params[i];
		const bounds = node.type_param_bounds[i - 1];
		if (!bounds?.length || node.type_param_bounds[i]?.length) continue;
		if (!status.traits.some((t) => (t.source_name ?? t.name) === name)) continue;
		bounds.push(name);
		const param = node.type_params[i - 1];
		const end = (node as { type_param_ends?: number[] }).type_param_ends?.[i];
		add_error(
			status,
			"bounds_need_plus",
			`'${name}' is a trait, not a type parameter --> join bounds with '+': '${param}: ${bounds.join(" + ")}'`,
			end !== undefined ? end - name.length : node.start,
		);
		node.type_params.splice(i, 1);
		node.type_param_bounds.splice(i, 1);
		(node as { type_param_ends?: number[] }).type_param_ends?.splice(i, 1);
		i--;
	}
}

/**
 * Report each type argument that doesn't meet its parameter's bounds, where
 * the generic is instantiated. `args` are flattened, one per type parameter;
 * `start_of` is where to report the nth.
 */
export function check_type_bounds(
	generic: Bounded,
	args: (Type | undefined)[],
	start_of: (index: number) => number,
	status: CheckStatus,
): boolean {
	let ok = true;
	for (const [i, param] of generic.type_params.entries()) {
		const arg = args[i];
		if (!arg) continue;
		const arg_struct = structs_named(status.structs, arg.name).at(-1);
		const conformer = arg_struct ?? status.enums.findLast((e) => e.name === arg.name);
		for (const bound of generic.type_param_bounds[i] ?? []) {
			// A derived bound (`Channel<T: ChannelElement>`): the compiler
			// decides what satisfies it; nothing has to declare it.
			const derived = DERIVED_BOUNDS.get(bound);
			if (derived ? derived.holds(arg, status) : conformer?.traits.includes(bound)) continue;
			ok = false;
			if (derived) {
				add_error(
					status,
					"derived_bound_not_satisfied",
					derived.message(generic.name, arg),
					start_of(i),
				);
				continue;
			}
			// A wrapped argument reports as written (`int?`, not its wrapper).
			const shown = type_name(written_type(new Type(arg.name)));
			add_error(
				status,
				"type_argument_not_conform",
				`Type argument '${shown}' does not conform to bound '${bound}' for type parameter '${param}' of ${generic.name}`,
				start_of(i),
			);
		}
	}
	return ok;
}

/**
 * Check a bounded generic function's body once, against its bounds alone
 * (`func same<T: Equatable>`): `instantiate` checks a copy with a stand-in for
 * each type parameter, a struct that has its bounds' methods and nothing else.
 * Whatever the body needs beyond that is an error in the body, whoever calls
 * it. Nothing made for the stand-ins outlives the check.
 *
 * A stand-in owns memory, as an `mv struct` argument would: the body can read or
 * move it, but not copy it unless it is `Copyable`.
 */
export function check_bounded_body(
	func: FunctionNode,
	instantiate: (substitution: Map<string, string>, trial: CheckStatus) => void,
	status: CheckStatus,
): void {
	if (func.bounds_checked || !func.type_params.length) return;
	func.bounds_checked = true;
	if (!has_bounds(func)) {
		if (func.visibility === "pub" && !func.is_library && orders_values(func)) {
			const root = status.stack[0] as RootNode;
			(root.unbounded_orderings ??= []).push(
				...find_unbounded_orderings(func, instantiate, status),
			);
		}
		return;
	}
	const before = status.errors.length;
	check_bound_names(func, status);
	const traits = func.type_param_bounds.map((bounds) => {
		const named: TraitNode[] = [];
		for (const bound of bounds) {
			const trait = status.traits.find((t) => t.name === bound);
			if (trait) named.push(trait);
		}
		return named;
	});
	for (const trait of traits.flat()) {
		if (!trait.type_params.length) continue;
		add_error(
			status,
			"generic_trait_bound",
			`'${trait.name}' takes type arguments, so it can't bound a function's type parameter`,
			func.start,
		);
	}
	if (status.errors.length > before) {
		// No call can meet these: treat the parameters as unbounded.
		for (const bounds of func.type_param_bounds) bounds.length = 0;
		return;
	}

	const { errors, marker } = check_with_stand_ins(func, traits, instantiate, status, true);
	if (!errors.length) return;
	func.bounds_failed = true;
	for (const error of errors) status.errors.push(describe(error, func, marker));
}

/**
 * Where the body of an unbounded generic orders values of a type parameter with
 * `<`, for the warning that its signature should ask for `Comparable`. Each
 * parameter's first use only.
 */
function find_unbounded_orderings(
	func: FunctionNode,
	instantiate: (substitution: Map<string, string>, trial: CheckStatus) => void,
	status: CheckStatus,
): NonNullable<RootNode["unbounded_orderings"]> {
	const { errors, marker } = check_with_stand_ins(func, [], instantiate, status, false);
	return func.type_params.flatMap((param) => {
		const error = errors.find(
			(e) =>
				e.code === "no_operator_for_type" &&
				/^No operator [<>]/.test(e.message) &&
				e.message.includes(`type ${param}${marker}`),
		);
		return error ? [{ func, param, start: error.start }] : [];
	});
}

function orders_values(node: BaseNode, seen = new Set<BaseNode>()): boolean {
	if (seen.has(node)) return false;
	seen.add(node);
	if (node.node_type === "op" && ORDERINGS.has(String((node as OperationNode).op))) return true;
	return child_nodes(node).some((child) => orders_values(child, seen));
}

const ORDERINGS = new Set(["<", "<=", ">", ">="]);

/**
 * Check a copy of `func` over a stand-in for each type parameter (`traits`: what
 * each one has; `owning`: whether they own memory), and drop everything made for
 * them. The errors name a stand-in by its parameter's name followed by `marker`.
 */
function check_with_stand_ins(
	func: FunctionNode,
	traits: TraitNode[][],
	instantiate: (substitution: Map<string, string>, trial: CheckStatus) => void,
	status: CheckStatus,
	owning: boolean,
): { errors: CompileError[]; marker: string } {
	const marker = `${STAND_IN}${func.start}`;
	const is_ours = (node: BaseNode | { name?: string }) =>
		!!(node as { name?: string }).name?.includes(marker);
	const substitution = new Map(func.type_params.map((tp) => [tp, `${tp}${marker}`]));
	const trial: CheckStatus = { ...status, errors: [], warnings: [], type_params: [] };
	for (const [i, tp] of func.type_params.entries()) {
		const struct = stand_in(substitution.get(tp)!, traits[i] ?? [], func);
		if (owning) make_owning(struct, func);
		status.structs.push(struct);
	}
	instantiate(substitution, trial);

	// Drop what was made for the stand-ins: their specializations and instances.
	const root = status.stack[0] as RootNode;
	const drop = (list: (BaseNode | { name?: string })[] | undefined) => {
		if (!list?.some(is_ours)) return;
		const kept = list.filter((n) => !is_ours(n));
		list.length = 0;
		for (const n of kept) list.push(n);
	};
	for (const list of [status.structs, status.enums, status.functions, status.traits]) drop(list);
	structs_removed(status.structs);
	functions_removed(status.functions);
	drop(root.statements);
	for (const node of [...status.structs, ...root.statements]) {
		if (node.node_type === "struct") drop((node as StructNode).functions);
	}
	for (const name of root.mono_structs?.keys() ?? []) {
		if (name.includes(marker)) root.mono_structs!.delete(name);
	}
	if (root.pending_mono_methods) {
		const kept = root.pending_mono_methods.filter((p) => !is_ours(p.struct) && !is_ours(p.func));
		root.pending_mono_methods.length = 0;
		for (const p of kept) root.pending_mono_methods.push(p);
	}
	// (A struct's operator is checked again as a call, which repeats its operands' errors.)
	const errors = trial.errors.filter(
		(e, i, all) => all.findIndex((o) => o.start === e.start && o.message === e.message) === i,
	);
	return { errors, marker };
}

const STAND_IN = "__bound_";

/** Whether `name` is a stand-in's, or a type made from one (`List` of it). */
export function is_stand_in(name: string | undefined): boolean {
	return !!name?.includes(STAND_IN);
}

/** The struct a bounded body is checked with in place of a type parameter. */
function stand_in(name: string, traits: TraitNode[], func: FunctionNode): StructNode {
	const struct = new StructNode(
		func.start,
		"pub",
		name,
		traits.map((t) => t.name),
	);
	struct.is_synthetic = true;
	struct.is_library = func.is_library;
	const substitution = new Map([["#self", name]]);
	for (const trait of traits) {
		struct.fields.push(...trait.fields.map((f) => clone_node(f) as (typeof trait.fields)[0]));
		for (const method of trait.functions) {
			if (struct.functions.some((f) => f.name === method.name)) continue;
			// Only the signature: what the body does is up to the type.
			const copy = clone_node(method) as FunctionNode;
			copy.visibility = "pub";
			copy.statements = [];
			copy.type_params = method.type_params.filter((tp) => tp !== "#self");
			copy.is_generic = copy.type_params.length > 0;
			copy.checked = true;
			copy.scope = struct;
			copy.return_type = substitute_type(copy.return_type, substitution);
			for (const param of copy.params) {
				if (!param.is_self_param) {
					substitute_param_signature(param, substitution);
					continue;
				}
				const type = new Type(name);
				type.is_ref = param.type.is_ref;
				param.type = type;
			}
			struct.functions.push(copy);
		}
	}
	return struct;
}

/** Make a stand-in own memory: an `mv struct` with something to release. */
function make_owning(struct: StructNode, func: FunctionNode): void {
	struct.is_owning = true;
	const self = new ParameterNode(func.start, "self", new Type(struct.name));
	self.is_self_param = true;
	self.type.is_ref = true;
	const destroy = new FunctionNode(func.start, "pub", "#destroy", new Type("void"), [self]);
	destroy.folded_away_raws = 1;
	destroy.checked = true;
	destroy.scope = struct;
	struct.functions.push(destroy);
}

/** What a body does wrong when it treats a value that can own memory as one that can't. */
const OWNERSHIP_ERRORS = new Set<string | undefined>([
	"borrowed_parameter_transfer",
	"cannot_copy_string",
	"element_read_needs_copy",
	"instantiates_owning_type",
	"missing_mv_keyword",
]);

/** An error from the check with stand-ins, in terms of the type parameters. */
function describe(error: CompileError, func: FunctionNode, marker: string): CompileError {
	const named = func.type_params.filter((tp) => error.message.includes(tp + marker));
	const bounds_of = (tp: string) => func.type_param_bounds[func.type_params.indexOf(tp)] ?? [];
	let message = error.message.replaceAll(marker, "");
	const returns_param =
		error.code === "cannot_return_borrowed" && func.type_params.includes(func.return_type.name);
	if (returns_param || OWNERSHIP_ERRORS.has(error.code)) {
		message = message.replace(/mv struct type '/, "type '").replace("it owns", "it can own");
		const params = named.length ? named : func.type_params;
		const known = params.map((tp) =>
			bounds_of(tp).includes("Copyable")
				? `'${tp}' can be an mv struct`
				: `'${tp}' can be an mv struct, and isn't known to be Copyable`,
		);
		message += ` (in '${func.name}', ${known.join(", ")})`;
	} else if (named.length) {
		message = message.replace(/ — declare '#op_cmp'.*$/, "");
		const known = named.map((tp) => {
			const bounds = bounds_of(tp);
			return bounds.length
				? `'${tp}' is only known to be ${bounds.join(" + ")}`
				: `'${tp}' has no bound`;
		});
		message += ` (${known.join(", ")})`;
	}
	return { ...error, message, instantiated: undefined };
}
