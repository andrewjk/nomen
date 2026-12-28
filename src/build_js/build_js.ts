import { DebugLineMap } from "../build_common/debug_info.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type BitsetNode from "../nodes/BitsetNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type EnumNode from "../nodes/EnumNode.ts";
import type RootNode from "../nodes/RootNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import type BuildResult from "../types/BuildResult.ts";
import build_root_node from "./build_root_node.ts";
import { create_status } from "./BuildStatus.ts";
import type BuildStatus from "./BuildStatus.ts";
import { emit_library_queue } from "./library_queue.ts";
import runtime, { type JsTarget } from "./runtime.ts";
import { finalize_source_map } from "./source_map.ts";

/**
 * The JavaScript backend.
 *
 * It walks the CHECKED AST (so borrow/move/format-spec semantics come from
 * the real compiler) and emits a self-contained CommonJS script that Node
 * runs directly. Nomen values map onto JS: ints → `bigint`, floats →
 * `number`, strings/chars → `string`, bools → `boolean`, arrays → JS arrays,
 * structs → plain objects. Ownership and the audit runtime are native-memory
 * concerns with no JS analogue.
 *
 * Covered: literals, variables, every operator, casts, if/switch/match (as
 * statements and expressions), while/for (including `for ref`), free and
 * nested functions, lambdas and closures, structs (value/owning, `#init`,
 * methods, traits, generics), enums/bitsets, destructuring, tuples, string
 * interpolation and custom format patterns, the native containers, and
 * on-demand lowering of plain-Nomen library code. Library bodies that need
 * raw memory become warning stubs (`__skip`); the program keeps running
 * rather than aborting. Concurrency is run synchronously (see
 * build_async_block_node and the runtime's spawn helpers).
 */
export interface JsBuildOptions {
	/** `node` (default) targets the process streams and Node's `fs`; `browser`
	 *  emits a self-contained script with no imports whose Console output is
	 *  handed to `globalThis.__nomen_write`. */
	target?: JsTarget;
	/** Emit a v3 source map back to the `.nm` sources (BuildResult
	 *  `source_map`); `file` names the emitted module. */
	debug?: { file?: string };
}

export default function build_js(root: BaseNode, options?: JsBuildOptions): BuildResult {
	const status = create_status(root);
	const source = (root as RootNode).source;
	if (options?.debug && source !== undefined) {
		status.debug_map = new DebugLineMap(source, (root as RootNode).file_paths?.[0] || undefined);
	}
	collect_types(root, status);
	index_allocations(root, status);
	build_root_node(root as RootNode, status);
	// Library code referenced by the program is lowered on demand into its own
	// top-level buffer (function declarations hoist, so it can precede `main()`).
	emit_library_queue(status);
	const tables = [...status.library_tables].map(([name, table]) => `const ${name} = ${table};\n`);
	let code = `${runtime(options?.target ?? "node")}${tables.join("")}${status.library_code}${status.code}`;
	let source_map: string | undefined;
	if (status.debug_map) {
		const mapped = finalize_source_map(code, status.debug_map, options?.debug?.file);
		code = mapped.code;
		source_map = mapped.map;
	}
	return {
		headers: "",
		code,
		source_map,
		errors: status.errors.length ? status.errors : undefined,
	};
}

/** Index every checker-hoisted temp by name so `build_value_node` can inline
 *  its initializer at the reference site. */
function index_allocations(root: BaseNode, status: BuildStatus): void {
	status.allocations = new Map();
	const visit = (node: BaseNode): void => {
		for (const allocation of (node as unknown as { allocations?: BaseNode[] }).allocations ?? []) {
			const name = (allocation as unknown as { name?: string }).name;
			const value = (allocation as unknown as { value?: BaseNode }).value;
			if (name && value) status.allocations?.set(name, value);
			if (name && (allocation as unknown as { is_heap_array_copy?: boolean }).is_heap_array_copy) {
				(status.copy_allocations ??= new Set()).add(name);
			}
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(root);
}

/** Pre-collect every user struct/enum in the tree (declarations may be
 *  nested inside function bodies and are emitted where they appear, but the
 *  expression builders need the full type table up front). User structs are
 *  indexed for value-copy detection; library structs go to their own table
 *  (the runtime provides the supported slice of the struct surface). Enums —
 *  USER and LIBRARY — all land in `status.enums`: a case reference lowers to
 *  a tag-only JS object literal (there is no runtime definition to lean on),
 *  and a library const's default arguments (`LayoutLength_auto` in
 *  `LayoutParams_init`) are real references evaluated at module load. User
 *  enums come first in tree order, so a user enum shadows a same-named
 *  library one. */
function collect_types(root: BaseNode, status: BuildStatus): void {
	const visit = (node: BaseNode): void => {
		const is_library = (node as unknown as { is_library?: boolean }).is_library === true;
		if (node.node_type === "struct") {
			if (is_library) status.library_structs.push(node as StructNode);
			else status.structs.push(node as StructNode);
			if (is_library && (node as StructNode).extended_traits) status.has_extended_library = true;
		}
		if (node.node_type === "enum") {
			status.enums.push(node as EnumNode);
		}
		// Bitsets are pure constants, so library ones are collected too (a
		// program may use a System bitset case).
		if (node.node_type === "bitset") {
			status.bitsets.push(node as BitsetNode);
		}
		// Traits: only the NAMES matter — a trait-typed receiver dispatches on
		// its runtime struct tag.
		if (node.node_type === "trait") {
			status.traits.push(node as TraitNode);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	visit(root);
}
