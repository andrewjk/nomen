import { SIMPLE_TYPES } from "../../built_in_types.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type QuickFix from "./QuickFix.ts";

/**
 * Finds each `.copy()` in a function that is only read, from something that
 * doesn't change before the copy's last use: the original could be read
 * instead.
 *
 * The checker has already given every copy a name (the user's, or a hoisted
 * `_param_N`/`_recv_N`/`_list_N`), so one question covers arguments, receivers,
 * loops and locals: is the named value ever moved, changed, stored, returned or
 * captured; and is its source changed while it's in use?
 *
 * Errs towards "needed". A use it doesn't recognize counts as a reason to copy.
 */
export interface NeedlessCopy {
	start: number;
	message: string;
	quick_fix?: QuickFix;
}

export function find_needless_copies(func: FunctionNode, source?: string): NeedlessCopy[] {
	let candidates = false;
	let opaque = false;
	walk(func, (node) => {
		if (node.node_type === "declare" && copied_value(node as DeclarationNode)) candidates = true;
		// Its text can name anything.
		if (node.node_type === "raw" || node.node_type === "unsafe") opaque = true;
	});
	if (!candidates || opaque) return [];

	const body = new FunctionBody(func);
	const found: NeedlessCopy[] = [];
	for (const entry of body.entries) {
		if (entry.node.node_type !== "declare") continue;
		const copy = needless_copy(entry, body, source);
		if (copy) found.push(copy);
	}
	return found;
}

/** A node in evaluation order: `end` is the index after its last descendant. */
interface Entry {
	node: BaseNode;
	index: number;
	end: number;
	parent?: Entry;
}

class FunctionBody {
	entries: Entry[] = [];
	mentions = new Map<string, Entry[]>();
	declares = new Map<string, Entry[]>();
	params: Map<string, FunctionNode["params"][number]>;
	/** Names joined by a borrow: a change to one can show through the other. */
	private links = new Map<string, Set<string>>();

	constructor(func: FunctionNode) {
		this.params = new Map(func.params.map((p) => [p.name, p]));
		for (const stmt of func.statements) this.add(stmt);
		for (const [name, entries] of this.declares) {
			for (const { node } of entries) {
				const { value, type } = node as DeclarationNode;
				if (!value || is_scalar(type)) continue;
				for (const root of borrowed_roots(value)) this.link(name, root);
			}
		}
	}

	/** Every name that may share storage with `name`, itself included. */
	aliases(name: string): Set<string> {
		const out = new Set([name]);
		for (const n of out) for (const other of this.links.get(n) ?? []) out.add(other);
		return out;
	}

	private link(a: string, b: string): void {
		for (const [from, to] of [
			[a, b],
			[b, a],
		]) {
			if (!this.links.has(from)) this.links.set(from, new Set());
			this.links.get(from)!.add(to);
		}
	}

	private add(node: BaseNode, parent?: Entry): void {
		const entry: Entry = { node, index: this.entries.length, end: 0, parent };
		this.entries.push(entry);
		if (node.node_type === "value") push(this.mentions, (node as ValueNode).value, entry);
		if (node.node_type === "declare") push(this.declares, (node as DeclarationNode).name, entry);
		for (const child of evaluation_order(node)) this.add(child, entry);
		entry.end = this.entries.length;
	}
}

