import hoisted_ref_names from "../../build_common/hoisted_ref_names.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes as all_child_nodes } from "../../nodes/child_nodes.ts";

export interface VarRefInfo {
	reads: number;
	address_taken: boolean;
}

/**
 * The node-typed children of a node. An `if` keeps its arms in
 * `if_branch`/`else_branch` (BranchNodes), and a `switch`/`match` keeps its
 * cases as plain `{ condition, branch, guard }` objects — both are walked,
 * so a read, a `ref` argument or a redeclaration inside an arm is seen.
 */
const CHILD_KEYS = [
	"value",
	"left",
	"right",
	"condition",
	"body",
	"true_statements",
	"false_statements",
	"else_statements",
	"statements",
	"if_branch",
	"else_branch",
	"branch",
	"cases",
	"guard",
	"match_value",
	"update",
	"list",
	"item",
	"args",
	"left_value",
	"right_value",
	"target",
	"index",
];

function child_nodes(n: any): BaseNode[] {
	const out: BaseNode[] = [];
	const add = (c: any): void => {
		if (!c || typeof c !== "object") return;
		if (c.node_type) out.push(c);
		// A switch/match case: a plain object holding nodes.
		else for (const key of ["condition", "guard", "branch"]) add(c[key]);
	};
	for (const key of CHILD_KEYS) {
		const child = n[key];
		if (Array.isArray(child)) for (const c of child) add(c);
		else add(child);
	}
	return out;
}

/**
 * Collect all variable names declared (via `declare` nodes) within a subtree.
 * Used by the loop register allocator to avoid promoting variables that are
 * redeclared inside the loop body — their stack offset at promotion time
 * belongs to a different scope's variable with the same name.
 */
export function collect_declared_names(node: BaseNode): Set<string> {
	const names = new Set<string>();

	function visit(n: BaseNode | null | undefined) {
		if (!n) return;
		const any_n = n as any;
		if (n.node_type === "declare") {
			if (any_n.name) names.add(any_n.name);
		}
		for (const child of child_nodes(any_n)) visit(child);
	}

	visit(node);
	return names;
}

/** `hoisted_ref_names` of everything in the subtree, nested blocks included. */
function hoisted_refs(node: BaseNode): string[] {
	const names = node.allocations?.length ? hoisted_ref_names(node) : [];
	for (const child of all_child_nodes(node)) {
		if (child.node_type !== "func") names.push(...hoisted_refs(child));
	}
	return names;
}

export default function collect_var_refs(node: BaseNode): Map<string, VarRefInfo> {
	const info = new Map<string, VarRefInfo>();

	function get(name: string): VarRefInfo {
		let entry = info.get(name);
		if (!entry) {
			entry = { reads: 0, address_taken: false };
			info.set(name, entry);
		}
		return entry;
	}

	function is_identifier(val: string): boolean {
		return (
			!!val &&
			!/^(\+|-)?\d+(\.\d+)?$/.test(val) &&
			!val.startsWith('"') &&
			!val.startsWith("'") &&
			val !== "true" &&
			val !== "false" &&
			val !== "null" &&
			val !== "self" &&
			val !== "as"
		);
	}

	function visit(n: BaseNode, in_access_target = false) {
		if (!n) return;
		switch (n.node_type) {
			case "value": {
				const val = (n as any).value as string;
				if (is_identifier(val)) {
					const entry = get(val);
					entry.reads++;
					if (in_access_target) {
						entry.address_taken = true;
					}
				}
				break;
			}
			case "op": {
				const op = n as any;
				visit(op.left_value);
				visit(op.right_value);
				break;
			}
			case "access": {
				const acc = n as any;
				visit(acc.target, true);
				// A method call's arguments are reads like a free call's (the
				// node is `access_func`, its args `params`). A `ref` argument
				// hands out the slot's address, so it counts as address-taken:
				// the callee may write through it while a promoted copy sits
				// in a register.
				if (acc.access?.node_type === "access_func") {
					const ref_indices: number[] = (acc.access as any).ref_param_indices ?? [];
					const params: BaseNode[] = (acc.access as any).params ?? [];
					for (let i = 0; i < params.length; i++) {
						visit(params[i], ref_indices.includes(i));
					}
				}
				break;
			}
			case "declare": {
				const decl = n as any;
				if (decl.value) visit(decl.value);
				break;
			}
			case "if": {
				const ifn = n as any;
				visit(ifn.condition);
				visit(ifn.if_branch);
				visit(ifn.else_branch);
				break;
			}
			case "while": {
				const wh = n as any;
				visit(wh.condition);
				for (const s of wh.statements || []) visit(s);
				if (wh.update) visit(wh.update);
				break;
			}
			case "for": {
				const f = n as any;
				if (f.list) visit(f.list);
				visit(f.item);
				for (const s of f.statements || []) visit(s);
				if (f.update) visit(f.update);
				break;
			}
			case "return": {
				const ret = n as any;
				if (ret.value) visit(ret.value);
				break;
			}
			case "assign": {
				const asgn = n as any;
				if (asgn.left_value) visit(asgn.left_value);
				if (asgn.right_value) visit(asgn.right_value);
				break;
			}
			case "func_call": {
				// A `ref` argument hands out its slot's address (see the
				// method-call case above): a promoted copy would go stale
				// when the callee writes through it.
				const fc = n as any;
				const ref_indices: number[] = fc.ref_param_indices ?? [];
				const params: BaseNode[] = fc.params ?? [];
				for (let i = 0; i < params.length; i++) {
					visit(params[i], ref_indices.includes(i));
				}
				break;
			}
			case "cast": {
				const c = n as any;
				if (c.value) visit(c.value);
				break;
			}
			default: {
				const any_n = n as any;
				for (const child of child_nodes(any_n)) visit(child);
				break;
			}
		}
	}

	visit(node);
	for (const name of hoisted_refs(node)) get(name).address_taken = true;
	return info;
}
