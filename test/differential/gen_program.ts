/**
 * Random Nomen programs for differential testing (differential.test.ts).
 *
 * A program is a handful of functions over `int`, `int32`, `uint32`
 * and `uint8` locals — arithmetic, bitwise operations, shifts, rotates, casts, loops with break
 * and continue, `if`/`switch`, fixed-size arrays and a small struct — and a
 * main that calls each function with a few argument sets and prints every
 * result. Everything it prints is defined by the language: integer
 * arithmetic wraps, shift counts are taken modulo the width, every loop is
 * bounded, every array index is masked into range and every division is
 * guarded. So two correct backends print the same text, and a difference
 * is a miscompile.
 *
 * The same seed always gives the same program.
 */

type Ty = "int" | "int32" | "uint32" | "uint8";

const WIDTH: Record<Ty, number> = { int: 64, int32: 32, uint32: 32, uint8: 8 };

interface Local {
	name: string;
	ty: Ty;
	mutable: boolean;
}

/** mulberry32: small, fast, seedable. */
function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const ARRAY_LEN = 8;

export function generate_program(seed: number): string {
	const rand = rng(seed);
	const int = (n: number): number => Math.floor(rand() * n);
	const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)];
	const chance = (p: number): boolean => rand() < p;

	let counter = 0;
	const fresh = (prefix: string): string => `${prefix}${counter++}`;

	const literal = (ty: Ty): string => {
		switch (ty) {
			// A bare literal is an `int`: a narrow one says its type.
			case "uint8":
				return `(${int(256)} as uint8)`;
			case "int32":
				return `(${pick([0, 1, 2, 3, 7, 31, 255, 1000, 65535, 2147483647, -1, -7, -1000])} as int32)`;
			case "uint32":
				return `(${pick([0, 1, 2, 31, 255, 65535, 65537, 2147483648, 4294967295])} as uint32)`;
			default:
				return String(
					pick([0, 1, 2, 3, 5, 7, 63, 64, 255, 4096, 1000003, 2147483648, -1, -3, -100]),
				);
		}
	};

	/** Functions defined so far (callable from later ones): name and arity. */
	const funcs: { name: string; arity: number }[] = [];
	let uses_struct = false;

	const gen_expr = (ty: Ty, scope: Local[], arrays: string[], depth: number): string => {
		const same = scope.filter((l) => l.ty === ty);
		const leaf = (): string => {
			if (same.length && chance(0.7)) return pick(same).name;
			if (scope.length && chance(0.3)) {
				const other = pick(scope);
				return other.ty === ty ? other.name : `(${other.name} as ${ty})`;
			}
			return literal(ty);
		};
		if (depth <= 0) return leaf();
		const r = int(14);
		if (r < 3) return leaf();
		if (r === 12) {
			// A bare literal operand takes the other side's type.
			const op = pick(["+", "-", "*", "&", "|", "^"]);
			const value = pick(ty === "uint8" ? [1, 3, 31, 200] : [1, 3, 31, 1000, 65535, 65537]);
			return `(${gen_expr(ty, scope, arrays, depth - 1)} ${op} ${value})`;
		}
		if (r === 13) {
			// A rotate (or nearly: the counts don't always add up to the width).
			const v = leaf();
			const n = 1 + int(WIDTH[ty] - 1);
			const m = chance(0.8) ? WIDTH[ty] - n : 1 + int(WIDTH[ty] - 1);
			return `((${v} << ${n}) ${pick(["|", "^", "+"])} (${v} >> ${m}))`;
		}
		if (r < 7) {
			const op = pick(["+", "-", "*", "&", "|", "^"]);
			return `(${gen_expr(ty, scope, arrays, depth - 1)} ${op} ${gen_expr(ty, scope, arrays, depth - 1)})`;
		}
		if (r === 7) {
			const op = pick(["<<", ">>"]);
			return `(${gen_expr(ty, scope, arrays, depth - 1)} ${op} ${String(int(WIDTH[ty]))})`;
		}
		if (r === 8) {
			// A cast from another width: narrowing truncates, widening extends.
			const from = pick(["int", "int32", "uint32", "uint8"] as const);
			return `(${gen_expr(from, scope, arrays, depth - 1)} as ${ty})`;
		}
		if (r === 9 && arrays.length) {
			const a = pick(arrays);
			const idx = gen_expr("int", scope, arrays, depth - 1);
			const read = `${a}.at(${idx} & ${ARRAY_LEN - 1})`;
			return ty === "int" ? read : `(${read} as ${ty})`;
		}
		if (r === 10 && funcs.length) {
			const f = pick(funcs);
			const args = Array.from({ length: f.arity }, () => gen_expr("int", scope, arrays, depth - 1));
			const call = `${f.name}(${args.join(", ")})`;
			return ty === "int" ? call : `(${call} as ${ty})`;
		}
		// A comparison picks between two values.
		const a = gen_expr(ty, scope, arrays, depth - 1);
		const b = gen_expr(ty, scope, arrays, depth - 1);
		const c = gen_cond(scope, arrays, depth - 1);
		return `(switch { case ${c} -> ${a} case _ -> ${b} })`;
	};

	const gen_cond = (scope: Local[], arrays: string[], depth: number): string => {
		const ty = pick(["int", "int", "int32", "uint32", "uint8"] as const);
		const op = pick(["<", "<=", ">", ">=", "==", "!="]);
		const base = `${gen_expr(ty, scope, arrays, Math.min(depth, 1))} ${op} ${gen_expr(ty, scope, arrays, Math.min(depth, 1))}`;
		if (depth > 0 && chance(0.25)) {
			return `(${base}) ${pick(["&&", "||"])} (${gen_cond(scope, arrays, depth - 1)})`;
		}
		return base;
	};

	const gen_block = (
		scope: Local[],
		arrays: string[],
		depth: number,
		in_loop: boolean,
		indent: string,
	): string[] => {
		const out: string[] = [];
		const local_scope = [...scope];
		const local_arrays = [...arrays];
		const count = 2 + int(depth > 1 ? 5 : 3);
		for (let s = 0; s < count; s++) {
			const mutable = local_scope.filter((l) => l.mutable);
			const r = int(14);
			if (r < 3 || !mutable.length) {
				const ty = pick(["int", "int", "int32", "uint32", "uint8"] as const);
				const name = fresh("v");
				const value = gen_expr(ty, local_scope, local_arrays, 2);
				// `int` infers; a narrow local says its type through the cast.
				out.push(`${indent}var ${name} = ${ty === "int" ? value : `(${value}) as ${ty}`}`);
				local_scope.push({ name, ty, mutable: true });
				continue;
			}
			if (r < 6) {
				const v = pick(mutable);
				const op = pick(["=", "+=", "-=", "*="]);
				out.push(`${indent}${v.name} ${op} ${gen_expr(v.ty, local_scope, local_arrays, 2)}`);
				continue;
			}
			if (r === 6) {
				// A guarded division: the divisor is a provably positive local.
				const v = pick(mutable);
				const d = fresh("d");
				out.push(`${indent}const ${d} = ${gen_expr(v.ty, local_scope, local_arrays, 1)}`);
				out.push(`${indent}if ${d} > 0 {`);
				out.push(`${indent}\t${v.name} = ${v.name} ${pick(["/", "%"])} ${d}`);
				out.push(`${indent}}`);
				continue;
			}
			if (r === 7 && depth > 0) {
				out.push(`${indent}if ${gen_cond(local_scope, local_arrays, 2)} {`);
				out.push(...gen_block(local_scope, local_arrays, depth - 1, in_loop, indent + "\t"));
				if (chance(0.5)) {
					out.push(`${indent}} else {`);
					out.push(...gen_block(local_scope, local_arrays, depth - 1, in_loop, indent + "\t"));
				}
				out.push(`${indent}}`);
				continue;
			}
			if (r === 8 && depth > 0) {
				const i = fresh("i");
				const bound = chance(0.5)
					? String(1 + int(9))
					: `(${gen_expr("int", local_scope, local_arrays, 1)} & 7)`;
				out.push(`${indent}for ${i} of 0..${bound} {`);
				const inner = [...local_scope, { name: i, ty: "int" as Ty, mutable: false }];
				out.push(...gen_block(inner, local_arrays, depth - 1, true, indent + "\t"));
				out.push(`${indent}}`);
				continue;
			}
			if (r === 9 && depth > 0) {
				// The counter steps first, so a `continue` can't skip it.
				const w = fresh("w");
				out.push(`${indent}var ${w} = 0`);
				out.push(`${indent}while ${w} < ${1 + int(7)} {`);
				out.push(`${indent}\t${w} += 1`);
				const inner = [...local_scope, { name: w, ty: "int" as Ty, mutable: false }];
				out.push(...gen_block(inner, local_arrays, depth - 1, true, indent + "\t"));
				out.push(`${indent}}`);
				continue;
			}
			if (r === 10 && in_loop) {
				out.push(`${indent}if ${gen_cond(local_scope, local_arrays, 1)} {`);
				out.push(`${indent}\t${pick(["break", "continue"])}`);
				out.push(`${indent}}`);
				continue;
			}
			if (r === 11) {
				const a = fresh("a");
				const items = Array.from({ length: ARRAY_LEN }, () =>
					gen_expr("int", local_scope, local_arrays, 1),
				);
				out.push(`${indent}var int[${ARRAY_LEN}] ${a} = [${items.join(", ")}]`);
				local_arrays.push(a);
				continue;
			}
			if (r === 12 && local_arrays.length) {
				const a = pick(local_arrays);
				out.push(
					`${indent}${a}.set(${gen_expr("int", local_scope, local_arrays, 1)} & ${ARRAY_LEN - 1}, ${gen_expr("int", local_scope, local_arrays, 2)})`,
				);
				continue;
			}
			if (r === 13) {
				// A struct value: built, updated through a field, read back.
				uses_struct = true;
				const p = fresh("p");
				out.push(
					`${indent}var ${p} = Pair(${gen_expr("int", local_scope, local_arrays, 1)}, (${gen_expr("int32", local_scope, local_arrays, 1)}) as int32)`,
				);
				out.push(`${indent}${p}.a += ${gen_expr("int", local_scope, local_arrays, 1)}`);
				const v = pick(mutable);
				out.push(`${indent}${v.name} = ${v.ty === "int" ? `mix(${p})` : `(mix(${p}) as ${v.ty})`}`);
				continue;
			}
			const v = pick(mutable);
			out.push(`${indent}${v.name} = ${gen_expr(v.ty, local_scope, local_arrays, 3)}`);
		}
		return out;
	};

	const body: string[] = [];
	const func_count = 2 + int(4);
	for (let f = 0; f < func_count; f++) {
		const name = `f${f}`;
		const arity = 1 + int(3);
		const params: Local[] = Array.from({ length: arity }, (_, i) => ({
			name: `x${i}`,
			ty: "int" as Ty,
			mutable: false,
		}));
		const acc = fresh("r");
		const lines = [
			`func ${name} = (${params.map((p) => `int ${p.name}`).join(", ")}, out int) {`,
			`\tvar ${acc} = ${params[0].name}`,
			...gen_block([...params, { name: acc, ty: "int", mutable: true }], [], 3, false, "\t"),
			`\treturn ${acc}`,
			`}`,
		];
		body.push(lines.join("\n"));
		funcs.push({ name, arity });
	}

	const calls: string[] = [];
	for (const f of funcs) {
		for (let k = 0; k < 3; k++) {
			const args = Array.from({ length: f.arity }, () => literal("int"));
			calls.push(`Console.write("${f.name} \\{${f.name}(${args.join(", ")})}\\n")`);
		}
	}

	const prelude = uses_struct
		? [
				`struct Pair {`,
				`\tvar int a`,
				`\tvar int32 b`,
				`}`,
				``,
				`func mix = (Pair p, out int) {`,
				`\treturn (p.a * 31) ^ (p.b as int)`,
				`}`,
				``,
			]
		: [];
	return [`// differential seed ${seed}`, ...prelude, ...body, "", ...calls, ""].join("\n");
}
