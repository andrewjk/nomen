import built_in_types from "../built_in_types.ts";
import BaseNode from "./BaseNode.ts";
import DeclarationNode from "./DeclarationNode.ts";
import FunctionNode from "./FunctionNode.ts";
import Type from "./Type.ts";

export default class StructNode extends BaseNode {
	visibility: "pub" | "private" | "internal";
	name: string;
	traits: string[];
	/**
	 * Type arguments supplied for each trait conformance, parallel to
	 * `traits`. `trait_args[i]` holds the args for `traits[i]`
	 * (e.g. `struct Users: Viewable<User>` → trait_args[0] = [Type(User)];
	 * `undefined` when the trait is non-generic or conformance omits args).
	 * Vtable dispatch keys on the trait name, so args don't affect layout —
	 * they're validated for arity against the trait's `type_params`.
	 */
	trait_args: (Type[] | undefined)[];
	fields: DeclarationNode[];
	functions: FunctionNode[];
	type_params: string[];
	/**
	 * Trait bounds for each type param, parallel to `type_params`.
	 * `type_param_bounds[i]` lists the trait names that `type_params[i]` must
	 * conform to (e.g. `struct Container<T: Control>` →
	 * `type_param_bounds[0] = ["Control"]`). An empty array means the param
	 * is unbounded. Validated against the concrete type args at
	 * monomorphization.
	 */
	type_param_bounds: string[][];
	is_simple_type: boolean;
	is_generic?: boolean;
	/** Heap-instance storage stamp (STRUCT_PLAN_3 Phase R): no declaration
	 *  spelling sets it anymore (`class` retired) — only the compiler does,
	 *  for the `Box<T>` wrapper, whose runtime representation is one pointer
	 *  to a heap instance. `monomorphize` copies it into the `Box_<T>` monos. */
	is_class?: boolean;
	/** A `BoxReferable` conformer stamped with the Box representation (see box.ts). */
	is_box_wrapper?: boolean;
	/** Declared `mv struct` (STRUCT_PLAN_3 B1): bindings mv instead of
	 *  copy, and the declared flag WINS over the inferred ownership walk. */
	is_owning?: boolean;
	scope?: BaseNode;
	source_type_args?: Type[];
	/** True when this struct is defined in the appended System library source. */
	is_library?: boolean;
	/**
	 * The source-level name when `name` was rewritten to a scope-unique
	 * emission label (see `assign_type_label` in check_block_node). Undefined
	 * for top-level types, whose source name IS their emission name. Type
	 * resolution matches against `source_name ?? name`.
	 */
	source_name?: string;
	/** A compiler-generated type (tuple, anonymous struct, generic-argument
	 *  wrapper) — never a user declaration, whatever its name. */
	is_synthetic?: boolean;
	/** Compiler-generated struct that never dispatches through a vtable: its
	 *  layout omits the leading vtable word (and constructors/stores skip the
	 *  vtable/constructed-stamp writes). Only set where the value can never be
	 *  a trait object and carries no owning destroy guard that reads the word. */
	is_headerless?: boolean;
	/** On a monomorphized struct (`List_int`): the generic it was stamped
	 *  from (`List`) — the name diagnostics show the user. */
	generic_name?: string;
	/** The `extend` that added each trait an extension did: whose names it sees. */
	extended_traits?: Map<string, BaseNode>;
	/**
	 * On a generic template: each method as it stood before the template's
	 * own check (keyed by the template method). `monomorphize` clones a mono
	 * method from this copy, so the clone it checks per instantiation never
	 * carries the template's T-typed annotations.
	 */
	pristine_functions?: Map<FunctionNode, FunctionNode>;
	/**
	 * Compile-time pragmas parsed INSIDE the body — `#if`/`#switch` target
	 * selection and `#for` reflection loops over members (the stage-3 gap:
	 * "no statement list to splice into"). `#if` arms fold at the very
	 * start of check (the selected arm's members distribute into
	 * `fields`/`functions`); `#for` loops expand at the struct's own check,
	 * before its members are processed. Empty for ordinary structs.
	 */
	member_pragmas?: BaseNode[];
	/**
	 * A comptime name splice for the struct's own name — `struct #{field.name}
	 * { ... }` inside a file-scope `#for` (declaration generation, stage 6).
	 * The dotted binding path as written; expansion folds it into `name`.
	 */
	comptime_name?: string;
	/** Stamped by a comptime expansion on a `$`-generated type: its own
	 *  check binds `#self` in the member bodies to the generated name
	 *  (bind_comptime_self) before checking them. */
	is_comptime_generated?: boolean;

	constructor(
		start: number,
		visibility: "pub" | "private" | "internal",
		name: string,
		traits?: string[],
		fields?: DeclarationNode[],
		functions?: FunctionNode[],
	) {
		super("struct", start);
		this.visibility = visibility;
		this.name = name;
		this.traits = traits || [];
		this.trait_args = (traits || []).map(() => undefined);
		this.fields = fields || [];
		this.functions = functions || [];
		this.type_params = [];
		this.type_param_bounds = [];
		// TODO: String shouldn't be a simple type in all circumstances (e.g. if it is growable)
		this.is_simple_type = built_in_types.includes(name);
	}
}
