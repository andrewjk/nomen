import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import IfElseNode from "../nodes/IfElseNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import StructNode from "../nodes/StructNode.ts";
import SwitchNode from "../nodes/SwitchNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import may_store_ref_args from "./may_store_ref_args.ts";
import { call_returns_borrow } from "./string_return_analysis.ts";

// Collect string variable names that are reassigned a freshly-allocated heap
// string somewhere in the function body (including inside loops/branches).
// The build uses this to heap-allocate their initial literal value so that
// reassignment can uniformly free the previous value (e.g. `s = s + "x"`).
// A string local that is the RECEIVER of a `ref self` method call (e.g.
// `s.set(i, 'x')`) is also included: a literal initializer would store the
// rodata address, which the mutating method cannot write through.
//
// Shared by both backends. For the C backend the set additionally gates the
// borrow-reception strdup: a variable in this set will own heap from some
// point onward, so EVERY value it can hold must be heap-owned (a borrow
// reception is strdup'd into an owned copy) — otherwise the unconditional
// reassign/scope-exit frees would reclaim container storage when the heap
// branch never executed.
export default function scan_force_heap_strings(
	statements: BaseNode[],
	structs?: StructNode[],
	params: ParameterNode[] = [],
): Set<string> {
	const result = new Set<string>();
	walk(statements, result, structs);
	may_store_ref_args(statements, params, result);
	return result;
}

function walk(statements: BaseNode[] | undefined, result: Set<string>, structs?: StructNode[]) {
	if (!statements) return;
	for (const stmt of statements) {
		visit(stmt, result, structs);
	}
}

function visit(node: BaseNode | undefined, result: Set<string>, structs?: StructNode[]) {
	if (!node) return;
	switch (node.node_type) {
		case "assign": {
			const a = node as AssignmentNode;
			if (a.left_value.node_type === "value") {
				if (is_fresh_heap_string(a.right_value)) {
					result.add((a.left_value as ValueNode).value);
				} else if (!a.operator && is_owned_string_var_rhs(a.right_value)) {
					// Plain `s = t` string assignment: value semantics strdups
					// the source into an OWNED copy (or transfers an owned pair
					// on last-use), so the target ends up heap-mv either
					// way. Pre-mark it: the declare site heap-allocates the
					// literal initializer and registers the scope-exit free.
					result.add((a.left_value as ValueNode).value);
				} else if (!a.operator && is_moved_string_var_rhs(a.right_value)) {
					// `s = mv t` transfer: the target takes the source's pair
					// and is marked heap-owned at the mv site. Pre-mark it for
					// the same reason as the value-copy arm — in a loop the
					// target's heap mark is only established by an EARLIER
					// iteration's transfer, so the mv statement's static
					// displaced-free gate (`lhs_is_heap`) missed it and leaked
					// the displaced value every time the branch ran with the
					// target already holding an owned pair. With the mark the
					// declare site heap-allocates the initializer, so the
					// reassignment's displaced free is valid on every path.
					result.add((a.left_value as ValueNode).value);
				}
			}
			visit(a.right_value, result, structs);
			break;
		}
		case "access": {
			// A `ref self` method call on a string local (`s.set(i, 'x')`):
			// the method writes through the receiver, so the local must not
			// hold a read-only rodata literal — force it to a heap copy.
			const n = node as AccessNode;
			if (n.access.node_type === "access_func" && n.target.node_type === "value") {
				const target = n.target as ValueNode;
				if (
					target.type?.name === "string" &&
					structs
						?.find((s) => s.name === "string")
						?.functions.find((f) => f.name === (n.access as AccessFunctionCallNode).name)
						?.params?.some((p) => p.is_self_param && (p.is_ref || p.type?.is_ref))
				) {
					result.add(target.value);
				}
			}
			break;
		}
		case "while":
		case "for": {
			walk((node as unknown as { statements: BaseNode[] }).statements, result, structs);
			break;
		}
		case "async_block": {
			// A nursery body reassigns outer string locals exactly like a
			// loop body does (`s = s + "x"` inside `async { }`): missing this
			// walk left the target out of the set, so its literal initializer
			// stayed a borrowed rodata pointer (never heap, never freed) and
			// each reassignment silently leaked the displaced value.
			walk((node as unknown as { statements: BaseNode[] }).statements, result, structs);
			break;
		}
		case "if": {
			const n = node as IfElseNode;
			walk(n.if_branch?.statements, result, structs);
			walk(n.else_branch?.statements, result, structs);
			break;
		}
		case "block": {
			// A bare nested block — including the per-iteration wrappers a
			// `#for` unroll splices into the body (the R8 hygiene scopes):
			// reassignments inside them force-heap the target's literal
			// initializer exactly like if/loop arms do. Missing this left a
			// folded-literal local out of the set, so its reassignment
			// stored through the propagated rodata address (aarch64 SIGSEGV
			// — the C backend's plain variable masked it).
			walk((node as unknown as { statements?: BaseNode[] }).statements, result, structs);
			break;
		}
		case "switch": {
			const n = node as SwitchNode;
			for (const c of n.cases) {
				walk(c.branch?.statements, result, structs);
			}
			walk(n.else_branch?.statements, result, structs);
			break;
		}
		case "match": {
			const m = node as unknown as {
				cases?: { branch?: { statements?: BaseNode[] } }[];
				else_branch?: { statements?: BaseNode[] };
			};
			for (const c of m.cases ?? []) {
				walk(c.branch?.statements, result, structs);
			}
			walk(m.else_branch?.statements, result, structs);
			break;
		}
		default:
			break;
	}
}

