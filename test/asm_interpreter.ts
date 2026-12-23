type Lanes = [bigint, bigint];

/**
 * Runs a small aarch64 program over 64-bit words and two-lane vector registers.
 * The memory it leaves outside its own frame is the result, for comparing a
 * program before and after a pass. A call only spoils the scratch FP registers.
 */
export function interpret(lines: string[]): [number, string][] {
	const bits = new BigUint64Array(1);
	const float = new Float64Array(bits.buffer);
	const to_float = (b: bigint): number => ((bits[0] = b), float[0]);
	const to_bits = (f: number): bigint => (
		(float[0] = f),
		Number.isNaN(f) ? 0x7ff8n << 48n : bits[0]
	);
	const TOP = 4096;
	const v = Array.from({ length: 32 }, (_, i): Lanes => [to_bits(1 + i / 7), 12345n]);
	const x = Array.from({ length: 32 }, (_, i) => BigInt(1000 + i));
	const memory = new Map<number, bigint>();
	// The literal pool: `label: .double value` lines, at addresses of their own.
	const pool = new Map<string, bigint>();
	const constants = new Map<number, bigint>();
	for (const l of lines) {
		const m = /^([\w.]+): \.double (\S+)$/.exec(l);
		if (!m) continue;
		pool.set(m[1], BigInt((1 << 24) + 8 * pool.size));
		constants.set(Number(pool.get(m[1])), to_bits(Number(m[2])));
	}
	const read = (a: number): bigint => constants.get(a) ?? memory.get(a) ?? to_bits(1 + a / 1024);
	x[31] = BigInt(TOP);
	x[1] = 8192n;
	x[2] = 16384n;
	const number = (r: string): number => (r === "sp" ? 31 : parseInt(r.slice(1)));
	const reg = (r: string): bigint => (r[0] === "d" ? v[number(r)][0] : x[number(r)]);
	const set = (r: string, value: bigint): void => {
		// Writing the low half clears the high one.
		if (r[0] === "d") v[number(r)] = [value, 0n];
		else x[number(r)] = BigInt.asUintN(64, value);
	};
	/** A vector operand; one lane of one stands for both. */
	const lanes = (r: string): Lanes => {
		const lane = /\.d\[([01])\]$/.exec(r);
		const whole = v[number(r)];
		return lane ? [whole[+lane[1]], whole[+lane[1]]] : whole;
	};
	const compute = (op: string, a: bigint, b?: bigint): bigint => {
		const [p, q] = [to_float(a), b === undefined ? NaN : to_float(b)];
		switch (op) {
			case "fadd":
				return to_bits(p + q);
			case "fsub":
				return to_bits(p - q);
			case "fmul":
				return to_bits(p * q);
			case "fdiv":
				return to_bits(p / q);
			case "fsqrt":
				return to_bits(Math.sqrt(p));
			case "fneg":
				return to_bits(-p);
		}
		throw new Error(`interpret: ${op}`);
	};
	let less = false;
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "ret") break;
		if (t === "" || t.startsWith("//") || t.startsWith(".") || t.endsWith(":") || t.includes(" = "))
			continue;
		const op = t.slice(0, t.indexOf(" "));
		if (op === "bl") {
			for (let r = 0; r < 32; r++) if (r < 8 || r > 15) v[r] = [to_bits(900 + r), 0n];
			continue;
		}
		if (/^(?:b|b\.lt|cbn?z)$/.test(op)) {
			const [a, b] = t.slice(op.length + 1).split(", ");
			const zero = b !== undefined && x[number(a)] === 0n;
			const jumps = op === "b" || (op === "b.lt" ? less : op === "cbz" ? zero : !zero);
			if (jumps) i = lines.indexOf(`${b ?? a}:`);
			continue;
		}
		const args = t.slice(op.length + 1).split(/,\s*(?![^[]*\])/);
		const value = (a: string): bigint => (a[0] === "#" ? BigInt(a.slice(1)) : reg(a));
		if (/^(?:ldr|str|ldp|stp)$/.test(op)) {
			const at = args.findIndex((a) => a[0] === "[");
			const [base, offset] = args[at].replace(/[[\]!]/g, "").split(/,\s*/);
			const k = offset ? Number(offset.slice(1)) : 0;
			let address = Number(reg(base)) + k;
			if (args[at].endsWith("!")) set(base, BigInt(address));
			if (args[at + 1]) {
				address = Number(reg(base));
				set(base, BigInt(address + Number(args[at + 1].slice(1))));
			}
			args.slice(0, at).forEach((r, n) => {
				if (op[0] === "l") set(r, read(address + 8 * n));
				else memory.set(address + 8 * n, reg(r));
			});
		} else if (op === "cmp") less = value(args[0]) < value(args[1]);
		else if (op === "mov" && args[0][0] === "d") set(args[0], lanes(args[1])[0]);
		else if (op === "mov" && args[0][0] === "v") v[number(args[0])] = [...lanes(args[1])];
		else if (op === "mov") set(args[0], value(args[1]));
		else if (op === "adr" || op === "adrp") set(args[0], pool.get(args[1].split("@")[0])!);
		else if (args[2]?.endsWith("@PAGEOFF")) continue;
		else if (op === "fmov") {
			set(
				args[0],
				args[1] === "xzr"
					? 0n
					: args[1][0] === "#"
						? to_bits(Number(args[1].slice(1)))
						: reg(args[1]),
			);
		} else if (op === "add") set(args[0], value(args[1]) + value(args[2]));
		else if (op === "sub") set(args[0], value(args[1]) - value(args[2]));
		else if (op === "faddp") set(args[0], compute("fadd", ...lanes(args[1])));
		else if (args[0][0] === "v") {
			const a = lanes(args[1]);
			const b = args[2] ? lanes(args[2]) : undefined;
			let out: Lanes;
			if (op === "zip1") out = [a[0], b![0]];
			else if (op === "zip2") out = [a[1], b![1]];
			else if (op === "ext" && args[3] === "#8") out = [a[1], b![0]];
			else if (op === "dup") out = a;
			else out = [compute(op, a[0], b?.[0]), compute(op, a[1], b?.[1])];
			v[number(args[0])] = [...out];
		} else if (!args[1].startsWith("d")) throw new Error(`interpret: ${t}`);
		else set(args[0], compute(op, reg(args[1]), args[2] ? reg(args[2]) : undefined));
	}
	return [...memory]
		.filter(([a]) => a >= TOP)
		.sort((p, q) => p[0] - q[0])
		.map(([a, value]): [number, string] => [a, value.toString(16)]);
}
