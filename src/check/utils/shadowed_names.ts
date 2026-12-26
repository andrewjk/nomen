import type AsyncBlockNode from "../../nodes/AsyncBlockNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes, is_ast_node } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type ForLoopNode from "../../nodes/ForLoopNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import type { MatchCase } from "../../nodes/MatchNode.ts";
import type { MatchPattern } from "../../nodes/MatchPattern.ts";
import type RawNode from "../../nodes/RawNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";

/**
 * A name declared in an inner scope whose own value reads the outer binding of
 * that name (`const x = x.next()`) can't keep it: in C and JS the new variable
 * is already in scope inside its initializer, and aarch64 has given it its
 * slot. The same goes for a loop item (`for x of x`), a match binding
 * (`match x { case .some(x) ...`) and a local that redeclares a parameter, item
 * or binding of the block it is in (one scope in C and JS).
 *
 * `rename_shadowing_names` gives each of those a name of its own before
 * anything is checked, so every pass and backend sees two different variables.
 * `source_name` takes the marker off again wherever a name is shown.
 *
 * A local that shares its name with a file-scope variable set at run time gets one
 * too, so the native builds can tell the uses of that variable by its name
 * (build_common/split_computed_globals.ts).
 */
const MARKER = "__shadow_";
const MARKED = /__shadow_\d+/g;

/** `text` with the names in it as the program wrote them. */
export function source_name(text: string): string {
	return text.includes(MARKER) ? text.replace(MARKED, "") : text;
}

interface Scope {
	names: Set<string>;
	/** Parameters, loop items and match bindings: the body's own declarations
	 *  may redeclare these. */
	is_header?: boolean;
	/** Names only the System library declares (the root scope). */
	library?: Set<string>;
}

type Block = BaseNode & { statements: BaseNode[] };

function statements_of(node: BaseNode): BaseNode[] | undefined {
	const statements = (node as Partial<Block>).statements;
	return Array.isArray(statements) ? statements : undefined;
}

export function rename_shadowing_names(root: BaseNode): void {
	const statements = statements_of(root);
	if (!statements) return;
	const names = new Set<string>();
	const library = new Set<string>();
	for (const node of statements) {
		if (node.node_type !== "declare" && node.node_type !== "func") continue;
		const decl = node as DeclarationNode | FunctionNode;
		if (decl.is_library) library.add(decl.name);
		else names.add(decl.name);
	}
	const computed = new Set(
		statements.filter((s): s is DeclarationNode => is_computed_global(s)).map((s) => s.name),
	);
	const none = new Set<string>();
	// Numbered from 1 in each declaration, so a library function's names don't
	// depend on the program it is compiled with.
	for (const node of statements) {
		const { is_library } = node as FunctionNode;
		new Renamer([{ names, library }], is_library ? none : computed).visit(node);
	}
}

function is_computed_global(node: BaseNode): boolean {
	if (node.node_type !== "declare") return false;
	const { is_library, value } = node as DeclarationNode;
	return !is_library && !!value && value.node_type !== "value" && value.node_type !== "func";
}

class Renamer {
	private scopes: Scope[];
	private count = 0;
	private globals: Set<string>;

	constructor(scopes: Scope[], globals: Set<string>) {
		this.scopes = scopes;
		this.globals = globals;
	}

	visit(node: BaseNode): void {
		switch (node.node_type) {
			case "func":
				return this.visit_function(node as FunctionNode);
			case "for":
				return this.visit_for(node as ForLoopNode);
			case "match":
				return this.visit_match(node as MatchNode);
			case "async_block": {
				const block = node as AsyncBlockNode;
				if (block.timeout) this.visit(block.timeout);
				const header = new Set(block.nursery_name ? [block.nursery_name] : []);
				return this.in_header(header, () => this.visit_block(block.statements));
			}
		}
		const statements = statements_of(node);
		for (const child of child_nodes(node)) {
			if (!statements?.includes(child)) this.visit(child);
		}
		if (statements) this.visit_block(statements);
	}

	private in_header(names: Set<string>, body: () => void): void {
		this.scopes.push({ names, is_header: true });
		body();
		this.scopes.pop();
	}

	private visit_function(func: FunctionNode): void {
		for (const child of child_nodes(func)) {
			if (!func.statements.includes(child)) this.visit(child);
		}
		this.in_header(new Set(func.params.map((p) => p.name)), () =>
			this.visit_block(func.statements),
		);
	}