// A right-hand side that produces a fresh heap string (concat, repeat,
// interpolation, to_string, or any string-returning function/method call).
// Bare literals and variable references are excluded — they don't allocate.
// A container BORROW accessor call (`.at`/`.first` without `owned_return`)
// is excluded too: it hands back a view into the receiver's storage, not a
// fresh allocation — forcing the target's initializer to a heap copy for
// those would strdup every plain borrow read (a leak).
function is_fresh_heap_string(node: BaseNode | undefined): boolean {
	if (!node) return false;
	// `x.to_string()` always yields an OWNED string copy (heap), and its
	// cached `.type` is not always stamped — special-case it before the type
	// gate so a literal-initialized target that is later reassigned from
	// `.to_string()` is force-heap (the literal gets strdup'd, so the
	// reassignment's free of the previous value is valid). The same applies
	// to ANY `mv out` method call (`s = s.copy()` — the checker's
	// owned_return stamp): the result type rides the resolved function, not
	// the node, and a target left out of the set kept its rodata literal
	// initializer, so the reassignment's displaced-value free (statically
	// gated on the heap mark) was skipped every iteration after the first
	// and leaked each displaced copy.
	if (node.node_type === "access") {
		const access = (node as AccessNode).access;
		if (access.node_type === "access_func") {
			const fn = access as AccessFunctionCallNode;
			if (fn.name === "to_string") return true;
			if (fn.owned_return) return true;
		}
	}
	// A method call's result type is stamped on the call node, not always on
	// the enclosing access (`b = other.substring(0, 2)`) — a target left out
	// of the set kept its literal initializer, and the scope-exit free (keyed
	// on the heap mark the reassignment sets) freed that rodata whenever the
	// branch didn't run.
	const outer_type = (node as unknown as { type?: { name?: string } }).type?.name;
	const call_type =
		node.node_type === "access" && (node as AccessNode).access.node_type === "access_func"
			? ((node as AccessNode).access as AccessFunctionCallNode).type?.name
			: undefined;
	const type_name = outer_type ?? call_type;
	if (type_name !== "string") return false;
	if (node.node_type === "op") return true;
	if (node.node_type === "func_call") return true;
	if (node.node_type === "access") {
		const access = (node as AccessNode).access;
		if (access.node_type !== "access_func") return false;
		const fn = access as AccessFunctionCallNode;
		return !call_returns_borrow(fn);
	}
	return false;
}

// An explicit `mv` VARIABLE right-hand side (`s = mv t`): the transfer hands
// the target the source's (ptr, len) pair and marks the target heap-owned at
// the mv site. Bare identifiers only — the same gate as the value-copy arm.
function is_moved_string_var_rhs(node: BaseNode | undefined): boolean {
	if (!node || node.node_type !== "value") return false;
	const vn = node as ValueNode;
	if (!vn.is_moved) return false;
	const type = vn.type;
	return !!type && type.name === "string" && !type.is_view && !type.is_array;
}

// A bare owned-string VARIABLE right-hand side (`s = t`, no explicit mv):
// assignment value semantics strdup t into a copy the target owns. A bare
// identifier only — literals (rodata stores stay raw), explicit moves
// (`s = mv t`, handled by the mv transfer path), and view-typed sources
// (non-mv pair stores) are excluded.
function is_owned_string_var_rhs(node: BaseNode | undefined): boolean {
	if (!node || node.node_type !== "value") return false;
	const vn = node as ValueNode;
	if (typeof vn.value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(vn.value)) return false;
	if (vn.value === "true" || vn.value === "false" || vn.value === "null") return false;
	if (vn.is_moved) return false;
	const type = vn.type;
	return !!type && type.name === "string" && !type.is_view && !type.is_array;
}
