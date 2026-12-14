import BaseNode from "./BaseNode.ts";
import type BlockNode from "./BlockNode.ts";
import ImportNode from "./ImportNode.ts";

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

	constructor(imports?: ImportNode[], statements?: BaseNode[]) {
		super("root", 0);
		this.imports = imports || [];
		this.statements = statements || [];
	}
}
