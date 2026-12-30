import type { Arg, Cond, Expr, Func, Stmt, Unit } from "./ast";
import { print_cond, print_expr } from "./ast";

/** A fact the checker accepted that this run shows to be false. */
export interface Violation {
	what: string;
}

export interface Input {
	xs: bigint[];
	ys: bigint[];
	ints: bigint[];
}

export type Outcome =
	| { k: "ok"; value: bigint; reads: number }
	| { k: "violation"; violation: Violation }
	/** The program would stop or run too long: this input shows nothing. */
	| { k: "skipped" };

class Break extends Error {}
class Continue extends Error {}
class Return extends Error {
	constructor(readonly value: bigint) {
		super();
	}
}
class Skipped extends Error {}
class Violated extends Error {
	constructor(readonly violation: Violation) {
		super();
	}
}

const MAX_STEPS = 3000;
/** Nomen's `int` arithmetic wraps at 64 bits. */
const wrap = (v: bigint): bigint => BigInt.asIntN(64, v);

type Value = bigint | bigint[] | { i: bigint; j: bigint } | { xs: bigint[]; pos: bigint };

export function run_unit(unit: Unit, input: Input): Outcome {
	let steps = 0;
	let reads = 0;
	const globals = new Map<string, Value>();
	for (const g of unit.ints) globals.set(g, 0n);
	for (const g of unit.lists) globals.set(g, []);
	const funcs = new Map(unit.helpers.map((f) => [f.name, f]));

	const call = (f: Func, args: Value[]): bigint => {
		const env = new Map<string, Value>(f.params.map((p, i) => [p.name, args[i]]));
		for (const p of f.params) {
			if (p.constraint && !cond(p.constraint, env)) {
				throw new Violated({ what: `${f.name} called with ${print_cond(p.constraint)} false` });
			}
		}
		let result = 0n;
		try {
			block(f.body, env);
		} catch (e) {
			if (!(e instanceof Return)) throw e;
			result = e.value;
		}
		const promise = f.result?.constraint;
		if (promise && !cond(promise, new Map([...env, ["out", result]]))) {
			throw new Violated({ what: `${f.name} returned ${result}, breaking ${print_cond(promise)}` });
		}
		return result;
	};

	const lookup = (name: string, env: Map<string, Value>): Value => {
		// (A `deep` struct's two ints are in its field `p`.)
		name = name.replace(".p.", ".");
		const dot = name.indexOf(".");
		if (dot > 0) {
			const object = lookup(name.slice(0, dot), env) as unknown as Record<string, Value>;
			return object[name.slice(dot + 1)];
		}
		const value = env.get(name) ?? globals.get(name);
		if (value === undefined) throw new Error(`the generator used an unknown name: ${name}`);
		return value;
	};
	const list = (name: string, env: Map<string, Value>) => lookup(name, env) as bigint[];

	const expr = (e: Expr, env: Map<string, Value>): bigint => {
		switch (e.k) {
			case "int":
				return e.v;
			case "var":
				return lookup(e.name, env) as bigint;
			case "len":
				return BigInt(list(e.list, env).length);
			case "at": {
				const i = expr(e.index, env);
				const items = list(e.list, env);
				reads++;
				if (i < 0n || i >= BigInt(items.length)) {
					const what = `${print_expr(e)} reads index ${i} of a list of ${items.length}`;
					throw new Violated({ what });
				}
				return items[Number(i)];
			}
			case "call":
				return call(
					funcs.get(e.func)!,
					e.args.map((a) => arg(a, env)),
				);
			case "bin": {
				const a = expr(e.a, env);
				const b = expr(e.b, env);
				switch (e.op) {
					case "+":
						return wrap(a + b);
					case "-":
						return wrap(a - b);
					case "*":
						return wrap(a * b);
					case "/":
						return wrap(a / b);
					case "%":
						if (b === 0n) throw new Violated({ what: `${print_expr(e)} divides by 0` });
						return a % b;
					case "&":
						return a & b;
					case ">>":
						return a >> b;
				}
			}
		}
	};
	const arg = (a: Arg, env: Map<string, Value>): Value =>
		a.k === "list" ? list(a.name, env) : expr(a, env);

	const cond = (c: Cond, env: Map<string, Value>): boolean => {
		switch (c.k) {
			case "and":
				return cond(c.a, env) && cond(c.b, env);
			case "or":
				return cond(c.a, env) || cond(c.b, env);
			case "not":
				return !cond(c.a, env);
			case "cmp": {
				const a = expr(c.a, env);
				const b = expr(c.b, env);
				switch (c.op) {
					case "<":
						return a < b;
					case "<=":
						return a <= b;
					case ">":
						return a > b;
					case ">=":
						return a >= b;
					case "==":
						return a === b;
					case "!=":
						return a !== b;
				}
			}
		}
	};

	const assign = (name: string, value: bigint, env: Map<string, Value>): void => {
		name = name.replace(".p.", ".");
		const dot = name.indexOf(".");
		if (dot > 0) {
			const object = lookup(name.slice(0, dot), env) as unknown as Record<string, Value>;
			object[name.slice(dot + 1)] = value;
		} else if (env.has(name)) env.set(name, value);
		else globals.set(name, value);
	};

	const loop = (body: Stmt[], env: Map<string, Value>): boolean => {
		try {
			block(body, env);
		} catch (e) {
			if (e instanceof Break) return false;
			if (!(e instanceof Continue)) throw e;
		}
		return true;
	};

	const block = (body: Stmt[], env: Map<string, Value>): void => {
		for (const s of body) {
			statement(s, env);
			check_cursors(env);
		}
	};

	/** Every statement has to leave a cursor's constraint true. */
	const check_cursors = (env: Map<string, Value>): void => {
		for (const [name, value] of env) {
			if (typeof value !== "object" || !("pos" in value)) continue;
			const { pos, xs } = value;
			if (pos >= 0n && pos <= BigInt(xs.length)) continue;
			throw new Violated({ what: `${name}.pos is ${pos} for a list of ${xs.length}` });
		}
	};

	const statement = (s: Stmt, env: Map<string, Value>): void => {
		if (++steps > MAX_STEPS) throw new Skipped();
		switch (s.k) {
			case "var":
				env.set(s.name, expr(s.value, env));
				return;
			case "new": {
				const [i, j] = s.fields.map((f) => expr(f, env));
				env.set(s.name, s.tied && !(i >= 0n && j >= i) ? { i: 0n, j: 0n } : { i, j });
				return;
			}
			case "cursor": {
				const at = expr(s.at, env);
				const xs = Array.from({ length: s.count }, (_, i) => BigInt(i));
				env.set(s.name, { xs, pos: at >= 0n && at <= BigInt(s.count) ? at : 0n });
				return;
			}
			case "touch":
				assign(`${s.name}.j`, expr(s.value, env), env);
				return;
			case "set": {
				const value = expr(s.value, env);
				const old = s.op === "=" ? 0n : (lookup(s.name, env) as bigint);
				assign(s.name, s.op === "-=" ? wrap(old - value) : wrap(old + value), env);
				return;
			}
			case "if":
				if (cond(s.cond, env)) block(s.body, env);
				else if (s.else) block(s.else, env);
				return;
			case "while":
				while (cond(s.cond, env)) {
					if (++steps > MAX_STEPS) throw new Skipped();
					if (!loop(s.body, env)) break;
				}
				return;
			case "for": {
				const to = expr(s.to, env);
				for (let i = expr(s.from, env); i < to; i++) {
					if (++steps > MAX_STEPS) throw new Skipped();
					env.set(s.name, i);
					if (!loop(s.body, env)) break;
				}
				return;
			}
			case "push":
				list(s.list, env).push(expr(s.value, env));
				return;
			case "pop":
				// `pop` on an empty list panics, by design.
				if (list(s.list, env).length === 0) throw new Skipped();
				list(s.list, env).pop();
				return;
			case "clear":
				list(s.list, env).length = 0;
				return;
			case "do":
				expr(s.call, env);
				return;
			case "break":
				throw new Break();
			case "continue":
				throw new Continue();
			case "return":
				throw new Return(expr(s.value, env));
		}
	};

	try {
		const args: Value[] = [[...input.xs], [...input.ys], ...input.ints];
		return { k: "ok", value: call(unit.main, args), reads };
	} catch (e) {
		if (e instanceof Violated) return { k: "violation", violation: e.violation };
		if (e instanceof Skipped) return { k: "skipped" };
		throw e;
	}
}