function needless_copy(
	entry: Entry,
	body: FunctionBody,
	source?: string,
): NeedlessCopy | undefined {
	const decl = entry.node as DeclarationNode;
	const copy = copied_value(decl);
	if (!copy || decl.start < 0 || copy.start < 0) return undefined;
	if (decl.declaration !== "const" && decl.declaration !== "var") return undefined;
	const hoisted = decl.name.startsWith("_");

	// What the copy was made from. `ps.at(0).copy()` reads a hoisted borrow.
	const from = source_of(copy.target, body);
	if (!from) return undefined;

	// The copy, and everything bound from it, within the block that holds it.
	const block_end = entry.parent?.end ?? body.entries.length;
	const uses: Entry[] = [];
	const names = new Set([decl.name]);
	for (const name of names) {
		for (const use of body.mentions.get(name) ?? []) {
			if (use.index <= entry.index || use.index >= block_end) continue;
			uses.push(use);
			const bound = enclosing_declare(use);
			if (!bound || bound.index <= entry.index) continue;
			const d = bound.node as DeclarationNode;
			if (!is_scalar(d.type) && borrowed_roots(d.value).includes(name)) names.add(d.name);
		}
	}
	if (!uses.length) return undefined;
	// (A closure keeps what it captures, and can't capture a borrowed parameter.)
	if (uses.some((use) => inside(use, "func") || !only_reads(use, true))) return undefined;
	if ([...names].some((name) => name !== decl.name && !is_reader(name, body))) return undefined;

	if (from.root !== undefined) {
		const last = Math.max(...uses.map((use) => use_end(use, entry)));
		let read_later = false;
		for (const name of body.aliases(from.root)) {
			for (const use of body.mentions.get(name) ?? []) {
				if (inside(use, "func")) return undefined;
				if (use.index < entry.end) continue;
				read_later = true;
				if (use.index < last && !only_reads(use, false)) return undefined;
			}
		}
		// A local's last use: the build moves it rather than copying it
		// (last_use.ts), so there's nothing to save.
		if (!hoisted && !from.path && !read_later && !body.params.has(from.root)) {
			if (!inside(entry, "for") && !inside(entry, "while")) return undefined;
		}
	}

	const dot = copy.access.start - 1;
	const text = source?.slice(dot, dot + 7);
	const what = from.root === undefined ? "a literal" : `'${from.root}'`;
	const unchanged = from.root === undefined ? "" : `, and ${what} doesn't change while it's in use`;
	const instead = hoisted
		? "drop the '.copy()'"
		: from.element
			? `borrow it: 'ref ${decl.name} = …' without the '.copy()'`
			: from.path
				? "read it in place"
				: from.root === undefined
					? "drop the '.copy()'"
					: `read ${what} itself`;
	return {
		start: copy.access.start,
		message: `This copy is only read${unchanged} — ${instead}`,
		quick_fix:
			(hoisted || from.root === undefined) && text === ".copy()"
				? {
						title: "Drop the needless '.copy()'",
						replace_start: dot,
						replace_end: dot + 7,
						replace_text: "",
					}
				: undefined,
	};
}

/** The `x.copy()` a declaration holds, when it makes a fresh deep copy. */
function copied_value(decl: DeclarationNode): AccessNode | undefined {
	if (decl.value?.node_type !== "access") return undefined;
	const access = decl.value as AccessNode;
	if (access.access?.node_type !== "access_func") return undefined;
	const call = access.access as AccessFunctionCallNode;
	const func = call.resolved_function;
	if (call.name !== "copy" || call.params.length || !func) return undefined;
	// (A `copy` the user wrote may do more than copy.)
	if (!func.is_synthesized_copy && !func.is_library) return undefined;
	if (is_scalar(decl.type) && decl.type.name !== "string") return undefined;
	return access;
}

interface CopySource {
	/** The variable read; undefined for a literal. */
	root?: string;
	/** Whether it's something inside the variable, not all of it. */
	path: boolean;
	/** Whether it's a container's element (`ps.at(0)`), which `ref` can bind. */
	element: boolean;
}

function source_of(target: BaseNode, body: FunctionBody): CopySource | undefined {
	let path = false;
	let element = false;
	let node = target;
	for (;;) {
		// A slice, or a value that may be null, isn't what its owner holds.
		const type = (node as ValueNode).type;
		if (type?.is_view || type?.is_nullable) return undefined;
		if (node.node_type === "access") {
			const { access } = node as AccessNode;
			const inner = (access as AccessFieldNode).type;
			if (inner?.is_view || inner?.is_nullable) return undefined;
			if (access.node_type === "access_func") {
				if (!lends(access as AccessFunctionCallNode)) return undefined;
				// (`ref` can't bind a field, or an array's element.)
				const owner = ((node as AccessNode).target as ValueNode).type;
				if (!path) element = !!owner && !owner.is_array;
			} else if (access.node_type !== "access_field") return undefined;
			path = true;
			node = (node as AccessNode).target;
			continue;
		}
		if (node.node_type !== "value") return undefined;
		const name = (node as ValueNode).value;
		if (name.startsWith('"')) return { path, element };
		if (body.params.has(name)) {
			const param = body.params.get(name)!;
			// Two `ref`s could reach the same value through a global.
			if (param.type.is_ref && !param.is_self_param) return undefined;
			if (param.type.is_view || param.type.is_nullable || param.is_variadic) return undefined;
			return { root: name, path, element };
		}
		const decls = body.declares.get(name);
		if (decls?.length !== 1) return undefined; // (a global, a pattern's name)
		const decl = decls[0].node as DeclarationNode;
		if (decl.type.is_view || decl.type.is_nullable) return undefined;
		if (name.startsWith("_recv_") && decl.value && borrowed_roots(decl.value).length) {
			node = decl.value;
			continue;
		}
		return { root: name, path, element };
	}
}

