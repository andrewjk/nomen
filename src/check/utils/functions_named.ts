import type FunctionNode from "../../nodes/FunctionNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/** A function, and where it is in a list. */
interface FunctionPlace {
	at: number;
	func: FunctionNode;
}

/** Functions by name: every one that a list and the lists copied from it have
 *  held, so a lookup still has to check the list itself. */
interface FunctionIndex {
	by_name: Map<string, FunctionPlace[]>;
	/** The enum methods in the list itself. */
	enum_methods: FunctionNode[];
	/** How much of the list is in `by_name`. */
	length: number;
}

const indexes = new WeakMap<FunctionNode[], FunctionIndex>();

/**
 * Make a function visible in this scope. A scope starts out with its parent's
 * list, and only gets a copy of its own here: most scopes never declare a
 * function, and a large program has thousands to copy.
 */
export function add_visible_function(func: FunctionNode, status: CheckStatus): void {
	if (status.functions_are_borrowed) {
		const copy = status.functions.slice();
		const index = index_functions(status.functions);
		indexes.set(copy, {
			by_name: index.by_name,
			enum_methods: index.enum_methods.slice(),
			length: copy.length,
		});
		status.functions = copy;
		status.functions_are_borrowed = false;
	}
	status.functions.push(func);
}

/** Functions were taken out of `functions`, so the rest may have moved. */
export function functions_removed(functions: FunctionNode[]): void {
	indexes.delete(functions);
}

function index_functions(functions: FunctionNode[]): FunctionIndex {
	let index = indexes.get(functions);
	if (!index) {
		index = { by_name: new Map(), enum_methods: [], length: 0 };
		indexes.set(functions, index);
	}
	for (let i = index.length; i < functions.length; i++) {
		const func = functions[i];
		const same = index.by_name.get(func.name);
		if (!same) index.by_name.set(func.name, [{ at: i, func }]);
		else if (!same.some((p) => p.at === i && p.func === func)) same.push({ at: i, func });
		if (func.enum_method_of) index.enum_methods.push(func);
	}
	index.length = functions.length;
	return index;
}

/**
 * The visible functions called `name`, in registration order: what
 * `status.functions.filter((f) => f.name === name)` gives, without reading
 * every function's name. Lists are only ever added to at the end, so each function is indexed once.
 */
export function functions_named(status: CheckStatus, name: string | undefined): FunctionNode[] {
	if (name === undefined) return [];
	const list = status.functions;
	const candidates = index_functions(list).by_name.get(name);
	if (!candidates) return [];
	const found: FunctionPlace[] = [];
	for (const place of candidates) {
		// (The place may be in another copy of the list.)
		if (place.func.name === name && list[place.at] === place.func) found.push(place);
	}
	if (found.length > 1) found.sort((a, b) => a.at - b.at);
	return found.map((f) => f.func);
}

/** The methods of enums in `functions`, in order. */
export function enum_methods_in(functions: FunctionNode[]): FunctionNode[] {
	return index_functions(functions).enum_methods;
}
