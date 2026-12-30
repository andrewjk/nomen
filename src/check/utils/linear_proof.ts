import { get_built_in_type, is_int_type } from "../../built_in_types.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { constraint_on_write, terms_of } from "./assigned_constraint.ts";
import {
	expr_to_string,
	field_at_path,
	find_struct,
	is_never_negative,
	numeric_interval,
	type ReturnBounds,
	string_to_node,
	substitute_constraint,
} from "./flow_bounds.ts";
import { highest, lowest, offset_stays_in_range, parse_bound } from "./overflow.ts";

/**
 * Proves a comparison by linear arithmetic, from the facts recorded on the
 * variables and paths it names, those named by these facts, and so on. The rules
 * in evaluate_const_condition match one fact against one goal; this answers what
 * needs several at once, such as `mid < xs.length` from `mid <= hi - 1` and
 * `hi <= xs.length`. It is asked last, when they can't decide.
 *
 * The goal is negated and added to the facts, and variables are eliminated
 * (Fourier-Motzkin) until either a contradiction like `1 <= 0` is left, which
 * proves the goal, or nothing is.
 *
 * Integers wrap, and this arithmetic doesn't, so a `+`, `-` or `*` is only read
 * as one where its result is known to fit its type.
 */
export default function proves_linearly(goal: BaseNode, status: CheckStatus): boolean {
	return new Prover(status, 0).proves(goal);
}

/**
 * How `value`, about to be stored in `target`, compares with zero, with the names
 * it is made of and with the nearest ones that bound those.
 */
export function proved_bounds(value: BaseNode, target: string, status: CheckStatus): ReturnBounds {
	return new Prover(status, 0).bounds_of(value, target);
}

/** A name, a value for it, and whether that is the only one it can have. */
export interface ExampleValue {
	name: string;
	value: number;
	is_known: boolean;
}

/**
 * Small values for the names in `goal` that break it and fit every fact. "none" if
 * there are none, and undefined for a goal that isn't about sums of integers.
 */
export function find_counterexample(
	goal: BaseNode,
	status: CheckStatus,
): ExampleValue[] | "none" | undefined {
	return new Prover(status, 0).counterexample(goal);
}

/** `sum of n * name, plus constant`. */
interface Linear {
	terms: Map<string, number>;
	constant: number;
}

const MAX_NAMES = 24;
/** How many names a stored value is compared with. */
const MAX_COMPARED = 8;
const MAX_FACTS = 400;
const MAX_DEPTH = 3;
/** How many values a search for a counterexample tries. */
const MAX_TRIED = 20_000;
/** Larger numbers aren't exact enough to add up as doubles. */
const EXACT = 2 ** 52;

class Prover {
	/** Each is known to be `<= 0`. */
	private facts: Linear[] = [];
	private seen = new Set<string>();
	private products: { name: string; a: string; b: string }[] = [];
	private pending: string[] = [];
	/** The comparisons between fields that `facts` has. */
	private tied = new Set<string>();
	/** How many of `products` have been compared with each other. */
	private related = 0;

	constructor(
		private status: CheckStatus,
		private depth: number,
	) {}

	proves(goal: BaseNode): boolean {
		goal = ungroup(goal);
		if (goal.node_type !== "op") return false;
		const { op, left_value, right_value } = goal as OperationNode;
		if (op === "&&") return this.proves(left_value) && this.proves(right_value);
		if (!COMPARISONS.has(op) || !left_value || !right_value) return false;
		const left = this.linear(left_value);
		const right = left && this.linear(right_value);
		return !!right && this.compares(left, op, right);
	}

	bounds_of(value: BaseNode, target: string): ReturnBounds {
		const found: ReturnBounds = { upper: [], lower: [], upper_inclusive: [], lower_inclusive: [] };
		const sum = this.linear(value);
		if (!sum) return found;
		this.gather();
		const names = [...this.seen].filter((n) => /^[A-Za-z_][\w.]*$/.test(n) && n !== target);
		// `const size = w * h` is that product, for a guard that names `size`.
		const products = [...sum.terms.keys()].filter((n) => n.includes(" * "));
		for (const name of products) {
			const other: Linear = { terms: new Map([[name, 1]]), constant: 0 };
			if (this.compares(sum, "<=", other)) found.upper_inclusive.push(name);
			if (this.compares(sum, ">=", other)) found.lower_inclusive.push(name);
		}
		for (const name of ["0", ...names.slice(0, MAX_COMPARED)]) {
			const other = name === "0" ? constant(0) : this.named(name)!;
			if (this.compares(sum, "<=", other)) {
				found.upper_inclusive.push(name);
				if (this.compares(sum, "<", other)) found.upper.push(name);
			}
			if (this.compares(sum, ">=", other)) {
				found.lower_inclusive.push(name);
				if (this.compares(sum, ">", other)) found.lower.push(name);
			}
		}
		return found;
	}

