import type { Arg, Cond, Expr, Func, Param, Stmt, Unit } from "./ast";
import type { Input } from "./interpret";

/**
 * Random functions built around one idea: guard an index, perhaps change
 * something the guard relied on, then read. The guards are usually almost
 * right, since a proof that is nearly valid is where a prover goes wrong.
 * Nothing here masks or repairs an index: most functions are rejected, and
 * the ones the checker accepts are what the fuzzer runs.
 */
const PARAMS = ["a", "b", "c"];

/** mulberry32: small, fast, seedable. */
export function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Cmp = Cond & { k: "cmp" };

const num = (v: number): Expr => ({ k: "int", v: BigInt(v) });
const ref = (name: string): Expr => ({ k: "var", name });
const len = (list: string): Expr => ({ k: "len", list });
const bin = (op: (Expr & { k: "bin" })["op"], a: Expr, b: Expr): Expr => ({ k: "bin", op, a, b });
const cmp = (op: Cmp["op"], a: Expr, b: Expr): Cmp => ({ k: "cmp", op, a, b });
const both = (a: Cond, b: Cond): Cond => ({ k: "and", a, b });

const FLIP = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==", "!=": "!=" } as const;
const NEGATE = { "<": ">=", "<=": ">", ">": "<=", ">=": "<", "==": "!=", "!=": "==" } as const;

interface Scope {
	/** Names of `int` places, assignable or not. */
	ints: string[];
	mutable: string[];
	lists: string[];
	/** Lists this function may change. */
	changeable: string[];
	in_loop: boolean;
	/** Structs with a constrained field and a `touch` method. */
	low?: string[];
}

