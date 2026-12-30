import type BaseNode from "../nodes/BaseNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import { structs_named } from "./structs_named.ts";

/**
 * The helper symbols a struct's raw bodies reference after substitution,
 * matched by `pattern` (global). Backends use it to emit on-demand helpers
 * (enum payload copy/free, `<Box_T>_box_clone`) once per translation unit,
 * only for the instantiations that call them.
 */
export function collect_raw_refs(node: StructNode, pattern: RegExp): Set<string> {
	const out = new Set<string>();
	for (const func of node.functions) {
		for (const stmt of func.statements ?? []) walk(stmt, pattern, out);
	}
	return out;
}

function walk(node: BaseNode | undefined, pattern: RegExp, out: Set<string>): void {
	if (!node || typeof node !== "object") return;
	if ((node as { node_type?: string }).node_type === "raw") {
		const raw = (node as { value?: unknown }).value;
		if (typeof raw === "string") {
			for (const m of raw.matchAll(pattern)) out.add(m[0]);
		}
		return;
	}
	for (const key of Object.keys(node as unknown as Record<string, unknown>)) {
		if (key === "parent" || key === "scope") continue;
		const v = (node as unknown as Record<string, unknown>)[key];
		if (Array.isArray(v)) {
			for (const item of v) walk(item as BaseNode, pattern, out);
		} else if (v && typeof v === "object" && "node_type" in v) {
			walk(v as BaseNode, pattern, out);
		}
	}
}

/** The `Box<T>` monos whose `<Box_T>_box_clone` a struct's raw bodies call. */
export function box_clone_refs(node: StructNode, structs: StructNode[]): StructNode[] {
	const out: StructNode[] = [];
	for (const sym of collect_raw_refs(node, /\b\w+_box_clone\b/g)) {
		const name = sym.slice(0, -"_box_clone".length);
		const mono = structs_named(structs, name).find((s) => s.is_class);
		if (mono) out.push(mono);
	}
	return out;
}
