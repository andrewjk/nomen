import type CheckStatus from "../check/CheckStatus.ts";
import type CompileError from "../types/CompileError.ts";
import BaseNode from "./BaseNode.ts";
import type BlockNode from "./BlockNode.ts";
import type FunctionNode from "./FunctionNode.ts";
import ImportNode from "./ImportNode.ts";
import type NamedTypeNode from "./NamedTypeNode.ts";
import type StructNode from "./StructNode.ts";

export default class RootNode extends BaseNode implements BlockNode {
	imports: ImportNode[];
	statements: BaseNode[];

	/**
	 * The compilation's file table (docs/SCOPING.md): parallel arrays
	 * indexed by the `file_id` stamped on declarations. Index 0 is the
	 * entry context; one further entry per `// file://` marker in the
	 * source. Undefined for inline parses with no markers.
	 */
	file_paths?: string[];
	file_namespaces?: string[];
	/** Root namespaces of the project's dependencies (package boundaries). */
	package_namespaces?: string[];

	/** The variables whose values take no running code, each after those it uses. */
	ready_globals?: BaseNode[];

	/**
	 * The target this tree was checked for. Checking is target-specific —
	 * `#if META.arch` arms are spliced in and generic library types
	 * materialize with their target's raw arms — so build() refuses a tree
	 * checked for a different target (parse once per target instead).
	 */
	checked_arch?: string;
	/** The linked library's trait names (Library.trait_names): the fixed
	 *  vtable slots, ahead of the program's own traits. */
	trait_slot_names?: string[];
	/**
	 * Generic struct method clones waiting for their check (monomorphize):
	 * an instantiation can name a type declared later in the program (or in
	 * the System library, which is checked after user code), so each clone
	 * is checked once the whole tree is (check.ts drains this). Undefined
	 * outside a program check: clones are checked as they're made.
	 */
	pending_mono_methods?: {
		func: FunctionNode;
		struct: StructNode;
		bindings?: Map<string, string>;
		/** The declaration tables in scope where the mono was made: a
		 * type argument declared in a function body (`trait Speaker`
		 * inside a block) is gone from the root's tables by drain time. */
		scope?: MonoMethodScope;
	}[];
	/**
	 * Every generic struct instance made in this check, by name
	 * (monomorphize). A scope's struct table is a copy that ends with the
	 * scope, so without this the next scope to name `List<int>` would make
	 * and check the instance again. Names are unique per instance: a type
	 * declared in a body has a scope-unique label (assign_type_label).
	 */
	mono_structs?: Map<string, StructNode>;
	/**
	 * Errors found in System generic struct methods checked for one
	 * instantiation (check_mono_method). Reported only when the program has
	 * no errors of its own (check.ts): otherwise they are usually fallout
	 * from a type argument already rejected at the user's line.
	 */
	library_instance_errors?: CompileError[];
	/**
	 * With the dead-library skip: the names the program's live raw blocks
	 * use (mark_dead_library_bodies). A library instance's method checked on
	 * demand must not be one of them: raw code calls it by label, unseen by
	 * the checker. Undefined: instance methods are all checked.
	 */
	raw_names?: Set<string>;

	/**
	 * The joined source text node `start` offsets index into (after the
	 * System library is appended). Kept so the native backends can map
	 * offsets back to `.nm` file/line for debug info (docs/DEBUGGING.md).
	 */
	source?: string;

	/**
	 * The program's named types (`type Month = uint8: ...`), and where each was
	 * named, for the editor. The checker takes the declarations out of
	 * `statements` (check/utils/named_types.ts).
	 */
	named_types?: NamedTypeNode[];
	named_type_uses?: { start: number; type: NamedTypeNode }[];

	/**
	 * Where `pub` generics order values of an unbounded type parameter with `<`
	 * (check/utils/type_bounds.ts), for a warning: they ask more of their callers
	 * than their signatures say. Kept here because a generic method's template
	 * leaves the tree before the warnings run.
	 */
	unbounded_orderings?: { func: FunctionNode; param: string; start: number }[];

	constructor(imports?: ImportNode[], statements?: BaseNode[]) {
		super("root", 0);
		this.imports = imports || [];
		this.statements = statements || [];
	}
}

export interface MonoMethodScope {
	structs: CheckStatus["structs"];
	traits: CheckStatus["traits"];
	/** The scope's functions; only its enum methods are used. */
	functions?: CheckStatus["functions"];
}
