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
import type StructNode from "../../nodes/StructNode.ts";
import type SwitchNode from "../../nodes/SwitchNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { names_value, terms_of } from "./assigned_constraint.ts";
import { followed_call } from "./check_init_fields.ts";

/** Whether the field has its first value: `exits` where the code doesn't go on. */
type State = "unset" | "set" | "exits";

/**
 * A new struct's memory holds whatever was there before, until `#init` sets it.
 * Every path has to set the field, and nothing before that may read it: not directly, nor by copying `self` or
 * passing it to a function that reads the field.
 */
export default function check_init_order(
	init: FunctionNode,
	self_index: number,
	declared: DeclarationNode,
	struct: StructNode,
	status: CheckStatus,
): void {
	const field = declared.name;
	const has = declared.constraint ? "has a constraint" : "has no default";
	const walk = new InitWalk(field, struct, status, [], tied_fields(field, struct.fields));
	const ends = walk.run_function(init, self_index);
	if (walk.read_at !== undefined && walk.used) {
		add_error(
			status,
			"field_not_assigned",
			walk.used === field
				? `This sets '${field}' in another function, when a field that it is compared with already has its value --> assign '${field}' in '#init' itself`
				: `This uses '${walk.used}' before '#init' assigns '${field}', so the constraint between them might not hold yet --> assign '${field}' first`,
			walk.read_at,
		);
	} else if (walk.read_at !== undefined) {
		add_error(
			status,
			"field_not_assigned",
			`Field '${field}' may be read before '#init' assigns it${declared.constraint ? ", so its constraint might not hold yet" : ""} --> assign it first, or give it a default`,
			walk.read_at,
		);
	} else if (ends === "unset") {
		add_error(
			status,
			"field_not_assigned",
			`Field '${field}' ${has}, but some path through '#init' doesn't assign it --> assign it on every path, or give it a default`,
			init.start,
		);
	}
}

/** The fields that a constraint compares with `field`, those one compares with them, and so on. */
function tied_fields(field: string, fields: DeclarationNode[]): Set<string> {
	const tied = new Set([field]);
	for (const name of tied) {
		for (const { name: constrained, constraint } of fields) {
			for (const term of constraint ? terms_of(constraint) : []) {
				const named = fields.map((f) => f.name).filter((f) => names_value(term, f));
				const all = [constrained, ...named];
				if (all.includes(name)) for (const other of all) tied.add(other);
			}
		}
	}
	return tied;
}

class InitWalk {
	/** Where the field may first be read before it has a value. Nothing after that matters. */
	read_at: number | undefined = undefined;
	/** The field that was used there, if it isn't the one without a value. */
	used: string | undefined = undefined;
	private root = "";
	/** The state at each `return`. */
	private returned: State[] = [];
	/** The fields tied to this one that `#init` has set so far. */
	private set_first = new Set<string>();

	constructor(
		private field: string,
		private struct: StructNode,
		private status: CheckStatus,
		private running: FunctionNode[],
		private tied: Set<string>,
		/**
		 * In a function that `#init` calls while only some of the tied fields have their
		 * value. It takes the constraints between them as facts, so it can't use them.
		 */
		private is_half_set = false,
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
				if (is_first && this.is_half_set) return this.read_early(left_value, this.field);
				if (this.use_tied(left_value)) return "unset";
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
			case "func": {
				// A lambda may be called before the field is set, and may not be at all.
				const { is_half_set } = this;
				const returned = this.returned.slice();
				this.is_half_set ||= this.tied.size > 1;
				this.run((node as FunctionNode).statements);
				this.is_half_set = is_half_set;
				this.returned = returned;
				return "unset";
			}
			case "raw":
				// Only the library has these. What they do is its own business.
				return "set";
			case "func_call":
			case "access":
				return this.expression(node);
			case "value":
				return (node as ValueNode).value === this.root ? this.read_early(node) : "unset";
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
		if (this.is_field(node)) return this.read_early(node);
		this.use_tied(node);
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
		const followed = followed_call(node, this.root, this.struct, this.status);
		if (!followed || this.running.includes(followed.callee)) return this.read_early(node);
		const { callee, at, is_alias } = followed;
		const is_half_set = this.is_half_set || this.set_first.size > 0;
		const inner = new InitWalk(
			this.field,
			this.struct,
			this.status,
			this.running,
			this.tied,
			is_half_set,
		);
		const after = inner.run_function(callee, at);
		if (inner.read_at !== undefined) return this.read_early(node, inner.used);
		return is_alias ? after : "unset";
	}

	private read_early(node: BaseNode, used?: string): State {
		if (this.read_at === undefined) {
			this.read_at = node.start;
			this.used = used;
		}
		return "unset";
	}

	private is_root(node: BaseNode): boolean {
		return node.node_type === "value" && (node as ValueNode).value === this.root;
	}

	private is_field(node: BaseNode): boolean {
		return this.field_name(node) === this.field;
	}

	/** Note the use of a field that is compared with this one, if `node` is that. */
	private use_tied(node: BaseNode): boolean {
		const name = this.field_name(node);
		if (!name || name === this.field || !this.tied.has(name)) return false;
		if (this.is_half_set) this.read_early(node, name);
		this.set_first.add(name);
		return true;
	}

	/** `pos` for `self.pos`. */
	private field_name(node: BaseNode): string | undefined {
		if (node.node_type !== "access") return undefined;
		const { target, access } = node as AccessNode;
		if (access.node_type !== "access_field" || !this.is_root(target)) return undefined;
		return (access as AccessFieldNode).name;
	}
}

function join(states: State[]): State {
	if (states.includes("unset")) return "unset";
	return states.includes("set") ? "set" : "exits";
}