/** Whether a call hands out a borrow of its receiver without changing it. */
function lends(call: AccessFunctionCallNode): boolean {
	return !!call.borrow_return && !call.owned_return && reads_receiver(call);
}

function reads_receiver(call: AccessFunctionCallNode): boolean {
	const self = call.resolved_function?.params.find((p) => p.is_self_param);
	return !!self && self.declaration === "const" && !self.is_moved && !self.type.is_ref;
}

/** The variables an expression borrows from; none for a fresh value. */
function borrowed_roots(value: BaseNode | undefined): string[] {
	if (!value) return [];
	switch (value.node_type) {
		case "value":
			return [(value as ValueNode).value];
		case "access": {
			const { target, access } = value as AccessNode;
			if (access?.node_type === "access_func") {
				const call = access as AccessFunctionCallNode;
				if (call.resolved_function && !may_borrow(call.resolved_function.return_type, call)) {
					return [];
				}
				return [target, ...call.params].flatMap(borrowed_roots);
			}
			return borrowed_roots(target);
		}
		case "func_call": {
			const call = value as FunctionCallNode;
			if (call.resolved_function && !may_borrow(call.resolved_function.return_type, call))
				return [];
			return call.params.flatMap(borrowed_roots);
		}
		default:
			return child_nodes(value).flatMap(borrowed_roots);
	}
}

/** Whether a result can point into what the call was given. */
function may_borrow(
	type: Type,
	call: { name?: string; borrow_return?: boolean; owned_return?: boolean },
): boolean {
	if (call.name === "copy") return false;
	if (call.borrow_return && !call.owned_return) return true;
	return !(is_scalar(type) || type.name === "string") || !!type.is_ref || !!type.is_view;
}

/**
 * Whether the statement or expression around a mention only reads it. `kept`
 * asks it of the copy, which also can't be given away: whoever takes it needs
 * its own.
 */
function only_reads(use: Entry, kept: boolean): boolean {
	let entry = use;
	for (;;) {
		const { node, parent } = entry;
		if ((node as ValueNode).is_moved) return false;
		if (!parent) return true;
		const outer = parent.node;
		switch (outer.node_type) {
			case "access": {
				const access = outer as AccessNode;
				if (access.target !== node) return false;
				if (access.access.node_type === "access_func") {
					const call = access.access as AccessFunctionCallNode;
					if (!reads_receiver(call) || starts_task(call)) return false;
					if (!may_borrow(call.resolved_function!.return_type, call)) return true;
				} else if (access.access.node_type !== "access_field") return false;
				if (is_scalar((access.access as AccessFieldNode).type)) return !changes_place(parent);
				break;
			}
			case "func_call":
			case "access_func": {
				const call = outer as FunctionCallNode | AccessFunctionCallNode;
				if (!lends_argument(call, node)) return false;
				if (!may_borrow(call.resolved_function!.return_type, call)) return true;
				// (The access around a method call: carry on from it.)
				if (outer.node_type === "access_func") {
					entry = parent.parent!;
					continue;
				}
				break;
			}
			case "grouped":
				break;
			case "op":
				return is_scalar((outer as ValueNode).type) || (outer as ValueNode).type?.name === "string";
			case "range":
			case "while":
				return true;
			case "for":
			case "block":
			case "branch":
				// A statement of its own; a branch's value could be the block's.
				return outer.node_type !== "branch" || node.node_type !== "value";
			case "if":
			case "switch":
				return true;
			case "match":
				return !kept;
			case "assign":
				// A plain store of something that owns memory is an error, so what
				// is left is a rebinding.
				return false;
			case "declare": {
				const decl = outer as DeclarationNode;
				if (is_scalar(decl.type)) return true;
				// A borrow of it, which the caller follows.
				return decl.declaration !== "mv" && !(decl.declaration === "ref" && kept);
			}
			default:
				return false;
		}
		entry = parent;
	}
}

