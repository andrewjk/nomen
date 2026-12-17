/**
 * Partial moves (check/utils/partial_moves.ts): the fields moved out of each
 * root, keyed by the root's scope declaration. The checker only allows a
 * partial move in the block that declares the root, so the record is final
 * by the time the scope's teardown is emitted — no runtime flags.
 */
const MOVED_FIELDS = new WeakMap<object, Set<string>>();

export function record_partial_move(decl: object, field: string): void {
	let fields = MOVED_FIELDS.get(decl);
	if (!fields) MOVED_FIELDS.set(decl, (fields = new Set()));
	fields.add(field);
}

/** The fields moved out of the root `decl` declares, if any. */
export function partially_moved_fields(decl: object | undefined): Set<string> | undefined {
	return decl ? MOVED_FIELDS.get(decl) : undefined;
}

/**
 * The partial moves (`mv root.field` accesses the checker marked) a
 * statement makes directly: a declaration's value, an assignment's right
 * side, call arguments (nested calls and hoisted argument temps included). Nested blocks are skipped —
 * a partial move is only allowed in the root's own block, and nested blocks'
 * statements are scanned when they are built.
 */
export function statement_partial_moves(stmt: unknown): { root: string; field: string }[] {
	const found: { root: string; field: string }[] = [];
	const walk = (n: unknown, depth: number): void => {
		if (!n || typeof n !== "object" || depth > 12) return;
		if (Array.isArray(n)) {
			for (const x of n) walk(x, depth + 1);
			return;
		}
		const node = n as {
			node_type?: string;
			partial_move?: boolean;
			target?: { node_type?: string; value?: unknown };
			access?: { node_type?: string; name?: string; params?: unknown };
			value?: unknown;
			right_value?: unknown;
			params?: unknown;
			allocations?: unknown;
		};
		if (!node.node_type || node.node_type === "func") return;
		if (
			node.node_type === "access" &&
			node.partial_move &&
			node.target?.node_type === "value" &&
			node.access?.node_type === "access_field"
		) {
			found.push({ root: String(node.target.value), field: node.access.name! });
			return;
		}
		// Hoisted argument temps (`_param_N = mv self.b`) ride `allocations`.
		walk(node.allocations, depth + 1);
		walk(node.value, depth + 1);
		walk(node.right_value, depth + 1);
		walk(node.params, depth + 1);
		if (node.node_type === "access") {
			walk(node.target, depth + 1);
			walk(node.access?.params, depth + 1);
		}
	};
	walk(stmt, 0);
	return found;
}