	counterexample(goal: BaseNode): ExampleValue[] | "none" | undefined {
		goal = ungroup(goal);
		if (goal.node_type !== "op") return undefined;
		const { op, left_value, right_value } = goal as OperationNode;
		const left = left_value && this.linear(left_value);
		const right = left && right_value && this.linear(right_value);
		if (!right) return undefined;
		const less = add(left, right, -1);
		const more = scale(less, -1);
		const strictly = (sum: Linear): Linear => add(sum, constant(1), 1);
		// Each is a way to break the goal: sums that are all at most zero.
		const breaks: Linear[][] | undefined = {
			"<": [[more]],
			"<=": [[strictly(more)]],
			">": [[less]],
			">=": [[strictly(less)]],
			"==": [[strictly(less)], [strictly(more)]],
			"!=": [[less, more]],
		}[op as string];
		if (!breaks) return undefined;
		this.gather();
		const own = new Set([...left.terms.keys(), ...right.terms.keys()]);
		for (const broken of breaks) {
			const found = this.solve([...broken, ...this.facts], own);
			if (found === undefined) return undefined;
			if (!found) continue;
			const values: Map<string, number> = found;
			return [...own].map((name) => {
				const value = values.get(name)!;
				const is_known = this.compares(this.named(name)!, "==", constant(value));
				return { name, value, is_known };
			});
		}
		return "none";
	}

	/** Small integers that make every row at most zero, or false if there are none.
	 *  Undefined if a row has a product or a remainder, which aren't free to choose. */
	private solve(rows: Linear[], own: Set<string>): Map<string, number> | false | undefined {
		// Only the names joined to the goal's by some fact matter.
		const names = [...own];
		for (let i = 0; i < names.length; i++) {
			for (const { terms } of rows) {
				if (!terms.has(names[i])) continue;
				for (const name of terms.keys()) if (!names.includes(name)) names.push(name);
			}
		}
		if (names.some((name) => !/^[\w.]+$/.test(name))) return undefined;
		const near = rows.flatMap((r) => [r.constant - 1, r.constant, r.constant + 1]);
		const candidates = [0, 1, -1, 2, 3, 4, 5, ...near, ...near.map((n) => -n)];
		const values = [...new Set(candidates)].filter((n) => Math.abs(n) < EXACT);
		values.sort((a, b) => Math.abs(a) - Math.abs(b) || b - a);
		const nonzero = names.map((name) =>
			this.status.values.some((v) => v.nonzero_exprs?.includes(name)),
		);
		// Each row can be judged once its last name has a value.
		const due = names.map((_, i): Linear[] =>
			rows.filter((r) => {
				const at = [...r.terms.keys()].map((name) => names.indexOf(name));
				return at.length > 0 && Math.max(...at) === i && !at.includes(-1);
			}),
		);
		const chosen = new Map<string, number>();
		let tried = 0;
		const choose = (i: number): boolean => {
			if (i === names.length) return true;
			for (const value of values) {
				if (++tried > MAX_TRIED) return false;
				if (value === 0 && nonzero[i]) continue;
				chosen.set(names[i], value);
				const fits = due[i].every((r) => {
					let sum = r.constant;
					for (const [name, n] of r.terms) sum += n * chosen.get(name)!;
					return sum <= 0;
				});
				if (fits && choose(i + 1)) return true;
			}
			chosen.delete(names[i]);
			return false;
		};
		return choose(0) ? chosen : false;
	}