/** Whether a number or flag inside a value (`p.k`) is set there, or lent with `ref`. */
function changes_place(entry: Entry): boolean {
	const { node, parent } = entry;
	if ((node as ValueNode).is_moved) return true;
	if (!parent) return false;
	const outer = parent.node;
	switch (outer.node_type) {
		case "grouped":
			return changes_place(parent);
		case "assign":
			return (outer as AssignmentNode).left_value === node;
		case "func_call":
		case "access_func": {
			const call = outer as FunctionCallNode | AccessFunctionCallNode;
			const index = call.params.indexOf(node);
			const params = call.resolved_function?.params.filter((p) => !p.is_self_param);
			return !!call.ref_param_indices?.includes(index) || !!params?.[index]?.type.is_ref;
		}
		default:
			return false;
	}
}

/** Whether `arg` goes to a plain parameter, which can only be read. */
function lends_argument(call: FunctionCallNode | AccessFunctionCallNode, arg: BaseNode): boolean {
	const func = call.resolved_function;
	const index = call.params.indexOf(arg);
	if (!func || index < 0 || func.name === "#init" || starts_task(call)) return false;
	if (call.move_param_indices?.includes(index) || call.ref_param_indices?.includes(index)) {
		return false;
	}
	const param = func.params.filter((p) => !p.is_self_param)[index];
	if (!param || func.params.some((p) => p.is_variadic)) return false;
	return param.declaration === "const" && !param.is_moved && !param.type.is_ref;
}

/** Whether what the call is given can outlive it, in a task. */
function starts_task(call: FunctionCallNode | AccessFunctionCallNode): boolean {
	const flags = call as FunctionCallNode & AccessFunctionCallNode;
	const result = call.resolved_function?.return_type.name ?? "";
	return (
		!!flags.is_thread_ctor ||
		!!flags.is_fiber_ctor ||
		!!flags.is_awaitable_ctor ||
		!!flags.is_nursery_spawn ||
		result.startsWith("Task")
	);
}

/** Whether a name bound from a copy is itself only a reader. */
function is_reader(name: string, body: FunctionBody): boolean {
	return (body.declares.get(name) ?? []).every(({ node }) => {
		const { declaration } = node as DeclarationNode;
		return declaration === "const" || declaration === "var";
	});
}

const EXPRESSIONS = new Set([
	"access",
	"access_field",
	"access_func",
	"func_call",
	"op",
	"grouped",
	"array",
	"value",
	"range",
	"cast",
	"null_access",
	"index",
	"anon_struct",
]);

/** The index where a use is over: its whole expression, or the loop it's in. */
function use_end(use: Entry, copy: Entry): number {
	let entry = use;
	while (entry.parent && EXPRESSIONS.has(entry.parent.node.node_type)) entry = entry.parent;
	let end = entry.end;
	for (let p = entry.parent; p && p !== copy.parent; p = p.parent) {
		if (p.node.node_type === "for" || p.node.node_type === "while") end = p.end;
	}
	return end;
}

/** A node's children, in the order they run. */
function evaluation_order(node: BaseNode): BaseNode[] {
	const children = child_nodes(node);
	if (node.node_type !== "assign") return children;
	const { left_value } = node as AssignmentNode;
	return [...children.filter((c) => c !== left_value), left_value];
}

function enclosing_declare(entry: Entry): Entry | undefined {
	for (let p = entry.parent; p; p = p.parent) {
		if (p.node.node_type === "declare") return p;
		if (!EXPRESSIONS.has(p.node.node_type)) return undefined;
	}
	return undefined;
}

function inside(entry: Entry, type: string): boolean {
	for (let p = entry.parent; p; p = p.parent) if (p.node.node_type === type) return true;
	return false;
}

function is_scalar(type: Type | undefined): boolean {
	return (
		!!type?.name &&
		type.name !== "string" &&
		SIMPLE_TYPES.includes(type.name) &&
		!type.is_array &&
		!type.is_ref &&
		!type.is_view
	);
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}

function walk(root: BaseNode, visit: (node: BaseNode) => void): void {
	const stack: BaseNode[] = [root];
	while (stack.length) {
		const node = stack.pop()!;
		visit(node);
		for (const child of child_nodes(node)) stack.push(child);
	}
}
