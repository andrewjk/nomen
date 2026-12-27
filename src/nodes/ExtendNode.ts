import BaseNode from "./BaseNode.ts";
import FunctionNode from "./FunctionNode.ts";
import Type from "./Type.ts";

/**
 * An `extend struct Name { ... }` declaration.
 *
 * Adds methods (the `functions` below) to an already-declared struct named
 * `name`. The check phase merges `functions` into the target struct's own
 * `functions` array, after which they behave identically to methods declared
 * inside the original body — same dispatch, same visibility, same codegen
 * (`<Struct>_<method>`).
 *
 * `is_class` is transition-era plumbing (STRUCT_PLAN_3 Phase R): `extend
 * class` retired, so parsing never sets it — it only matters when the
 * target is a compiler-stamped heap wrapper (`Box<T>`), which cannot be
 * extended as a struct.
 *
 * Only methods may be added. Fields would change the type's layout, which a
 * value-type language cannot do out of line.
 *
 * `extend struct Name: Trait1, Trait2 { ... }` additionally makes the target
 * conform to the listed traits out of line (Rust-style `impl Trait for Type`).
 * `traits` / `trait_args` mirror `StructNode` and are merged into the target
 * alongside `functions`, so conformance checking and vtable emission treat
 * them exactly like traits declared in the body.
 *
 * `name` mirrors `StructNode.name` so the `self` / `ref self` parameter
 * parsing (which casts the parent to `StructNode`) resolves the receiver
 * type without special-casing.
 *
 * `comptime_name` carries a `#{...}` name template when the target was
 * spliced (`extend struct #{t.name}` inside a file-scope `#for`); the
 * expansion folds it into `name` (and retypes any `self` parameter, which
 * the parser could not type before the target was known).
 */
export default class ExtendNode extends BaseNode {
	visibility: "pub" | "private" | "internal";
	name: string;
	is_class: boolean;
	/** The `#{...}` template when the target name was a comptime splice. */
	comptime_name?: string;
	/** `extend struct List<T>`: the target's own type parameters, if spelled. */
	type_params: string[] = [];
	functions: FunctionNode[] = [];
	/** Trait names the target conforms to via this extend (out-of-line). */
	traits: string[] = [];
	/**
	 * Type arguments supplied for each conformance in `traits`, parallel to
	 * that array. `trait_args[i]` holds the args for `traits[i]`, or
	 * undefined when the conformance takes none. Mirrors StructNode.
	 */
	trait_args: (Type[] | undefined)[] = [];
	/** The struct this extend was merged into (set during the check gather). */
	scope?: BaseNode;

	constructor(
		start: number,
		visibility: "pub" | "private" | "internal",
		name: string,
		is_class = false,
	) {
		super("extend", start);
		this.visibility = visibility;
		this.name = name;
		this.is_class = is_class;
	}
}