	/** Whether `left op right` follows from the facts. */
	private compares(left: Linear, op: string, right: Linear): boolean {
		if (op === "==") {
			return this.compares(left, "<=", right) && this.compares(left, ">=", right);
		}
		if (op === ">" || op === ">=") return this.compares(right, op === ">" ? "<" : "<=", left);
		// Not `left < right` is `right - left <= 0`; not `left <= right` is one more.
		const negated = add(right, left, -1);
		if (op === "<=") negated.constant += 1;
		this.gather();
		return contradicts([...this.facts, negated]);
	}

	/** `node` as a sum, or undefined if it isn't one or may wrap. */
	private linear(node: BaseNode): Linear | undefined {
		node = ungroup(node);
		if (node.node_type === "op") return this.operation(node as OperationNode);
		if (node.node_type !== "value" && node.node_type !== "access") return undefined;
		const text =
			node.node_type === "value" ? (node as ValueNode).value : expr_to_string(node, this.status);
		if (!text) return undefined;
		if (/^[+-]?\d+$/.test(text)) return constant(Number(text));
		if (!/^[A-Za-z_]\w*(\.\w+)*$/.test(text) || !this.is_integer(text)) return undefined;
		return this.named(text);
	}

	private operation(node: OperationNode): Linear | undefined {
		const { op, left_value, right_value } = node;
		if (!ARITHMETIC.has(op) || !left_value || !right_value) return undefined;
		const left = this.linear(left_value);
		const right = left && this.linear(right_value);
		if (!right) return undefined;
		if (op === "+" || op === "-") {
			const result = add(left, right, op === "+" ? 1 : -1);
			const fits = offset_stays_in_range(node, this.status) || this.stays_between(node, result);
			return fits ? result : undefined;
		}
		if (op === "*") return this.product(node, left, right);
		const divisor = literal(right);
		if (divisor === undefined || divisor < 1) return undefined;
		return op === "/" ? this.quotient(left, divisor) : this.remainder(left, divisor);
	}

	/** Whether a sum lies between two numbers its own type holds, so it can't have wrapped. */
	private stays_between(node: OperationNode, sum: Linear): boolean {
		if (this.depth >= MAX_DEPTH) return false;
		// (Two different types don't add up, so the operation's is any name's.)
		const leaves = leaf_names(node, this.status);
		if (!leaves.length || !leaves.every((n) => is_word(n, this.status))) return false;
		const names = leaves;
		const ends = [constant(0), ...names.map((n) => this.named(n)!)];
		const inner = this.deeper();
		return (
			ends.some((e) => e && inner.compares(e, "<=", sum)) &&
			ends.some((e) => e && inner.compares(sum, "<=", e))
		);
	}

	private product(node: OperationNode, left: Linear, right: Linear): Linear | undefined {
		// (Undefined unless both ends fit.)
		if (highest(node, this.status) === undefined) return undefined;
		const by = literal(right) ?? literal(left);
		if (by !== undefined) return scale(literal(right) !== undefined ? left : right, by);
		const [a, b] = [single(left), single(right)].sort();
		if (!a || !b) return undefined;
		const name = `${a} * ${b}`;
		if (!this.products.some((p) => p.name === name)) this.products.push({ name, a, b });
		return { terms: new Map([[name, 1]]), constant: 0 };
	}

	/** `left / by`, as a name of its own: `by` times it is `left`, give or take a remainder. */
	private quotient(left: Linear, by: number): Linear {
		const name = `(${show(left)}) / ${by}`;
		const result: Linear = { terms: new Map([[name, 1]]), constant: 0 };
		if (this.seen.has(name)) return result;
		this.seen.add(name);
		const whole = scale(result, by);
		// It rounds towards zero.
		const over = this.is_nonnegative(left) ? 0 : by - 1;
		this.facts.push(add(whole, add(left, constant(over), 1), -1));
		this.facts.push(add(add(left, constant(by - 1), -1), whole, -1));
		if (over === 0) this.facts.push(scale(result, -1));
		return result;
	}

	private remainder(left: Linear, by: number): Linear {
		const name = `(${show(left)}) % ${by}`;
		const result: Linear = { terms: new Map([[name, 1]]), constant: 0 };
		if (this.seen.has(name)) return result;
		this.seen.add(name);
		const is_nonnegative = this.is_nonnegative(left);
		this.facts.push(add(result, constant(by - 1), -1));
		this.facts.push(add(constant(is_nonnegative ? 0 : 1 - by), result, -1));
		if (is_nonnegative) this.facts.push(add(result, left, -1));
		return result;
	}

