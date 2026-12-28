import add_error from "../../add_error.ts";
import { is_built_in_type } from "../../built_in_types.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type RootNode from "../../nodes/RootNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { setup_effects, setup_effects_of } from "./callee_effects.ts";

const DECLARATIONS = ["func", "struct", "extend", "trait", "enum", "bitset", "import"];

/**
 * The program's variables get their values from top to bottom, before `main`. A
 * function called while that happens may use a variable further down, which on C
 * and aarch64 is still zero: the null pointer of an array that no code has made.
 * That is an error, unless the value is one the backends have ready from the start.
 */
export function check_global_order(root: RootNode, status: CheckStatus): void {
	const boundary = status.library_boundary ?? Infinity;
	const statements = root.statements.filter(
		(s) => !DECLARATIONS.includes(s.node_type) && s.start < boundary,
	);
	const globals = statements.filter((s) => s.node_type === "declare") as DeclarationNode[];
	const ready = ready_globals(globals, status);
	root.ready_globals = ready;

	/** How many of each name are still to be set. */
	const unset = new Map<string, number>();
	const names = new Map<string, number>();
	for (const { name } of globals) names.set(name, (names.get(name) ?? 0) + 1);
	for (const decl of globals) {
		if (!ready.includes(decl)) unset.set(decl.name, (unset.get(decl.name) ?? 0) + 1);
	}
	/** Functions kept in a variable so far, which any call of one may reach. */
	const kept = new Set<FunctionNode>();
	/** The program's types that each variable's value has in it. */
	const holds = new Map<string, string[]>();
	for (const statement of statements) {
		if (!unset.size) return;
		const { uses, makes } = effects_of(statement, kept, holds, status);
		for (const [name, via] of uses) {
			// (Two files can have a variable of one name: only both unset is sure.)
			if (!unset.has(name) || unset.get(name) !== names.get(name)) continue;
			add_error(status, "global_used_before_set", reason(name, via, statement), statement.start);
			break;
		}
		if (statement.node_type !== "declare") continue;
		const decl = statement as DeclarationNode;
		holds.set(decl.name, makes);
		if (ready.includes(decl)) continue;
		const left = unset.get(decl.name)! - 1;
		if (left) unset.set(decl.name, left);
		else unset.delete(decl.name);
	}
}

function reason(name: string, via: string | undefined, statement: BaseNode): string {
	const move = `--> move the declaration of '${name}' above it`;
	if (via) return `'${via}' uses '${name}', which isn't set yet when this runs ${move}`;
	const is_own = statement.node_type === "declare" && (statement as DeclarationNode).name === name;
	return is_own
		? `'${name}' is used in its own first value`
		: `'${name}' isn't set yet here ${move}`;
}

/** The variables that running `statement` may use, each with the function it
 *  is used in, and the program's types it may make. */
function effects_of(
	statement: BaseNode,
	kept: Set<FunctionNode>,
	holds: Map<string, string[]>,
	status: CheckStatus,
): { uses: Map<string, string | undefined>; makes: string[] } {
	const uses = new Map<string, string | undefined>();
	const makes = new Set<string>();
	const present = new Set<string>();
	const seen = new Set<FunctionNode>();
	const pending: { func: FunctionNode; via: string }[] = [];
	let calls_held = false;
	let calls_library = false;
	const reach = (func: FunctionNode, via?: string): void => {
		if (seen.has(func)) return;
		seen.add(func);
		pending.push({ func, via: via ?? shown_name(func) });
	};
	const add = (effects: ReturnType<typeof setup_effects>, via?: string): void => {
		for (const name of effects.uses) {
			if (!uses.has(name)) uses.set(name, via);
			for (const type of holds.get(name) ?? []) present.add(type);
		}
		for (const name of effects.makes) {
			makes.add(name);
			present.add(name);
		}
		for (const func of [...effects.calls, ...effects.run]) reach(func, via);
		for (const func of effects.kept) kept.add(func);
		calls_held ||= effects.calls_held;
		calls_library ||= effects.calls_library;
	};
	const drain = (): void => {
		for (let next = pending.pop(); next; next = pending.pop()) {
			add(setup_effects_of(next.func, status), next.via);
		}
	};

	add(setup_effects([statement], status));
	for (let count = -1; count !== seen.size;) {
		count = seen.size;
		drain();
		if (calls_held) for (const func of kept) reach(func);
		for (const struct of status.structs) {
			if (struct.is_library || !present.has(struct.name)) continue;
			for (const func of struct.functions) {
				if (func.is_derived) continue;
				// A value made here may end here, unless it is the variable's own.
				const ends =
					func.name === "#destroy" &&
					makes.has(struct.name) &&
					!is_value_of(statement, struct.name);
				if (ends || (calls_library && library_may_call(func, struct.traits, status))) reach(func);
			}
		}
	}
	return { uses, makes: [...present] };
}