export function generate_unit(seed: number, id: number): Unit {
	const rand = rng(seed);
	const int = (n: number): number => Math.floor(rand() * n);
	const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)];
	const chance = (p: number): boolean => rand() < p;
	let counter = 0;
	const fresh = (prefix: string): string => `${prefix}${counter++}`;

	const unit: Unit = { id, ints: [], lists: [], helpers: [], main: undefined as never };
	const with_globals = chance(0.25);
	if (with_globals) {
		unit.ints.push(`g_${id}`);
		if (chance(0.5)) unit.lists.push(`gl_${id}`);
	}
	/** Helpers by what a call to them does. */
	const changers: string[] = [];
	const global_setters: string[] = [];
	const readers: string[] = [];
	const finders: { name: string; needs_items: boolean }[] = [];
	/** Take a list, an index and one more value; and change a list, giving a value. */
	const late_readers: string[] = [];
	const takers: string[] = [];
	/** Take two lists whose lengths their contract compares. */
	const pairs: string[] = [];

	const small = (): number => pick([0, 1, 1, 1, 2, 2, 3, 5]);

	/** A value that might be an index. */
	const index = (s: Scope, depth = 2): Expr => {
		const v = () => ref(pick(s.ints));
		if (depth === 0) return v();
		switch (int(18)) {
			case 0:
			case 1:
			case 2:
			case 3:
				return v();
			case 4:
			case 5:
				return bin("+", v(), num(1 + small()));
			case 6:
			case 7:
				return bin("-", v(), num(1 + small()));
			case 8:
				return bin("-", chance(0.5) ? num(small()) : len(pick(s.lists)), v());
			case 9:
				return bin(pick(["+", "-"]), v(), v());
			case 10:
				return bin("/", index(s, depth - 1), num(pick([2, 3])));
			case 11:
				return bin("%", index(s, depth - 1), chance(0.15) ? len(pick(s.lists)) : num(3));
			case 12:
				return bin(pick(["&", ">>"]), v(), num(1 + small()));
			case 13:
				return bin("*", v(), num(pick([2, 3, -1])));
			case 14:
				return bin("-", len(pick(s.lists)), num(1 + small()));
			default:
				return v();
		}
	};

	/** `a op b` written one of several equal ways. */
	const spelled = (c: Cmp): Cond => {
		if (chance(0.2)) return cmp(FLIP[c.op], c.b, c.a);
		if (chance(0.12)) return { k: "not", a: cmp(NEGATE[c.op], c.a, c.b) };
		return c;
	};

	/** A guard for reading `list` at `e`; usually right, sometimes not quite. */
	const lower = (e: Expr): Cmp => {
		if (e.k === "bin" && e.op === "-" && e.b.k === "int" && chance(0.7)) {
			return cmp(">=", e.a, chance(0.85) ? e.b : num(Number(e.b.v) - 1));
		}
		if (e.k === "bin" && e.op === "-" && chance(0.7)) return cmp(">=", e.a, e.b);
		if (e.k === "bin" && e.a.k === "var" && chance(0.6)) return cmp(">=", e.a, num(0));
		return chance(0.8) ? cmp(">=", e, num(0)) : cmp(">", e, num(chance(0.8) ? -1 : -2));
	};
	const upper = (e: Expr, list: string): Cmp => {
		const n = len(list);
		if (e.k === "bin" && e.op === "+" && e.b.k === "int" && chance(0.6)) {
			return cmp("<", e.a, bin("-", n, chance(0.85) ? e.b : num(Number(e.b.v) - 1)));
		}
		if (e.k === "bin" && e.a.k === "var" && chance(0.4)) return cmp("<", e.a, n);
		if (chance(0.15)) return cmp("<=", e, chance(0.7) ? bin("-", n, num(1)) : n);
		return cmp("<", e, n);
	};
	const guard = (e: Expr, list: string, s: Scope): Cond => {
		const parts: Cond[] = [];
		// The operands the wrong way round: a guard on `i - 5` for `5 - i`.
		if (e.k === "bin" && e.op === "-" && chance(0.15)) e = bin("-", e.b, e.a);
		if (chance(0.92)) parts.push(spelled(lower(e)));
		// Sometimes the bound comes from another list, or another name.
		const bound = chance(0.92) ? list : pick(s.lists);
		if (chance(0.1)) {
			// `i <= n && i != n`, nearly always about the same list.
			const end = chance(0.9) ? bound : pick(s.lists);
			parts.push(cmp("<=", e, len(bound)), cmp("!=", e, len(end)));
		} else if (chance(0.94)) parts.push(spelled(upper(e, bound)));
		if (chance(0.15)) parts.push(any_cond(s));
		if (parts.length === 0) return any_cond(s);
		if (chance(0.3)) parts.reverse();
		return parts.reduce((x, y) => (chance(0.96) ? both(x, y) : { k: "or", a: x, b: y }));
	};
	const any_cond = (s: Scope): Cond => {
		if (s.lists.length > 1 && chance(0.4)) {
			return cmp(pick(["==", "<=", ">=", "<"]), len(s.lists[0]), len(s.lists[1]));
		}
		const b = chance(0.5) ? num(small()) : chance(0.5) ? ref(pick(s.ints)) : len(pick(s.lists));
		return cmp(pick(["<", "<=", ">", ">=", "==", "!="]), index(s, 1), b);
	};
	const negated = (c: Cond): Cond => {
		if (c.k === "cmp") return { ...c, op: NEGATE[c.op] };
		if (c.k === "not") return c.a;
		return { k: c.k === "and" ? "or" : "and", a: negated(c.a), b: negated(c.b) };
	};

	/** Read `list` at `e`, directly or through a helper with a constraint. */
	const read = (list: string, e: Expr): Expr => {
		const reader = readers.length && chance(0.25) ? pick(readers) : undefined;
		if (!reader) return { k: "at", list, index: e };
		return { k: "call", func: reader, args: [{ k: "list", name: list, ref: false }, e] };
	};
	const add_read = (list: string, e: Expr): Stmt => ({
		k: "set",
		name: "acc",
		op: "+=",
		value: read(list, e),
	});

	/** Something that may invalidate what is known. */
	const change = (s: Scope): Stmt[] => {
		const options: (() => Stmt)[] = [];
		if (s.mutable.length) {
			options.push(
				() => ({ k: "set", name: pick(s.mutable), op: pick(["+=", "-="]), value: num(small()) }),
				() => ({ k: "set", name: pick(s.mutable), op: "=", value: index(s, 1) }),
			);
		}
		if (s.low?.length) {
			options.push(() => ({ k: "touch", name: pick(s.low!), value: index(s, 1) }));
		}
		if (s.changeable.length) {
			options.push(
				() => ({ k: "pop", list: pick(s.changeable) }),
				() => ({ k: "push", list: pick(s.changeable), value: num(1) }),
				() => ({ k: "clear", list: pick(s.changeable) }),
			);
			if (changers.length) {
				options.push(() => ({
					k: "do",
					call: {
						k: "call",
						func: pick(changers),
						args: [{ k: "list", name: pick(s.changeable), ref: true }],
					},
				}));
			}
		}
		if (global_setters.length) {
			options.push(() => ({
				k: "do",
				call: { k: "call", func: pick(global_setters), args: [index(s, 1)] },
			}));
		}
		if (!options.length) return [];
		const stmt = pick(options)();
		// A change on one path only: the join must forget the fact.
		if (chance(0.3)) return [{ k: "if", cond: any_cond(s), body: [stmt] }];
		return [stmt];
	};

	const maybe_change = (s: Scope, p: number): Stmt[] => (chance(p) ? change(s) : []);

	/** Mostly `right`, and otherwise something close to it. */
	const nearly = <T>(right: T, ...wrong: T[]): T => (chance(0.88) ? right : pick(wrong));

	/** Halve the part of `list` between two indexes. */
	const search = (s: Scope): Stmt[] => {
		const list = pick(s.lists);
		const [lo, hi, mid] = [fresh("lo"), fresh("hi"), fresh("mid")];
		const closed = chance(0.4);
		const names = [lo, hi, mid];
		const inner = {
			...s,
			ints: [...s.ints, ...names],
			mutable: [...s.mutable, ...names],
			in_loop: true,
		};
		const half = bin("/", bin("-", ref(hi), ref(lo)), num(nearly(2, 1, 3)));
		const last = bin("-", len(list), num(1));
		return [
			{ k: "var", name: lo, value: nearly(num(0), num(1), num(-1), ref("a")) },
			{ k: "var", name: hi, value: closed ? nearly(last, len(list)) : nearly(len(list), ref("b")) },
			{
				k: "while",
				cond: cmp(nearly(closed ? "<=" : "<", closed ? "<" : "<="), ref(lo), ref(hi)),
				body: [
					{ k: "var", name: mid, value: bin("+", ref(lo), half) },
					...maybe_change(inner, 0.15),
					add_read(list, nearly(ref(mid), bin("+", ref(mid), num(1)), ref(hi))),
					{
						k: "if",
						cond: any_cond(inner),
						body: [
							{ k: "set", name: lo, op: "=", value: nearly(bin("+", ref(mid), num(1)), ref(mid)) },
						],
						else: [
							{
								k: "set",
								name: hi,
								op: "=",
								value: closed
									? nearly(bin("-", ref(mid), num(1)), ref(mid))
									: nearly(ref(mid), bin("+", ref(mid), num(1))),
							},
						],
					},
				],
			},
		];
	};

	/** Read backwards, from a count or from the last index; sometimes from both ends. */
	const countdown = (s: Scope): Stmt[] => {
		const list = pick(s.lists);
		const [n, i] = [fresh("n"), fresh("i")];
		const inner = {
			...s,
			ints: [...s.ints, n, i],
			mutable: [...s.mutable, n, i],
			in_loop: true,
		};
		const from_last = chance(0.4);
		const start = from_last ? bin("-", len(list), num(nearly(1, 0))) : len(list);
		const both_ends = chance(0.35);
		const go = both_ends
			? cmp(nearly("<", "<=", "!="), ref(i), ref(n))
			: cmp(from_last ? nearly(">=", "!=") : nearly(">", ">="), ref(n), num(0));
		const at = from_last ? ref(n) : bin("-", ref(n), num(nearly(1, 0, 2)));
		return [
			{ k: "var", name: n, value: start },
			{ k: "var", name: i, value: num(nearly(0, 1, -1)) },
			{
				k: "while",
				cond: go,
				body: [
					...maybe_change(inner, 0.2),
					add_read(chance(0.93) ? list : pick(s.lists), at),
					...(both_ends ? [add_read(list, ref(i))] : []),
					{ k: "set", name: i, op: "+=", value: num(1) },
					{ k: "set", name: n, op: nearly("-=", "+="), value: num(1) },
				],
			},
		];
	};

	/** Remember an index from a loop, and read at it inside or afterwards. */
	const remembered = (s: Scope): Stmt[] => {
		const list = pick(s.lists);
		const [found, i] = [fresh("found"), fresh("i")];
		const kept = { ...s, ints: [...s.ints, found], mutable: [...s.mutable, found] };
		const inner = { ...kept, ints: [...kept.ints, i], in_loop: true };
		const store = (value: Expr): Stmt => ({
			k: "if",
			cond: any_cond(inner),
			body: [
				{ k: "set", name: found, op: "=", value },
				...(chance(0.25) ? [...maybe_change(inner, 0.3), { k: "break" } as Stmt] : []),
			],
		});
		const read_back: Stmt = {
			k: "if",
			cond: cmp(">=", ref(found), num(nearly(0, -1))),
			body: [add_read(chance(0.93) ? list : pick(s.lists), ref(found))],
		};
		return [
			{ k: "var", name: found, value: nearly(num(-1), num(0), ref(pick(s.ints))) },
			{
				k: "for",
				name: i,
				from: num(0),
				to: nearly(len(list), len(pick(s.lists))),
				body: [
					store(nearly(ref(i), bin("+", ref(i), num(1)))),
					...(chance(0.2) ? [store(index(inner, 1))] : []),
					...(chance(0.3) ? [read_back] : []),
					...maybe_change(inner, 0.15),
				],
			},
			...maybe_change(kept, 0.15),
			read_back,
		];
	};

	/** `ys.at(y * w + x)`, where a list's length is, or may be, `w * h`. */
	const grid = (s: Scope): Stmt[] => {
		const list = pick(s.lists);
		const [w, h] = [ref("a"), ref("b")];
		const [x, y] = [ref(pick(s.ints)), ref(pick(s.ints))];
		const at = bin("+", nearly(bin("*", y, w), bin("*", y, h)), nearly(x, y));
		const limits = [w, h]
			.filter(() => chance(0.9))
			.map((side) => cmp("<=", side, num(pick([4, 10000, 2 ** 31]))));
		const inside = [cmp(">=", x, num(0)), cmp(">=", y, num(0))].filter(() => chance(0.94));
		const below = [cmp(nearly("<", "<="), x, w), cmp(nearly("<", "<="), y, h)];
		const size = bin("*", w, h);
		const fits = chance(0.7)
			? cmp(nearly("==", "<="), len(list), size)
			: cmp(nearly("<=", ">="), size, len(list));
		const guards: Cond[] = [...limits, ...inside, ...below, fits];
		return [
			{ k: "if", cond: guards.reduce(both), body: [...maybe_change(s, 0.2), add_read(list, at)] },
		];
	};

	/** Go round a list with `i = (i + 1) % xs.length`. */
	const wrapped = (s: Scope): Stmt[] => {
		const list = pick(s.lists);
		const [w, i] = [fresh("w"), fresh("i")];
		const kept = { ...s, ints: [...s.ints, w], mutable: [...s.mutable, w] };
		const inner = { ...kept, ints: [...kept.ints, i], in_loop: true };
		const next = bin(nearly("+", "-"), ref(w), num(nearly(1, 2, 3)));
		const step: Stmt = {
			k: "set",
			name: w,
			op: "=",
			value: bin("%", next, nearly(len(list), len(pick(s.lists)), num(3))),
		};
		const at = add_read(chance(0.93) ? list : pick(s.lists), ref(w));
		const body = chance(0.7) ? [at, step] : [step, at];
		return [
			{ k: "var", name: w, value: nearly(num(0), num(1), ref(pick(s.ints))) },
			{
				k: "if",
				cond: cmp(nearly(">", ">=", "!="), len(list), num(0)),
				body: [
					{
						k: "for",
						name: i,
						from: num(0),
						to: num(7),
						body: [...body, ...maybe_change(inner, 0.2)],
					},
					...maybe_change(kept, 0.15),
					...(chance(0.4) ? [at] : []),
				],
			},
		];
	};

	/** Count up to a limit, perhaps stopping early, and use the count afterwards. */
	const counted = (s: Scope): Stmt[] => {
		const list = pick(s.lists);
		const n = fresh("n");
		const kept = { ...s, ints: [...s.ints, n], mutable: [...s.mutable, n] };
		const inner = { ...kept, in_loop: true };
		const go = cmp(
			nearly("<", "<=", "!="),
			ref(n),
			nearly(len(list), len(pick(s.lists)), ref("a")),
		);
		const stop: Stmt = { k: "if", cond: any_cond(inner), body: [{ k: "break" }] };
		return [
			{ k: "var", name: n, value: nearly(num(0), num(1), ref(pick(s.ints))) },
			{
				k: "while",
				cond: chance(0.5) ? go : both(go, any_cond(inner)),
				body: [
					...(chance(0.4) ? [stop] : []),
					...maybe_change(inner, 0.15),
					{ k: "set", name: n, op: "+=", value: num(nearly(1, 2)) },
				],
			},
			...maybe_change(kept, 0.15),
			{
				k: "if",
				cond: cmp(nearly(">", ">="), ref(n), num(0)),
				body: [add_read(list, nearly(bin("-", ref(n), num(1)), ref(n)))],
			},
		];
	};

	/** Guard and read, in one of the shapes the checker reasons about. */
	const probe = (s: Scope, depth: number): Stmt[] => {
		if (depth > 0 && chance(0.35)) {
			return pick([search, countdown, grid, remembered, wrapped, counted])(s);
		}
		const list = pick(s.lists);
		const e = index(s);
		const c = guard(e, list, s);
		if (late_readers.length && s.changeable.length && chance(0.25)) {
			// The last argument runs after the index is proved.
			const changed = chance(0.6) && s.changeable.includes(list) ? list : pick(s.changeable);
			const last: Expr = {
				k: "call",
				func: pick(takers),
				args: [{ k: "list", name: changed, ref: true }],
			};
			const args: Arg[] = [{ k: "list", name: list, ref: false }, e, last];
			const value: Expr = { k: "call", func: pick(late_readers), args };
			return [{ k: "if", cond: c, body: [{ k: "set", name: "acc", op: "+=", value }] }];
		}
		const use_pair = depth > 0 && pairs.length > 0 && chance(0.35);
		switch (use_pair ? 9 : int(depth > 0 ? 9 : 4)) {
			case 0:
			case 1:
				return [{ k: "if", cond: c, body: [...maybe_change(s, 0.25), add_read(list, e)] }];
			case 2: {
				// Leave early when the guard fails, then read after the `if`.
				const exit: Stmt = s.in_loop
					? { k: pick(["break", "continue"]) }
					: { k: "return", value: ref("acc") };
				return [
					{ k: "if", cond: negated(c), body: [exit] },
					...maybe_change(s, 0.25),
					add_read(list, e),
				];
			}
			case 3: {
				// Clamp a copy, one side at a time.
				const v = fresh("v");
				const top = bin("-", len(list), num(chance(0.85) ? 1 : 0));
				const clamps: Stmt[] = [
					{
						k: "if",
						cond: cmp("<", ref(v), num(0)),
						body: [{ k: "set", name: v, op: "=", value: num(0) }],
					},
					{
						k: "if",
						cond: cmp(">", ref(v), top),
						body: [{ k: "set", name: v, op: "=", value: top }],
					},
				];
				if (chance(0.5)) clamps.reverse();
				const inner = { ...s, ints: [...s.ints, v], mutable: [...s.mutable, v] };
				return [
					{ k: "var", name: v, value: e },
					{
						k: "if",
						cond: cmp(">", len(list), num(chance(0.85) ? 0 : -1)),
						body: [...clamps, ...maybe_change(inner, 0.2), add_read(list, ref(v))],
					},
				];
			}
			case 4:
			case 5: {
				// A counted loop whose range is, or nearly is, the list's.
				const i = fresh("i");
				const from = chance(0.6) ? num(small()) : ref(pick(s.ints));
				const to = chance(0.7)
					? chance(0.6)
						? len(list)
						: bin(pick(["-", "+"]), len(list), num(small()))
					: ref(pick(s.ints));
				const inner = { ...s, ints: [...s.ints, i], in_loop: true };
				const at = chance(0.6)
					? ref(i)
					: chance(0.6)
						? bin(pick(["+", "-"]), ref(i), num(1 + int(2)))
						: bin("-", bin("-", len(list), num(1)), ref(i));
				const needs_guard = chance(0.4);
				const body: Stmt[] = needs_guard
					? probe(inner, 0)
					: [...maybe_change(inner, 0.2), add_read(list, at), ...maybe_change(inner, 0.2)];
				return [{ k: "for", name: i, from, to, body }];
			}
			case 6:
			case 7: {
				// A counter stepped by hand, up or down.
				const w = fresh("w");
				const down = chance(0.45);
				const inner = { ...s, ints: [...s.ints, w], mutable: [...s.mutable, w], in_loop: true };
				const step: Stmt = {
					k: "set",
					name: w,
					op: down ? "-=" : "+=",
					value: num(chance(0.8) ? 1 : 2),
				};
				const start = down
					? chance(0.7)
						? bin("-", len(list), num(int(2)))
						: ref(pick(s.ints))
					: chance(0.8)
						? num(small())
						: ref(pick(s.ints));
				const go = down
					? cmp(pick([">=", ">", ">"]), ref(w), num(chance(0.8) ? 0 : 1))
					: cmp(pick(["<", "<", "<", "<=", "!="]), ref(w), len(list));
				const middle = [
					...maybe_change(inner, 0.2),
					...(chance(0.3)
						? probe(inner, 0)
						: [add_read(list, chance(0.75) ? ref(w) : index(inner, 1))]),
				];
				const body = chance(0.65) ? [...middle, step] : [step, ...middle];
				return [
					{ k: "var", name: w, value: start },
					{ k: "while", cond: chance(0.8) ? go : both(go, any_cond(inner)), body },
				];
			}
			case 9: {
				const other = pick(s.lists);
				if (chance(0.4)) {
					// A guard on one list, for a read of the other.
					const read = [...maybe_change(s, 0.3), add_read(other, e)];
					const inner: Stmt = { k: "if", cond: guard(e, list, s), body: read };
					const same = cmp(chance(0.9) ? "==" : "<=", len(other), len(list));
					return [{ k: "if", cond: same, body: [...maybe_change(s, 0.15), inner] }];
				}
				// Two lists whose lengths the callee compares.
				const lists = chance(0.5) ? [list, other] : [other, list];
				const args: Arg[] = lists.map((name) => ({ k: "list", name, ref: false }));
				const value: Expr = { k: "call", func: pick(pairs), args: [...args, ref(pick(s.ints))] };
				const use: Stmt[] = [...maybe_change(s, 0.25), { k: "set", name: "acc", op: "+=", value }];
				if (chance(0.1)) return use;
				const [x, y] = chance(0.9) ? lists : [pick(s.lists), pick(s.lists)];
				return [
					{
						k: "if",
						cond: cmp(chance(0.9) ? "==" : pick(["<=", ">="]), len(x), len(y)),
						body: use,
					},
				];
			}
			default: {
				// A result the checker trusts because the helper promised it.
				if (!finders.length) return probe(s, 0);
				const finder = pick(finders);
				const v = fresh("v");
				const args: Arg[] = [{ k: "list", name: list, ref: false }, ref(pick(s.ints))];
				const inner = { ...s, ints: [...s.ints, v], mutable: [...s.mutable, v] };
				const use: Stmt[] = [
					{ k: "var", name: v, value: { k: "call", func: finder.name, args } },
					...maybe_change(inner, 0.25),
					add_read(chance(0.9) ? list : pick(s.lists), ref(v)),
				];
				if (!finder.needs_items && chance(0.5)) return use;
				return [{ k: "if", cond: cmp(">", len(list), num(chance(0.9) ? 0 : -1)), body: use }];
			}
		}
	};

	// ---------- helpers ----------
	if (chance(0.35)) {
		const name = `change_${id}`;
		const body: Stmt[] = [
			pick<Stmt>([
				{ k: "pop", list: "zs" },
				{ k: "clear", list: "zs" },
				{ k: "push", list: "zs", value: num(1) },
			]),
		];
		unit.helpers.push({ name, params: [{ name: "zs", type: "ref list" }], body });
		changers.push(name);
	}
	if (with_globals) {
		const name = `store_${id}`;
		const body: Stmt[] = [{ k: "set", name: unit.ints[0], op: "=", value: ref("v") }];
		if (unit.lists.length && chance(0.4)) body.push({ k: "clear", list: unit.lists[0] });
		unit.helpers.push({ name, params: [{ name: "v", type: "int" }], body });
		global_setters.push(name);
	}
	const zs: Param = { name: "zs", type: "list" };
	const p: Param = { name: "p", type: "int" };
	const in_range = (e: Expr): Cond => both(cmp(">=", e, num(0)), cmp("<", e, len("zs")));
	if (chance(0.35)) {
		const name = `get_${id}`;
		const off = chance(0.7) ? 0 : 1;
		const constraint = off
			? both(cmp(">=", ref("p"), num(chance(0.7) ? 1 : 0)), cmp("<=", ref("p"), len("zs")))
			: in_range(ref("p"));
		const at = off ? bin("-", ref("p"), num(1)) : ref("p");
		unit.helpers.push({
			name,
			params: [zs, { ...p, constraint }],
			result: {},
			body: [{ k: "return", value: { k: "at", list: "zs", index: at } }],
		});
		readers.push(name);
	}
	if (chance(0.35)) {
		const name = `take_${id}`;
		const change = pick<Stmt>([
			{ k: "pop", list: "zs" },
			{ k: "clear", list: "zs" },
			{ k: "push", list: "zs", value: num(1) },
		]);
		unit.helpers.push({
			name,
			params: [{ name: "zs", type: "ref list" }],
			result: {},
			body: [change, { k: "return", value: num(0) }],
		});
		takers.push(name);
		const reader = `late_${id}`;
		unit.helpers.push({
			name: reader,
			params: [zs, { ...p, constraint: in_range(ref("p")) }, { name: "last", type: "int" }],
			result: {},
			body: [{ k: "return", value: { k: "at", list: "zs", index: ref("p") } }],
		});
		late_readers.push(reader);
	}
	if (chance(0.35)) {
		// A bound on one list's length read from the other's.
		const name = `pair_${id}`;
		const [from, to] = chance(0.5) ? ["ps", "qs"] : ["qs", "ps"];
		const grows = chance(0.15);
		const s: Scope = {
			ints: ["p"],
			mutable: [],
			lists: ["ps", "qs"],
			changeable: [],
			in_loop: false,
		};
		const e = index(s, 1);
		unit.helpers.push({
			name,
			params: [
				{ name: "ps", type: "list" },
				{
					name: "qs",
					type: "list",
					constraint: cmp(grows ? ">=" : "==", len("qs"), len("ps")),
				},
				p,
			],
			result: {},
			body: [
				{
					k: "if",
					cond: guard(e, from, s),
					body: [{ k: "return", value: { k: "at", list: to, index: e } }],
				},
				{ k: "return", value: num(0) },
			],
		});
		pairs.push(name);
	}
	if (chance(0.35)) {
		const name = `find_${id}`;
		const needs_items = chance(0.7);
		const s: Scope = { ints: ["p"], mutable: [], lists: ["zs"], changeable: [], in_loop: false };
		const e = index(s, 1);
		const fallback = chance(0.7) ? num(0) : bin("-", len("zs"), num(1));
		const helper: Func = {
			name,
			params: [needs_items ? { ...zs, constraint: cmp(">", len("zs"), num(0)) } : zs, p],
			result: {
				constraint: chance(0.9)
					? in_range(ref("out"))
					: both(cmp(">=", ref("out"), num(0)), cmp("<=", ref("out"), len("zs"))),
			},
			body: [
				{ k: "if", cond: guard(e, "zs", s), body: [{ k: "return", value: e }] },
				{ k: "return", value: fallback },
			],
		};
		unit.helpers.push(helper);
		finders.push({ name, needs_items });
	}

	// ---------- the function under test ----------
	const scope: Scope = {
		ints: [...PARAMS, ...unit.ints],
		mutable: [...unit.ints],
		lists: ["xs", "ys", ...unit.lists],
		changeable: ["xs", ...unit.lists],
		in_loop: false,
	};
	const body: Stmt[] = [{ k: "var", name: "acc", value: num(0) }];
	if (unit.lists.length) body.push({ k: "push", list: unit.lists[0], value: num(3) });
	if (chance(0.7)) {
		const v = fresh("v");
		body.push({ k: "var", name: v, value: chance(0.6) ? ref("a") : index(scope, 1) });
		scope.ints.push(v, v);
		scope.mutable.push(v);
	}
	if (chance(0.2)) {
		const s = fresh("s");
		const low = chance(0.5);
		const deep = !low && chance(0.5);
		const tied = !low && !deep && chance(0.6);
		const first = low || deep ? num(small()) : ref("a");
		body.push({ k: "new", name: s, fields: [first, ref("b")], low, deep, tied });
		if (low) scope.low = [s];
		const at = deep ? `${s}.p` : s;
		scope.ints.push(`${at}.i`, `${at}.j`);
		scope.mutable.push(`${at}.i`, `${at}.j`);
	}
	if (chance(0.15)) {
		const v = fresh("v");
		body.push({ k: "var", name: v, value: num(small()), low: true });
		scope.ints.push(v, v);
		scope.mutable.push(v);
	}
	if (chance(0.15)) {
		const c = fresh("c");
		body.push({ k: "cursor", name: c, count: int(4), at: ref("b") });
		scope.ints.push(`${c}.pos`, `${c}.pos`);
		scope.mutable.push(`${c}.pos`);
		scope.lists.push(`${c}.xs`);
		scope.changeable.push(`${c}.xs`, `${c}.xs`);
		// A guard on what the constraint compares, and then a change to either.
		const [pos, length] = [ref(`${c}.pos`), len(`${c}.xs`)];
		const guards = [
			cmp(nearly("<", "<="), pos, length),
			cmp("!=", pos, length),
			cmp(nearly("==", "<=", ">="), pos, num(nearly(0, 1))),
			cmp("<=", pos, bin("-", length, num(nearly(1, 0, 2)))),
			cmp(nearly("<", "<="), bin("+", pos, num(nearly(1, 2))), length),
			cmp(nearly(">", ">="), length, bin("+", pos, num(nearly(1, 2)))),
			cmp(nearly("<", "<="), pos, bin("-", length, num(nearly(1, 2)))),
		];
		const changes: Stmt[] = [
			{ k: "pop", list: `${c}.xs` },
			{ k: "pop", list: `${c}.xs` },
			{ k: "pop", list: `${c}.xs`, by_ref: true },
			{ k: "clear", list: `${c}.xs` },
			{ k: "set", name: `${c}.pos`, op: "+=", value: num(1) },
		];
		const steps = Array.from({ length: 1 + int(3) }, () => pick(changes));
		body.push({
			k: chance(0.2) && steps[0].k === "pop" ? "while" : "if",
			cond: pick(guards),
			body: steps,
		});
	}
	const outer = chance(0.25) ? any_cond(scope) : undefined;
	const probes = Array.from({ length: 1 + int(2) }, () => [
		...maybe_change(scope, 0.15),
		...probe(scope, 1),
	]).flat();
	if (outer) body.push({ k: "if", cond: outer, body: probes });
	else body.push(...probes);
	body.push({ k: "return", value: ref("acc") });
	unit.main = {
		name: `case_${id}`,
		params: [
			{ name: "xs", type: "ref list" },
			{ name: "ys", type: "list" },
			...PARAMS.map((name): Param => ({ name, type: "int" })),
		],
		result: {},
		body,
	};
	return unit;
}

const MAX = 2n ** 63n - 1n;
const EDGES = [
	MAX,
	MAX - 1n,
	MAX - 2n,
	-MAX - 1n,
	-MAX,
	-MAX + 1n,
	MAX / 2n,
	MAX / 2n + 1n,
	MAX / 3n + 1n,
	// Squared, these are 0 and past the end.
	2n ** 32n,
	2n ** 32n - 1n,
];

/** Argument sets that aim at the edges of short lists and of `int`. */
export function generate_inputs(seed: number, count: number): Input[] {
	const rand = rng(seed ^ 0x5bd1e995);
	const int = (n: number): number => Math.floor(rand() * n);
	const list = (): bigint[] => Array.from({ length: int(6) }, (_, i) => BigInt(i * 10 + 7));
	return Array.from({ length: count }, () => {
		const ints = PARAMS.map(() => (rand() < 0.85 ? BigInt(int(13) - 4) : EDGES[int(EDGES.length)]));
		if (rand() < 0.08) ints[1] = ints[0];
		return { xs: list(), ys: list(), ints };
	});
}