	private is_nonnegative(sum: Linear): boolean {
		return this.depth < MAX_DEPTH && this.deeper().compares(constant(0), "<=", sum);
	}

	/** Another prover, for a question that comes up while gathering this one's facts. */
	private deeper(): Prover {
		const inner = new Prover(this.status, this.depth + 1);
		inner.products = this.products.slice();
		inner.facts = this.facts.slice();
		inner.pending = [...this.seen, ...this.pending].filter((n) => /^[\w.]+$/.test(n));
		return inner;
	}

	private named(name: string): Linear | undefined {
		if (!this.seen.has(name) && !this.pending.includes(name)) {
			if (this.seen.size + this.pending.length >= MAX_NAMES) return undefined;
			this.pending.push(name);
		}
		return { terms: new Map([[name, 1]]), constant: 0 };
	}

	private is_integer(name: string): boolean {
		if (!name.includes(".")) {
			const type = this.status.values.findLast((v) => v.name === name)?.type;
			return !!type?.name && !type.is_array && !type.is_nullable && is_int_type(type.name);
		}
		const field = field_at_path(name, this.status);
		// (A string's length isn't a declared field.)
		if (!field) return is_never_negative(name, this.status);
		// (An inferred field, `var length = 0`, may not have been given its type yet.)
		const { type } = field;
		if (!type?.name) return is_never_negative(name, this.status);
		return !type.is_array && !type.is_nullable && is_int_type(type.name);
	}

	/** Everything recorded about the names so far, and about those it brings in. */
	private gather(): void {
		if (this.products.length) this.name_products();
		for (let next = this.pending.shift(); next !== undefined; next = this.pending.shift()) {
			if (this.seen.has(next)) continue;
			this.seen.add(next);
			this.facts_about(next);
		}
		this.relate_products();
	}

	/** `const size = w * h`: what is known of `size` is of that product too. */
	private name_products(): void {
		for (const v of this.status.values) {
			if (!v.upper_bound_inclusive_exprs?.some((e) => e.includes(" * "))) continue;
			if (this.is_integer(v.name)) this.named(v.name);
		}
	}

	private facts_about(name: string): void {
		const node = string_to_node(name);
		const self: Linear = { terms: new Map([[name, 1]]), constant: 0 };
		const at_most = (n: number | undefined) => {
			if (n !== undefined && Math.abs(n) < EXACT) this.facts.push(add(self, constant(n), -1));
		};
		const at_least = (n: number | undefined) => {
			if (n !== undefined && Math.abs(n) < EXACT) this.facts.push(add(constant(n), self, -1));
		};
		at_most(highest(node, this.status));
		at_least(lowest(node, this.status));
		const interval = numeric_interval(node, this.status);
		at_most(interval && interval.upper - 1);
		at_least(interval?.lower);

		const root = this.status.values.findLast((v) => v.name === name.split(".")[0]);
		if (!root) return;
		const is_path = name.includes(".");
		// (The lists on a struct's own entry don't say which field they are about.)
		const path = is_path ? root.path_bounds?.get(name) : undefined;
		const lists: Lists = is_path
			? [path?.upper, path?.upper_inclusive, path?.lower, path?.lower_inclusive]
			: [
					root.upper_bound_exprs,
					root.upper_bound_inclusive_exprs,
					root.lower_bound_exprs,
					root.lower_bound_inclusive_exprs,
				];
		for (const [i, list] of lists.entries()) {
			for (const expr of list ?? []) {
				const bound = this.bound(expr);
				if (!bound) continue;
				const fact = i < 2 ? add(self, bound, -1) : add(bound, self, -1);
				if (i === 0 || i === 2) fact.constant += 1;
				this.facts.push(fact);
			}
		}
		if (is_path) {
			for (const term of tied_to(name, this.status)) {
				const text = expression_to_source(term);
				if (this.tied.has(text)) continue;
				this.tied.add(text);
				const { op, left_value, right_value } = term;
				const left = this.linear(left_value);
				const right = left && this.linear(right_value);
				if (!right) continue;
				const strict = constant(op === "<" || op === ">" ? 1 : 0);
				if (op[0] !== ">") this.facts.push(add(add(left, right, -1), strict, 1));
				if (op[0] !== "<") this.facts.push(add(add(right, left, -1), strict, 1));
			}
			return;
		}
		for (const same of equal_to(root)) {
			const bound = this.bound(same);
			if (bound) this.facts.push(add(self, bound, -1), add(bound, self, -1));
		}
	}