	private visit_for(loop: ForLoopNode): void {
		this.visit(loop.list);
		const bound = loop_names(loop);
		for (const name_node of bound) {
			const name = name_node.value;
			const reads = this.is_outer(name) && mentions(loop.list, name);
			if (name === "_" || !(reads || this.globals.has(name))) continue;
			const to = this.fresh(name);
			name_node.value = to;
			for (const s of rest_of_scope(loop.statements, 0, name)) rename(s, name, to);
			if (loop.update) rename(loop.update, name, to);
		}
		this.in_header(new Set(bound.map((n) => n.value)), () => {
			if (loop.update) this.visit(loop.update);
			this.visit_block(loop.statements);
		});
	}

	private visit_match(match: MatchNode): void {
		this.visit(match.value);
		for (const arm of match.cases) {
			for (const name of case_names(arm)) {
				const reads = this.is_outer(name) && mentions(match.value, name);
				if (name === "_" || !(reads || this.globals.has(name))) continue;
				const to = this.fresh(name);
				arm.params = arm.params?.map((p) => (p === name ? to : p));
				if (arm.pattern) rename_binding(arm.pattern, name, to);
				if (arm.guard) rename(arm.guard, name, to);
				rename(arm.branch, name, to);
			}
			this.in_header(case_names(arm), () => {
				if (arm.guard) this.visit(arm.guard);
				this.visit(arm.branch);
			});
		}
		if (match.else_branch) this.visit(match.else_branch);
	}

	private visit_block(statements: BaseNode[]): void {
		const names = new Set<string>();
		for (const s of statements) {
			if (s.node_type === "func") names.add((s as FunctionNode).name);
		}
		this.scopes.push({ names });
		for (let i = 0; i < statements.length; i++) {
			const statement = statements[i];
			if (statement.node_type === "declare") {
				this.visit_declaration(statement as DeclarationNode, statements, i);
			}
			this.visit(statement);
		}
		this.scopes.pop();
	}

	private visit_declaration(decl: DeclarationNode, statements: BaseNode[], index: number): void {
		const scope = this.scopes.at(-1)!;
		const name = decl.name;
		// (Declared twice in one block is the checker's error to report.)
		if (name && name !== "_" && !scope.names.has(name)) {
			const header = this.scopes.at(-2);
			const redeclares = !!header?.is_header && header.names.has(name);
			const is_lambda = decl.value?.node_type === "func";
			const reads = !!decl.value && this.is_outer(name, is_lambda) && mentions(decl.value, name);
			if (redeclares || reads || this.globals.has(name)) {
				const to = this.fresh(name);
				decl.name = to;
				if (is_lambda && (decl.value as FunctionNode).name === name) {
					(decl.value as FunctionNode).name = to;
				}
				if (decl.constraint) rename(decl.constraint, name, to);
				// `const [x, y] = x` reads one shared `x` node for both.
				const source = destructured_source(decl);
				for (const s of rest_of_scope(statements, index + 1, name)) {
					if (source && destructured_source(s) === source) continue;
					rename(s, name, to);
				}
			}
		}
		scope.names.add(decl.name);
	}

	/**
	 * Whether a scope outside the current one binds `name`. A lambda may call
	 * itself by the name it is bound to, so a library function that happens
	 * to share the name doesn't count for one.
	 */
	private is_outer(name: string, is_lambda = false): boolean {
		return this.scopes.some((s) => s.names.has(name) || (!is_lambda && !!s.library?.has(name)));
	}

	private fresh(name: string): string {
		return `${source_name(name)}${MARKER}${++this.count}`;
	}
}

/** The names a `for` loop binds: its item (or pattern) and its index. */
function loop_names(loop: ForLoopNode): ValueNode[] {
	const nodes = [loop.item, loop.index, ...(loop.pattern ?? [])];
	return nodes.filter((n): n is ValueNode => n?.node_type === "value" && !!(n as ValueNode).value);
}

function case_names(arm: MatchCase): Set<string> {
	const names = new Set(arm.params ?? []);
	if (arm.pattern) pattern_names(arm.pattern, names);
	return names;
}

function pattern_names(pattern: MatchPattern, names: Set<string>): void {
	if (pattern.kind === "bind") names.add(pattern.name);
	for (const child of sub_patterns(pattern)) pattern_names(child, names);
}

function rename_binding(pattern: MatchPattern, from: string, to: string): void {
	if (pattern.kind === "bind" && pattern.name === from) pattern.name = to;
	for (const child of sub_patterns(pattern)) rename_binding(child, from, to);
}

