import type_from_value_node from "../build_c/utils/type_from_value_node.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import type StructNode from "../nodes/StructNode.ts";
import type Type from "../nodes/Type.ts";

/** A Buffer element type → its typed accessor pair's suffix. */
const TYPED_SUFFIX: Record<string, string> = {
	float: "float",
	int: "int",
	int64: "int",
	uint64: "int",
	uint32: "u32",
	uint8: "u8",
};

function buffer_element(type: Type | undefined): string | undefined {
	if (!type || type.is_array || type.is_view || type.is_pointer) return undefined;
	if (type.name === "Buffer")
		return type.type_args?.length === 1 ? type.type_args[0].name : undefined;
	if (type.name.startsWith("Buffer_")) return type.name.slice("Buffer_".length);
	return undefined;
}

function is_library(node: BaseNode): boolean {
	return !!(node as { is_library?: boolean }).is_library;
}

/**
 * Rewrite Buffer's public scalar accessors to their typed twins before the
 * aarch64 build: `b.load(i)` on a `Buffer<float>` becomes `b.load_float(i)`
 * and `b.set(i, v)` becomes `b.store_float(i, v)` (likewise `int`/`uint32`
 * elements). On a scalar element they are the same operation — `set` has no
 * displaced value to reclaim — so user code gets the typed pair's inline
 * strided load/store, call-free loop analysis and NEON vectorization, which
 * key on the typed names. Only user code is rewritten. The rewrite runs after the check, so `internal`
 * visibility no longer applies. Returns the undo: the tree is shared, and
 * another backend built from it (JS has no typed pair) needs the originals.
 */
export default function type_buffer_accesses(root: BaseNode): () => void {
	const undo: (() => void)[] = [];
	// The build's struct list fills during the build, so find the Buffer
	// declarations (the template and its monomorphizations) in the tree.
	const buffers = new Map<string, StructNode>();
	const find_buffers = (node: BaseNode, depth: number) => {
		for (const child of (node as { statements?: BaseNode[] }).statements ?? []) {
			if (child.node_type === "struct") {
				const st = child as StructNode;
				if (st.name === "Buffer" || st.name.startsWith("Buffer_")) buffers.set(st.name, st);
			} else if (depth < 2 && (child as { statements?: BaseNode[] }).statements) {
				find_buffers(child, depth + 1);
			}
		}
	};
	find_buffers(root, 0);
	const seen = new Set<BaseNode>();
	// `load` returns its slot by reference: a call whose result is written
	// through (an assignment target, or a `ref` argument) keeps it, since
	// `load_T` returns a copy.
	const written = new Set<BaseNode>();
	const note_written = (node: BaseNode) => {
		if (node.node_type === "assign") {
			written.add((node as unknown as { left_value: BaseNode }).left_value);
		}
		const call =
			node.node_type === "access"
				? ((node as AccessNode).access as AccessFunctionCallNode | undefined)
				: node.node_type === "func_call"
					? (node as unknown as AccessFunctionCallNode)
					: undefined;
		if (call?.params && call.ref_param_indices?.length) {
			for (const i of call.ref_param_indices) {
				if (call.params[i]) written.add(call.params[i]);
			}
		}
	};
	const visit = (node: BaseNode) => {
		if (!node || typeof node !== "object" || seen.has(node)) return;
		seen.add(node);
		// User code only: the System library's own Buffer calls keep the
		// code they were tuned for.
		if ((node.node_type === "func" || node.node_type === "struct") && is_library(node)) return;
		note_written(node);
		if (node.node_type === "access" && !written.has(node)) {
			const access = node as AccessNode;
			const call = access.access as AccessFunctionCallNode | undefined;
			if (
				call?.node_type === "access_func" &&
				((call.name === "load" && call.params.length === 1) ||
					(call.name === "set" && call.params.length === 2))
			) {
				const target_type = type_from_value_node(access.target);
				const elem = buffer_element(target_type);
				const suffix = elem ? TYPED_SUFFIX[elem] : undefined;
				if (suffix && target_type) {
					const typed = `${call.name === "load" ? "load" : "store"}_${suffix}`;
					// The monomorphized struct's method, as the checker resolves
					// a written `load_float` (the generic template's would
					// expand its raw body instead of the strided fast path).
					const func = (buffers.get(`Buffer_${elem}`) ?? buffers.get("Buffer"))?.functions.find(
						(f) => f.name === typed,
					);
					if (func) {
						const { name, resolved_function } = call;
						undo.push(() => {
							call.name = name;
							call.resolved_function = resolved_function;
						});
						call.name = typed;
						call.resolved_function = func;
					}
				}
			}
		}
		for (const child of child_nodes(node, ["parent", "scope"])) visit(child);
	};
	visit(root);
	return () => {
		for (const u of undo) u();
	};
}