	private bound(expr: string): Linear | undefined {
		const node = parse_bound(expr);
		return node && this.linear(node);
	}

	/**
	 * What two products with a factor in common say of each other: with `y < h` and
	 * `w >= 0`, `y * w <= h * w - w`. And one of two numbers from zero up is too.
	 */
	private relate_products(): void {
		const { products } = this;
		if (products.length === this.related || this.depth >= MAX_DEPTH) return;
		this.related = products.length;
		const of = (name: string): Linear => ({ terms: new Map([[name, 1]]), constant: 0 });
		const inner = new Prover(this.status, MAX_DEPTH);
		inner.facts = this.facts.slice();
		const found: Linear[] = [];
		for (const p of products) {
			const signs = [p.a, p.b].map((n) => inner.compares(constant(0), "<=", of(n)));
			if (signs[0] && signs[1]) found.push(scale(of(p.name), -1));
			for (const q of products) {
				if (p === q) continue;
				for (const [i, shared] of [p.a, p.b].entries()) {
					if (!signs[i] || (shared !== q.a && shared !== q.b)) continue;
					const [x, y] = [i === 0 ? p.b : p.a, shared === q.a ? q.b : q.a];
					const less = add(of(p.name), of(q.name), -1);
					if (inner.compares(of(x), "<", of(y))) found.push(add(less, of(shared), 1));
					else if (inner.compares(of(x), "<=", of(y))) found.push(less);
				}
			}
		}
		this.facts.push(...found);
	}
}

type Lists = (string[] | undefined)[];

const COMPARISONS = new Set<string>(["<", "<=", ">", ">=", "=="]);
const ARITHMETIC = new Set<string>(["+", "-", "*", "/", "%"]);

/**
 * What the structs that the field at `path` is part of say of it and their other
 * fields: `r.hi >= r.lo` for `r.hi`, with `hi: hi >= lo`. Every write keeps these, so
 * they hold wherever the fields are read, but for two places: `#init`, which may
 * not have set both yet, and the proof that a call kept them.
 */
function tied_to(path: string, status: CheckStatus): OperationNode[] {
	const terms: OperationNode[] = [];
	const [root, ...names] = path.split(".");
	const func = status.current_function;
	if (status.owner_constraints_in_doubt || (root === "self" && func?.name === "#init")) return [];
	let type = status.values.findLast((v) => v.name === root)?.type;
	let owner: BaseNode = new ValueNode(0, root);
	for (const name of names) {
		if (!type?.name || type.is_nullable || type.is_array) break;
		const fields = find_struct(type, status)?.fields ?? [];
		const field = fields.find((f) => f.name === name);
		if (!field) break;
		const written = constraint_on_write(name, fields);
		for (const term of written ? terms_of(written) : []) {
			const { op, left_value, right_value } = term as OperationNode;
			if (term.node_type !== "op" || !COMPARISONS.has(op) || !left_value || !right_value) continue;
			const used = names_in(term);
			// (`hi >= 0` is known already, and a name that isn't a field may be hidden here.)
			if (used.size < 2 || ![...used].every((n) => fields.some((f) => f.name === n))) continue;
			const places = new Map<string, BaseNode>();
			for (const n of used) places.set(n, new AccessNode(0, owner, new AccessFieldNode(0, n)));
			terms.push(substitute_constraint(term, "out", places) as OperationNode);
		}
		owner = new AccessNode(0, owner, new AccessFieldNode(0, name));
		type = field.type;
	}
	return terms;
}

/** The variables or fields that `node` starts from: `xs` for `xs.length`. */
function names_in(node: BaseNode, found = new Set<string>()): Set<string> {
	if (node.node_type === "value") {
		const { value } = node as ValueNode;
		if (/^[A-Za-z_]/.test(value)) found.add(value);
	}
	for (const child of child_nodes(node)) names_in(child, found);
	return found;
}

/** What a variable was set to and still equals. */
function equal_to(value: StackValue): string[] {
	return [value.alias_of, value.defined_as].filter((e): e is string => !!e && e !== value.name);
}