function sub_patterns(pattern: MatchPattern): MatchPattern[] {
	switch (pattern.kind) {
		case "case":
			return pattern.args ?? [];
		case "struct":
			return pattern.fields.map((f) => f.pattern);
		case "or":
			return pattern.alts;
		default:
			return [];
	}
}

/** The node a destructured name is read from (see parse_destructuring). */
function destructured_source(node: BaseNode): BaseNode | undefined {
	const access = (node as DeclarationNode).value as
		| { target?: BaseNode; access?: { is_destructure?: boolean } }
		| undefined;
	return node.node_type === "declare" && access?.access?.is_destructure ? access.target : undefined;
}

/**
 * The nodes of a block, from statement `start`, where `name` still means what
 * it means at `start`: up to a statement that declares it again, of which only
 * the value counts.
 */
function rest_of_scope(statements: BaseNode[], start: number, name: string): BaseNode[] {
	const out: BaseNode[] = [];
	if (statements.some((s) => s.node_type === "func" && (s as FunctionNode).name === name)) {
		return out;
	}
	for (let i = start; i < statements.length; i++) {
		const statement = statements[i];
		if (statement.node_type === "declare" && (statement as DeclarationNode).name === name) {
			const decl = statement as DeclarationNode;
			if (decl.value) out.push(decl.value);
			if (decl.swap) out.push(decl.swap);
			break;
		}
		out.push(statement);
	}
	return out;
}

function mentions(node: BaseNode, name: string): boolean {
	return walk_uses(node, name, () => true);
}

function rename(node: BaseNode, from: string, to: string): void {
	walk_uses(node, from, (use) => {
		if (use.node_type === "value") (use as ValueNode).value = to;
		else if (use.node_type === "func_call") (use as FunctionCallNode).name = to;
		else (use as RawNode).value = (use as RawNode).value.replace(raw_use(from), to);
		return false;
	});
}

/** A use of a variable in raw C: the word, but not as a member. */
function raw_use(name: string): RegExp {
	return new RegExp(`(?<![\\w.]|->)${name}\\b`, "g");
}

/**
 * Call `on_use` for each node under `node` that reads or writes the binding
 * `name` stands for there, skipping the scopes that bind the name again.
 * Stops (and returns true) when `on_use` does.
 */
function walk_uses(node: BaseNode, name: string, on_use: (use: BaseNode) => boolean): boolean {
	const all = (nodes: (BaseNode | undefined)[]): boolean =>
		nodes.some((n) => !!n && walk_uses(n, name, on_use));

	switch (node.node_type) {
		case "value": {
			const value = node as ValueNode;
			if (value.value === name && !value.qualifier && on_use(value)) return true;
			break;
		}
		case "func_call":
			if ((node as FunctionCallNode).name === name && on_use(node)) return true;
			break;
		case "raw":
			return raw_use(name).test((node as RawNode).value) && on_use(node);
		case "for": {
			const loop = node as ForLoopNode;
			if (all([loop.list])) return true;
			if (loop_names(loop).some((n) => n.value === name)) return false;
			return all([loop.update, ...rest_of_scope(loop.statements, 0, name)]);
		}
		case "match": {
			const match = node as MatchNode;
			if (all([match.value, match.else_branch])) return true;
			return match.cases.some((arm) => {
				if (all([arm.match_value, ...pattern_nodes(arm.pattern)])) return true;
				return !case_names(arm).has(name) && all([arm.guard, arm.branch]);
			});
		}
		case "async_block": {
			const block = node as AsyncBlockNode;
			if (all([block.timeout])) return true;
			return block.nursery_name !== name && all(rest_of_scope(block.statements, 0, name));
		}
		case "func": {
			const func = node as FunctionNode;
			if (func.params.some((p) => p.name === name)) {
				return all(func.params.map((p) => p.default_value));
			}
			break;
		}
	}
	const statements = statements_of(node);
	if (!statements) return all(child_nodes(node));
	return (
		all(child_nodes(node).filter((n) => !statements.includes(n))) ||
		all(rest_of_scope(statements, 0, name))
	);
}

function pattern_nodes(pattern: MatchPattern | undefined): BaseNode[] {
	if (!pattern) return [];
	const own = Object.values(pattern).filter(is_ast_node);
	return [...own, ...sub_patterns(pattern).flatMap(pattern_nodes)];
}