/** `var p = P(…)`: the `P` lasts as long as the program. */
function is_value_of(statement: BaseNode, struct: string): boolean {
	const { value } = statement as DeclarationNode;
	return value?.node_type === "func_call" && (value as unknown as { name: string }).name === struct;
}

/** Whether a library trait names the method, as `Hashable` does `hash`. */
function library_may_call(func: FunctionNode, traits: string[], status: CheckStatus): boolean {
	return status.traits.some(
		(t) =>
			t.is_library &&
			traits.includes(t.name) &&
			t.functions.some((f: FunctionNode) => f.name === func.name),
	);
}

function shown_name(func: FunctionNode): string {
	return func.is_closure || !func.name ? "a lambda" : func.name;
}

/**
 * The variables whose values a backend has before any code runs, each after the
 * ones it uses: numbers, and constants worked out from literals.
 */
function ready_globals(globals: DeclarationNode[], status: CheckStatus): DeclarationNode[] {
	const ready: DeclarationNode[] = [];
	const names = new Set<string>();
	let left = globals.filter((d) => !!d.value);
	for (let count = -1; count !== left.length;) {
		count = left.length;
		left = left.filter((decl) => {
			if (!is_ready(decl, names, status)) return true;
			ready.push(decl);
			if (decl.declaration === "const") names.add(decl.name);
			return false;
		});
	}
	return ready;
}

function is_ready(decl: DeclarationNode, names: Set<string>, status: CheckStatus): boolean {
	const value = decl.value!;
	const is_number = (node: BaseNode): boolean =>
		node.node_type === "value" && /^[+\-\d']|^(true|false)$/.test((node as ValueNode).value);
	const { type } = decl;
	const holds_number =
		!type?.name || (is_built_in_type(type.name) && type.name !== "string" && !type.is_nullable);
	if (is_number(value)) return holds_number;
	if (decl.declaration !== "const" || type?.is_nullable) return false;
	if (value.node_type === "array") {
		return (
			type?.storage_kind !== "heap_array" && (value as ArrayValuesNode).values.every(is_number)
		);
	}
	const is_constant = (node: BaseNode): boolean => {
		switch (node.node_type) {
			case "value": {
				const { value: text } = node as ValueNode;
				return is_number(node) || text.startsWith('"') || names.has(text);
			}
			case "grouped":
				return is_constant((node as GroupedNode).value);
			case "op": {
				const { op, left_value, right_value } = node as OperationNode;
				if (!["+", "-", "*", "/", "%", "<<", ">>", "&", "|", "^"].includes(op)) return false;
				return !!left_value && !!right_value && [left_value, right_value].every(is_constant);
			}
			case "access": {
				const { target, access } = node as AccessNode;
				const name = target.node_type === "value" ? (target as ValueNode).value : "";
				return access.node_type === "access_field" && status.enums.some((e) => e.name === name);
			}
		}
		return false;
	};
	return is_constant(value);
}