/** Whether a name is a 64-bit signed integer, as a length is. */
function is_word(name: string, status: CheckStatus): boolean {
	const type = name.includes(".")
		? field_at_path(name, status)?.type
		: status.values.findLast((v) => v.name === name)?.type;
	const info = get_built_in_type(type?.name || "int");
	return info?.bits === 64 && info.signed;
}

function constant(n: number): Linear {
	return { terms: new Map(), constant: n };
}

function literal(sum: Linear): number | undefined {
	return sum.terms.size === 0 ? sum.constant : undefined;
}

/** The one name `sum` is, if it is one. */
function single(sum: Linear): string | undefined {
	if (sum.terms.size !== 1 || sum.constant !== 0) return undefined;
	for (const [name, n] of sum.terms) if (n === 1) return name;
	return undefined;
}

function add(a: Linear, b: Linear, times: number): Linear {
	const terms = new Map(a.terms);
	for (const [name, n] of b.terms) {
		const total = (terms.get(name) ?? 0) + n * times;
		if (total === 0) terms.delete(name);
		else terms.set(name, total);
	}
	return { terms, constant: a.constant + b.constant * times };
}

function scale(a: Linear, by: number): Linear {
	return add(constant(0), a, by);
}

function show(sum: Linear): string {
	const terms = [...sum.terms].sort(([a], [b]) => (a < b ? -1 : 1));
	return [...terms.map(([name, n]) => `${n} ${name}`), sum.constant].join(" + ");
}

/** Whether no integers make every one of `facts` at most zero. */
function contradicts(facts: Linear[]): boolean {
	let rows = tidy(facts);
	while (rows) {
		if (rows.some((r) => r.terms.size === 0 && r.constant > 0)) return true;
		const counts = new Map<string, { up: number; down: number }>();
		for (const row of rows) {
			for (const [name, n] of row.terms) {
				const count = counts.get(name) ?? { up: 0, down: 0 };
				if (n > 0) count.up++;
				else count.down++;
				counts.set(name, count);
			}
		}
		// The name whose removal adds the fewest rows.
		const [next] = [...counts].sort(([, a], [, b]) => a.up * a.down - b.up * b.down);
		if (!next) return false;
		const [name] = next;
		const kept = rows.filter((r) => !r.terms.has(name));
		const ups = rows.filter((r) => (r.terms.get(name) ?? 0) > 0);
		const downs = rows.filter((r) => (r.terms.get(name) ?? 0) < 0);
		if (kept.length + ups.length * downs.length > MAX_FACTS) return false;
		for (const u of ups) {
			for (const d of downs) {
				kept.push(add(scale(u, -d.terms.get(name)!), d, u.terms.get(name)!));
			}
		}
		rows = tidy(kept);
	}
	return false;
}

/**
 * Each row divided by what its terms share, rounding the constant up (they are
 * integers), and only the strongest of those with the same terms. Undefined once
 * the numbers are too big to be exact.
 */
function tidy(rows: Linear[]): Linear[] | undefined {
	const strongest = new Map<string, Linear>();
	for (const row of rows) {
		const sizes = [...row.terms.values()].map((n) => Math.abs(n));
		if ([...sizes, Math.abs(row.constant)].some((n) => !(n < EXACT))) return undefined;
		const shared = sizes.reduce(gcd, 0) || 1;
		const terms = new Map([...row.terms].map(([name, n]) => [name, n / shared]));
		const out = { terms, constant: Math.ceil(row.constant / shared) };
		const key = show({ terms, constant: 0 });
		const other = strongest.get(key);
		if (!other || other.constant < out.constant) strongest.set(key, out);
	}
	return [...strongest.values()];
}

function gcd(a: number, b: number): number {
	return b === 0 ? a : gcd(b, a % b);
}

function ungroup(node: BaseNode): BaseNode {
	while (node.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
	return node;
}

/** The variables and paths an arithmetic expression reads. */
function leaf_names(node: BaseNode, status: CheckStatus): string[] {
	node = ungroup(node);
	if (node.node_type === "op") {
		const { left_value, right_value } = node as OperationNode;
		return [...leaf_names(left_value, status), ...leaf_names(right_value, status)];
	}
	const name = expr_to_string(node, status);
	return name && /^[A-Za-z_]/.test(name) ? [name] : [];
}
