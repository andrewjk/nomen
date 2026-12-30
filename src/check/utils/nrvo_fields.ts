import { is_arm_record, value_use_count } from "../../build_common/in_place_push.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type ReturnNode from "../../nodes/ReturnNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";

/** Scalar parameter types: none of them can alias the caller's sret buffer. */
const SCALAR_TYPES = new Set([
	"int",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
	"float",
	"float32",
	"float64",
	"bool",
	"char",
]);

/** Where a node sits: at each level, a list (its owner and field) and a place in it. */
type Path = Array<{ owner: BaseNode; key: string; index: number }>;

interface Found {
	decls: Array<{ decl: DeclarationNode; path: Path }>;
	returns: Array<{ ret: ReturnNode; path: Path }>;
	field_uses: number;
}

/**
 * The aarch64-only widening of return-side NRVO (check_function_node): the
 * returned binding may also be written and read through its FIELDS
 * (`node.left = …`, `node.value`), and the name may be declared more than
 * once (`if leaf { var node = …; return node }` then `var node = …; return
 * node`). The aarch64 build addresses such a binding through a frame slot
 * holding the sret pointer (the by-address struct-param convention), so
 * every field access lands in the caller's buffer.
 *
 * Gates, each closing a way the shared storage could be observed:
 *   - every parameter is a scalar, so no argument can alias the caller's
 *     destination while a field write lands in it;
 *   - every non-return use is a field access, outside nested functions;
 *   - no declaration sits in another's scope (they never coexist);
 *   - each declaration's own statement list returns it later, with no
 *     `break`/`continue` in between — the binding is never dropped, so no
 *     path may leave its scope without returning it.
 */
export function nrvo_with_fields(
	func: FunctionNode,
	name: string,
	ret_type_name: string,
): DeclarationNode[] | undefined {
	for (const p of func.params) {
		const t = p.type;
		if (!t || t.is_array || t.is_ref || t.is_nullable || !SCALAR_TYPES.has(t.name))
			return undefined;
	}
	const found: Found = { decls: [], returns: [], field_uses: 0 };
	const seen = new Set<BaseNode>();
	const walk = (n: BaseNode, path: Path): void => {
		if (!n || typeof n !== "object" || seen.has(n)) return;
		seen.add(n);
		if (n !== func && n.node_type === "func") return;
		if (n.node_type === "declare" && (n as DeclarationNode).name === name) {
			found.decls.push({ decl: n as DeclarationNode, path: path.slice() });
		}
		if (n.node_type === "return") {
			found.returns.push({ ret: n as ReturnNode, path: path.slice() });
		}
		if (n.node_type === "access") {
			const a = n as AccessNode;
			if (
				a.target?.node_type === "value" &&
				(a.target as ValueNode).value === name &&
				a.access?.node_type === "access_field"
			) {
				found.field_uses += 1;
			}
		}
		for (const key of Object.keys(n)) {
			if (key === "parent" || key === "scope") continue;
			const child = (n as unknown as Record<string, unknown>)[key];
			if (Array.isArray(child)) {
				child.forEach((item, i) => {
					path.push({ owner: n, key, index: i });
					if (item && typeof item === "object" && "node_type" in item) {
						walk(item as BaseNode, path);
					} else if (is_arm_record(item)) {
						for (const v of Object.values(item)) {
							if (v && typeof v === "object" && "node_type" in v) walk(v as BaseNode, path);
						}
					}
					path.pop();
				});
			} else if (child && typeof child === "object" && "node_type" in child) {
				walk(child as BaseNode, path);
			}
		}
	};
	const root: Path = [];
	func.statements.forEach((st, i) => {
		root.push({ owner: func, key: "statements", index: i });
		walk(st, root);
		root.pop();
	});

	if (found.decls.length === 0 || found.returns.length === 0) return undefined;
	if (value_use_count(name, func) !== found.returns.length + found.field_uses) return undefined;
	for (const { decl } of found.decls) {
		if (
			decl.nrvo_sret ||
			decl.in_place_push_slot ||
			(decl.declaration !== "var" && decl.declaration !== "const") ||
			decl.value?.node_type !== "func_call" ||
			decl.type?.name !== ret_type_name
		) {
			return undefined;
		}
	}
	// `inside(b, a)`: b sits after a in a's statement list (or nested in a
	// later statement of it) — i.e. within a's scope.
	const inside = (b: Path, a: Path): boolean => {
		const at = a[a.length - 1];
		return b.some((p) => p.owner === at.owner && p.key === at.key && p.index > at.index);
	};
	for (const a of found.decls) {
		for (const b of found.decls) {
			if (a !== b && inside(b.path, a.path)) return undefined;
		}
		const at = a.path[a.path.length - 1];
		const list = (at.owner as unknown as Record<string, unknown>)[at.key] as unknown[];
		let returned = false;
		for (let j = at.index + 1; j < list.length; j++) {
			const item = list[j];
			if (!item || typeof item !== "object" || !("node_type" in item)) continue;
			const st = item as BaseNode;
			if (contains_loop_exit(st)) return undefined;
			if (st?.node_type === "return") {
				returned = true;
				break;
			}
		}
		if (!returned) return undefined;
	}
	return found.decls.map((d) => d.decl);
}

/** A `break`/`continue` anywhere under `n` (nested functions excluded). */
function contains_loop_exit(n: BaseNode): boolean {
	const seen = new Set<BaseNode>();
	const walk = (m: BaseNode): boolean => {
		if (!m || typeof m !== "object" || seen.has(m)) return false;
		seen.add(m);
		if (m.node_type === "func") return false;
		if (m.node_type === "break" || m.node_type === "continue") return true;
		for (const key of Object.keys(m)) {
			if (key === "parent" || key === "scope") continue;
			const child = (m as unknown as Record<string, unknown>)[key];
			const items = Array.isArray(child) ? child : [child];
			for (const item of items) {
				if (item && typeof item === "object" && "node_type" in item) {
					if (walk(item as BaseNode)) return true;
				} else if (is_arm_record(item)) {
					for (const v of Object.values(item)) {
						if (v && typeof v === "object" && "node_type" in v && walk(v as BaseNode)) return true;
					}
				}
			}
		}
		return false;
	};
	return walk(n);
}
