import add_error from "../../add_error.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type BlockNode from "../../nodes/BlockNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import type SwitchNode from "../../nodes/SwitchNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/** Whether the field has its first value: `exits` where the code doesn't go on. */
type State = "unset" | "set" | "exits";

/** Finds the function a call runs, and which of its parameters is the instance. */
type Follow = (
	call: BaseNode,
	root: string,
) => { callee: FunctionNode; at: number; is_alias: boolean } | undefined;

/** The field may be read here, before it has a value. */
class EarlyRead extends Error {
	constructor(readonly at: number) {
		super();
	}
}

/**
 * A new struct's memory holds whatever was there before, until `#init` sets it.
 * Every path has to set the field, and nothing before that may read it: not directly, nor by copying `self` or
 * passing it to a function that reads the field.
 */
export default function check_init_order(
	init: FunctionNode,
	self_index: number,
	declared: DeclarationNode,
	follow: Follow,
	status: CheckStatus,
): void {
	const field = declared.name;
	const has = declared.constraint ? "has a constraint" : "has no default";
	try {
		const ends = new InitWalk(field, follow, []).run_function(init, self_index);
		if (ends === "unset") {
			add_error(
				status,
				"field_not_assigned",
				`Field '${field}' ${has}, but some path through '#init' doesn't assign it --> assign it on every path, or give it a default`,
				init.start,
			);
		}
	} catch (e) {
		if (!(e instanceof EarlyRead)) throw e;
		add_error(
			status,
			"field_not_assigned",
			`Field '${field}' may be read before '#init' assigns it${declared.constraint ? ", so its constraint might not hold yet" : ""} --> assign it first, or give it a default`,
			e.at,
		);
	}
}

class InitWalk {
	private root = "";
	/** The state at each `return`. */
	private returned: State[] = [];

	constructor(
		private field: string,
		private follow: Follow,
		private running: FunctionNode[],
	) {}

	run_function(func: FunctionNode, at: number): State {
		this.root = func.params[at].name;
		this.running = [...this.running, func];
		const end = this.run(func.statements);
		return join([...this.returned, end]);
	}

	private run(statements: BaseNode[]): State {
		for (const statement of statements) {
			const state = this.step(statement);
			if (state !== "unset") return state;
		}
		return "unset";
	}

	/** The state after `node`, which starts with the field unset. */
	private step(node: BaseNode): State {
		// (Temporaries that the check moved out of it, which run first.)
		const { allocations } = node as { allocations?: BaseNode[] };
		const state = allocations ? this.steps(allocations) : "unset";
		return state === "unset" ? this.step_into(node) : state;
	}

	private step_into(node: BaseNode): State {
		switch (node.node_type) {
			case "assign": {
				const { left_value, right_value, operator, swap } = node as AssignmentNode;
				const is_first = !operator && !swap && this.is_field(left_value);
				const state = this.step(right_value);
				if (state !== "unset") return state;
				return is_first ? "set" : this.steps(child_nodes(node).filter((n) => n !== right_value));
			}
			case "return": {
				const state = this.steps(child_nodes(node));
				this.returned.push(state);
				return "exits";
			}
			case "panic":
			case "todo":
				this.steps(child_nodes(node));
				return "exits";
			case "break":
			case "continue":
				return "exits";
			case "if": {
				const { condition, if_branch, else_branch } = node as IfElseNode;
				const state = this.step(condition);
				if (state !== "unset") return state;
				return join([this.branch(if_branch), this.branch(else_branch)]);
			}
			case "switch": {
				const { cases, else_branch } = node as SwitchNode;
				// (Each condition runs only once those above it were false.)
				const states: State[] = [];
				for (const { condition, branch } of cases) {
					const state = this.step(condition);
					if (state !== "unset") return join([...states, state]);
					states.push(this.branch(branch));
				}
				return join([...states, this.branch(else_branch)]);
			}
			case "match": {
				const { value, cases, else_branch } = node as MatchNode;
				const state = this.step(value);
				if (state !== "unset") return state;
				const states = cases.map(({ guard, branch }) => {
					if (guard) this.step(guard);
					return this.branch(branch);
				});
				return join(else_branch ? [...states, this.branch(else_branch)] : states);
			}
			case "for":
			case "while": {
				// It may not run at all, so what it sets doesn't count after it.
				const { statements } = node as BaseNode & BlockNode;
				this.steps(child_nodes(node).filter((n) => !statements.includes(n)));
				this.run(statements);
				return "unset";
			}
			case "op": {
				// The right side of an `&&` may not run.
				const [first, ...rest] = child_nodes(node);
				const state = first ? this.step(first) : "unset";
				if (state === "unset") this.steps(rest);
				return state;
			}
			case "raw":
				// Only the library has these. What they do is its own business.
				return "set";
			case "func_call":
			case "access":
				return this.expression(node);
			case "value":
				if ((node as ValueNode).value === this.root) throw new EarlyRead(node.start);
				return "unset";
			default:
				return this.steps(child_nodes(node));
		}
	}

	private steps(nodes: BaseNode[]): State {
		for (const node of nodes) {
			const state = this.step(node);
			if (state !== "unset") return state;
		}
		return "unset";
	}

	private branch(branch: (BaseNode & BlockNode) | undefined): State {
		return branch ? this.run(branch.statements) : "unset";
	}

	private expression(node: BaseNode): State {
		if (this.is_field(node)) throw new EarlyRead(node.start);
		if (node.node_type === "access") {
			const { target, access } = node as AccessNode;
			// Another field of the instance.
			if (access.node_type === "access_field" && this.is_root(target)) return "unset";
		}
		const args =
			node.node_type === "access"
				? [
						(node as AccessNode).target,
						...((node as AccessNode).access.node_type === "access_func"
							? ((node as AccessNode).access as AccessFunctionCallNode).params
							: child_nodes((node as AccessNode).access)),
					]
				: child_nodes(node);
		const is_call = node.node_type === "func_call" || args.some((arg) => this.is_root(arg));
		if (!is_call || !args.some((arg) => this.is_root(arg))) return this.steps(args);
		const state = this.steps(args.filter((arg) => !this.is_root(arg)));
		if (state !== "unset") return state;
		const followed = this.follow(node, this.root);
		if (!followed || this.running.includes(followed.callee)) throw new EarlyRead(node.start);
		const { callee, at, is_alias } = followed;
		try {
			const after = new InitWalk(this.field, this.follow, this.running).run_function(callee, at);
			return is_alias ? after : "unset";
		} catch (e) {
			throw e instanceof EarlyRead ? new EarlyRead(node.start) : e;
		}
	}

	private is_root(node: BaseNode): boolean {
		return node.node_type === "value" && (node as ValueNode).value === this.root;
	}

	private is_field(node: BaseNode): boolean {
		if (node.node_type !== "access") return false;
		const { target, access } = node as AccessNode;
		if (access.node_type !== "access_field" || !this.is_root(target)) return false;
		return (access as AccessFieldNode).name === this.field;
	}
}

function join(states: State[]): State {
	if (states.includes("unset")) return "unset";
	return states.includes("set") ? "set" : "exits";
}
