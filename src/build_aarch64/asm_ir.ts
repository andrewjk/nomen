/**
 * Structured model for lifted AArch64 assembly (see lift_asm.ts). Phase 1
 * uses this for validation only — every parsed line keeps its original text,
 * so re-emission is byte-identical by construction. Later phases transform
 * the structured form.
 */

export type Operand =
	| { kind: "reg"; name: string; cls: "gpr" | "fpr"; width: 32 | 64 | 128 }
	| { kind: "imm"; value: bigint; raw: string }
	| { kind: "label"; name: string }
	| { kind: "cond"; code: string }
	| {
			kind: "mem";
			base: string;
			offset?: { kind: "imm"; value: bigint } | { kind: "reg"; name: string };
			scale?: number;
			writeback?: "pre" | "post";
			postOffset?: bigint;
	  };

export interface AsmInstruction {
	/** Original line text — re-emission echoes this verbatim. */
	text: string;
	line: number;
	op: string;
	operands: Operand[];
	setsFlags: boolean;
	readsFlags: boolean;
}

export interface AsmLabel {
	kind: "label";
	name: string;
	text: string;
	line: number;
}

export interface AsmDirective {
	kind: "directive";
	text: string;
	line: number;
}

export type AsmLine = AsmInstruction | AsmLabel | AsmDirective;

export interface LiftedFunction {
	name: string;
	body: AsmLine[];
}

export interface LiftError {
	message: string;
	line: number;
	text: string;
}

// Registers accepted in general-purpose positions. fp/lr are aliases the
// emitters may use; they normalize to x29/x30.
const GPR64 = new Set(["sp", "xzr", "wzr", "fp", "lr"]);
for (let i = 0; i <= 30; i++) {
	GPR64.add(`x${i}`);
	GPR64.add(`w${i}`);
}

const FPR = new Set<string>();
for (let i = 0; i <= 31; i++) {
	FPR.add(`d${i}`);
	FPR.add(`s${i}`);
	FPR.add(`q${i}`);
	// v16-v31: the expression-tree pool (low halves alias d16-d31).
	if (i >= 16) FPR.add(`v${i}`);
}

/**
 * Vector operand forms the NEON lowering emits: an arrangement-suffixed
 * register (`v0.2d`, `v1.16b`) or a lane accessor (`v0.d[0]`). They classify
 * as FPRs (width 128) — the arrangement/lane suffix carries no validation
 * semantics the lift needs, only the register does.
 */
const VECTOR_FORM_RE = /^[vq]\d+\.(16b|8b|8h|4h|2d|1d|2s|4s|[ds]\[\d+\])$/;

export function is_gpr(name: string): boolean {
	return GPR64.has(name);
}

/**
 * The `_sym = sym` alias-line test, shared by the lift and every asm-level
 * pass. Most instruction lines contain no `=` at all, so the cheap
 * substring gate skips the regex on the overwhelming majority of the
 * per-line classifications across the pass pipeline.
 */
const ALIAS_LINE_RE = /^[\w.$]+\s*=\s*[\w.$]+$/;

export function is_alias_line(t: string): boolean {
	return t.indexOf("=") !== -1 && ALIAS_LINE_RE.test(t);
}

export function is_fpr(name: string): boolean {
	return FPR.has(name) || VECTOR_FORM_RE.test(name);
}

export function reg_class(name: string): "gpr" | "fpr" | null {
	if (is_gpr(name)) return "gpr";
	if (is_fpr(name)) return "fpr";
	return null;
}

/** Condition codes usable after `cmp` (integer) — the superset the emitters
 *  produce; `mi`/`pl` are produced by the fcmp lowering. */
const COND_CODES = new Set([
	"eq",
	"ne",
	"gt",
	"ge",
	"lt",
	"le",
	"hi",
	"hs",
	"lo",
	"ls",
	"mi",
	"pl",
]);

export function is_cond(code: string): boolean {
	return COND_CODES.has(code);
}

/**
 * Per-position operand classes for each mnemonic signature.
 *   r = general-purpose register   f = FP register   i = immediate
 *   c = condition code             l = label         m = memory operand
 *   x = used in a cross-class bit-cast position (fmov/scvtf/fcvtzs)
 */
type Pos = "r" | "f" | "i" | "c" | "l" | "m";

interface MnemonicSig {
	shapes: Pos[][];
	setsFlags?: boolean;
	readsFlags?: boolean;
}

/**
 * Signatures for every mnemonic the backend emits (surveyed across
 * src/build_aarch64 templates and core/System raw `#arch: aarch64` blocks).
 * Anything not listed fails the lift — new emissions must be added here,
 * which is the point: the table is the contract.
 */
export const MNEMONICS: Record<string, MnemonicSig> = {
	mov: {
		shapes: [
			["r", "r"],
			["r", "i"],
			["f", "f"], // vector mov (`mov v0.16b, v4.16b`)
		],
	},
	bic: {
		shapes: [
			["r", "r", "i"],
			["r", "r", "r"],
			["f", "f", "f"], // vector `bic v0.16b, …`
		],
	},
	dup: {
		shapes: [
			["f", "f"], // dup v0.2d, v0.d[0] (lane splat)
			["f", "r"], // dup v0.2d, x0 / dup v0.4s, w0 (gpr splat)
		],
	},
	// movi v0.2d, #0 — a zeroed vector (asm_vector_slot_promote's carrier
	// for a slot zeroed before its loop).
	movi: { shapes: [["f", "i"]] },
	movz: { shapes: [["r", "i"]] },
	// movk keeps bit-position 16/32/48 — the immediate's shift qualifier is
	// absorbed by the operand parser (a shift may follow an immediate).
	movk: { shapes: [["r", "i"]] },
	mvn: { shapes: [["r", "r"]] },
	// Count leading zeros / reverse bits (`rbit` then `clz` counts trailing
	// zeros): the float parser's normalize shift and its digit writer's
	// zero-digit counts (core/System/float.nm raw blocks).
	clz: { shapes: [["r", "r"]] },
	rbit: { shapes: [["r", "r"]] },
	fmov: {
		shapes: [
			["f", "f"],
			["f", "r"],
			["r", "f"],
			["f", "i"], // fmov d0, #1.0 — the FP modified-immediate remat form
		],
	},
	add: {
		shapes: [
			["r", "r", "r"],
			["r", "r", "i"],
			["f", "f", "f"], // vector `add v0.2d/4s, …`
			["r", "r", "l"], // `add x9, x9, _sym@PAGEOFF` (adrp pair idiom)
		],
	},
	sub: {
		shapes: [
			["r", "r", "r"],
			["r", "r", "i"],
			["f", "f", "f"], // vector `sub v0.2d/4s, …`
		],
	},
	// Flag-setting add/sub (tranche J): the declare-side arithmetic whose
	// carry/borrow a fused cset/cinc reads. cs == hs, cc == lo (aliases).
	adds: {
		shapes: [
			["r", "r", "r"],
			["r", "r", "i"],
		],
		setsFlags: true,
	},
	subs: {
		shapes: [
			["r", "r", "r"],
			["r", "r", "i"],
		],
		setsFlags: true,
	},
	// Add with carry (BigInt.addmul_row's raw row): reads the carry an
	// `adds` set; `adcs` also sets it for a following `adc`.
	adc: { shapes: [["r", "r", "r"]], readsFlags: true },
	adcs: { shapes: [["r", "r", "r"]], readsFlags: true, setsFlags: true },
	// Subtract with borrow (BigInt.sub_n's limb loop): reads and sets C.
	sbcs: { shapes: [["r", "r", "r"]], readsFlags: true, setsFlags: true },
	// Conditional increment: `cinc xN, xN, cc` = xN + 1 when cond — the
	// register-home `x += 1` tail of the fused carry compare.
	cinc: { shapes: [["r", "r", "c"]], readsFlags: true },
	cneg: { shapes: [["r", "r", "c"]], readsFlags: true },
	and: {
		shapes: [
			["r", "r", "r"],
			["r", "r", "i"],
			["f", "f", "f"], // vector `and v0.16b, …`
		],
	},
	orr: {
		shapes: [
			["r", "r", "r"],
			["r", "r", "i"],
			["f", "f", "f"], // vector `orr v0.16b, …`
		],
	},
	eor: {
		shapes: [
			["r", "r", "r"],
			["r", "r", "i"],
			["f", "f", "f"], // vector `eor v0.16b, …`
		],
	},
	mul: {
		shapes: [
			["r", "r", "r"],
			["f", "f", "f"], // vector `mul v0.2d/4s, …`
		],
	},
	// UMULH: high half of a 64×64 unsigned multiply (BigInt mul_wide_hi's
	// raw body).
	umulh: { shapes: [["r", "r", "r"]] },
	// SMULH: the signed high half (a reciprocal divide by a literal).
	smulh: { shapes: [["r", "r", "r"]] },
	// MOVN: mv-wide-NOT immediate (raw library blocks).
	movn: { shapes: [["r", "i"]] },
	madd: { shapes: [["r", "r", "r", "r"]] },
	msub: { shapes: [["r", "r", "r", "r"]] },
	// Unsigned bitfield extract: `ubfx xD, xS, #lsb, #width` (a right shift
	// then a low mask, asm_arith_fuse.ts).
	ubfx: { shapes: [["r", "r", "i", "i"]] },
	// Sign-extend word/half/byte to 64-bit (build_cast_node widening forms).
	sxtb: { shapes: [["r", "r"]] },
	sxth: { shapes: [["r", "r"]] },
	sxtw: { shapes: [["r", "r"]] },
	sdiv: { shapes: [["r", "r", "r"]] },
	udiv: { shapes: [["r", "r", "r"]] },
	lsl: {
		shapes: [
			["r", "r", "i"],
			["r", "r", "r"],
		],
	},
	asr: {
		shapes: [
			["r", "r", "i"],
			["r", "r", "r"],
		],
	},
	lsr: {
		shapes: [
			["r", "r", "i"],
			["r", "r", "r"],
		],
	},
	// Rotates (asm_narrow.ts joins a shift pair into one).
	ror: {
		shapes: [
			["r", "r", "i"],
			["r", "r", "r"],
		],
	},
	neg: {
		shapes: [
			["r", "r"],
			["f", "f"], // vector `neg v0.2d, …`
		],
	},
	fneg: { shapes: [["f", "f"]] },
	fadd: { shapes: [["f", "f", "f"]] },
	// Min/max reductions (the exact min/max shape's vector accumulate and
	// its scalar horizontal combine — minNum semantics, fpr operands only).
	fminnm: { shapes: [["f", "f", "f"]] },
	fmaxnm: { shapes: [["f", "f", "f"]] },
	fsub: { shapes: [["f", "f", "f"]] },
	fmul: { shapes: [["f", "f", "f"]] },
	fdiv: { shapes: [["f", "f", "f"]] },
	// FMA contraction family (fast_math): fused multiply-add forms —
	// fmadd d0, n, m, a = a + n*m; fmsub = a - n*m; fnmadd = -a - n*m;
	// fnmsub = n*m - a. Vector accumulate forms: fmla vd, vn, vm
	// (vd += vn*vm) and fmls (vd -= vn*vm).
	fmadd: { shapes: [["f", "f", "f", "f"]] },
	fmsub: { shapes: [["f", "f", "f", "f"]] },
	fnmadd: { shapes: [["f", "f", "f", "f"]] },
	fnmsub: { shapes: [["f", "f", "f", "f"]] },
	fmla: { shapes: [["f", "f", "f"]] },
	fmls: { shapes: [["f", "f", "f"]] },
	// FADDP (scalar): horizontal pair-add — `faddp d0, v2.2d` (the NEON
	// reduction's 2-lane float combine).
	faddp: { shapes: [["f", "f"]] },
	// Two registers' lanes as one: both first halves, both second halves, and
	// the second half of one with the first of the other (asm_fp_pairs.ts).
	zip1: { shapes: [["f", "f", "f"]] },
	zip2: { shapes: [["f", "f", "f"]] },
	ext: { shapes: [["f", "f", "f", "i"]] },
	// ADDP (scalar) / ADDV (add-across): the integer `+` reduction's
	// horizontal combines — wrap-exact under any association.
	addp: { shapes: [["f", "f"]] },
	addv: { shapes: [["f", "f"]] },
	fcmp: { shapes: [["f", "f"]], setsFlags: true },
	// FCSEL: float conditional select (the single-arm float if-diamond the
	// asm_load_cse pass lowers `fcmp + b.<cc> + fmov` into — flag-reading,
	// FPR form).
	fcsel: { shapes: [["f", "f", "f", "c"]], readsFlags: true },
	fsqrt: { shapes: [["f", "f"]] },
	// SCVTF: integer→float. Both forms are emitted: x-source (scvtf d0, x0)
	// and the in-place d-source bit-form (fmov d0, x0; scvtf d0, d0).
	scvtf: {
		shapes: [
			["f", "r"],
			["f", "f"],
		],
	},
	// UCVTF: the unsigned form (`uint as float`), same shapes.
	ucvtf: {
		shapes: [
			["f", "r"],
			["f", "f"],
		],
	},
	// FCVTZS/FCVTZU: float→int, saturating; the fixed-point form
	// (`fcvtzu w0, d0, #24`) narrows a float cast to an 8/16-bit int.
	fcvtzs: {
		shapes: [
			["f", "f"], // vector `fcvtzs v0.2d, …`
			["r", "f"],
			["r", "f", "i"],
		],
	},
	fcvtzu: {
		shapes: [
			["r", "f"],
			["r", "f", "i"],
		],
	},
	// FCVT: float precision change (`fcvt s0, d0` / `fcvt d0, s0`) — the
	// float32 bit casts, whose values travel widened to doubles.
	fcvt: { shapes: [["f", "f"]] },
	cmp: {
		shapes: [
			["r", "r"],
			["r", "i"],
		],
		setsFlags: true,
	},
	tst: {
		shapes: [
			["r", "r"],
			["r", "i"],
		],
		setsFlags: true,
	},
	cmn: {
		shapes: [
			["r", "r"],
			["r", "i"],
		],
		setsFlags: true,
	},
	// Conditional compare: `ccmp Rn, Rm, #nzcv, cond` / `ccmp Rn, #imm, #nzcv, cond`
	// — compares when cond holds, else sets flags to the 4-bit nzcv immediate.
	// The emitter does not produce it; raw asm blocks may.
	ccmp: {
		shapes: [
			["r", "r", "i", "c"],
			["r", "i", "i", "c"],
		],
		setsFlags: true,
		readsFlags: true,
	},
	cset: { shapes: [["r", "c"]], readsFlags: true },
	csel: { shapes: [["r", "r", "r", "c"]], readsFlags: true },
	csinc: { shapes: [["r", "r", "r", "c"]], readsFlags: true },
	csneg: { shapes: [["r", "r", "r", "c"]], readsFlags: true },
	negs: { shapes: [["r", "r"]], setsFlags: true },
	ldr: {
		shapes: [
			["r", "m"],
			["f", "m"],
			["r", "i"], // `ldr x0, =imm64` load-literal pseudo-form
			["r", "l"], // `ldr x0, .LC64_N` pc-relative literal-pool load (the
			// fold64 constant-materialization form; the pool entry is the
			// `.quad` emitted after the function's final ret)
		],
	},
	str: {
		shapes: [
			["r", "m"],
			["f", "m"],
		],
	},
	// Unscaled (simm9) load/store — the field-pair SLD `ldur q/stur q`
	// accesses at arbitrary 8-byte offsets (x@8, y@16 within one struct).
	ldur: {
		shapes: [
			["r", "m"],
			["f", "m"],
		],
	},
	stur: {
		shapes: [
			["r", "m"],
			["f", "m"],
		],
	},
	ldrb: { shapes: [["r", "m"]] },
	strb: { shapes: [["r", "m"]] },
	ldrh: { shapes: [["r", "m"]] },
	strh: { shapes: [["r", "m"]] },
	ldrsb: { shapes: [["r", "m"]] },
	ldrsh: { shapes: [["r", "m"]] },
	ldrsw: { shapes: [["r", "m"]] },
	ldp: {
		shapes: [
			["r", "r", "m"],
			["f", "f", "m"],
		],
	},
	stp: {
		shapes: [
			["r", "r", "m"],
			["f", "f", "m"],
		],
	},
	// Load/store acquire-release (Atomic.nm's single-word protected slots).
	// `ldar x0, [x19]` / `stlr x1, [x19]` — one address operand.
	ldar: { shapes: [["r", "m"]] },
	stlr: { shapes: [["r", "m"]] },
	// LSE atomic add / swap: `ldaddal x1, x0, [x19]` / `swpal x1, x0, [x19]`
	// — x1 = the operand, x0 = the OLD value out, then the address.
	ldaddal: { shapes: [["r", "r", "m"]] },
	swpal: { shapes: [["r", "r", "m"]] },
	adr: { shapes: [["r", "l"]] },
	// adrp: page-relative symbol address (Mach-O `adrp x9, _sym@PAGE`). The
	// vtable install in every trait-conforming struct's init uses adrp+add
	// because the vtable lives in the __DATA segment (cross-section from
	// __TEXT, so adr's ±1MB reach doesn't apply).
	adrp: { shapes: [["r", "l"]] },
	b: { shapes: [["l"]] },
	cbz: { shapes: [["r", "l"]] },
	cbnz: { shapes: [["r", "l"]] },
	tbz: { shapes: [["r", "i", "l"]] },
	tbnz: { shapes: [["r", "i", "l"]] },
	bl: { shapes: [["l"]] },
	blr: { shapes: [["r"]] },
	ret: { shapes: [[]] },
	svc: { shapes: [["i"]] },
};

// Two-lane forms asm_vectorize.ts emits: comparisons (all ones or zeros a
// lane), minimum/maximum and distance; the bitwise selects, which also read
// their destination; roundings; and shifts by a constant. `umaxp` is library
// code's (String.find_byte): whether any byte of a comparison matched. So are
// `uzp1` and `xtn` (Buffer.match_u32), which narrow a comparison to a byte a lane.
for (const op of ["fcmeq", "fcmgt", "fcmge", "cmeq", "cmgt", "cmge", "cmhi", "cmhs"]) {
	MNEMONICS[op] = { shapes: [["f", "f", "f"]] };
}
// `cmeq v0.4s, v1.4s, #0` (Buffer.match_empty).
MNEMONICS.cmeq = {
	shapes: [
		["f", "f", "f"],
		["f", "f", "i"],
	],
};
for (const op of ["fmax", "fmin", "fabd", "bit", "bif", "bsl", "umaxp", "uzp1"]) {
	MNEMONICS[op] = { shapes: [["f", "f", "f"]] };
}
for (const op of ["not", "xtn", "fabs", "frintm", "frintp", "frintz", "frintn", "frinta"]) {
	MNEMONICS[op] = { shapes: [["f", "f"]] };
}
for (const op of ["shl", "ushr", "sshr"]) MNEMONICS[op] = { shapes: [["f", "f", "i"]] };
// What asm_vectorize_bytes.ts adds: distances and differences that stop at
// zero, and the forms that widen lanes (`…adalp` adds to its destination).
for (const op of ["uabd", "uqsub", "smull", "smull2"]) {
	MNEMONICS[op] = { shapes: [["f", "f", "f"]] };
}
for (const op of ["abs", "uaddlp", "saddlp", "uadalp", "sadalp"]) {
	MNEMONICS[op] = { shapes: [["f", "f"]] };
}
for (const op of ["ushll", "ushll2", "sshll", "sshll2"]) {
	MNEMONICS[op] = { shapes: [["f", "f", "i"]] };
}

for (const cond of COND_CODES) {
	MNEMONICS[`b.${cond}`] = { shapes: [["l"]], readsFlags: true };
	// ARM32-style aliases some raw library blocks use (blt/beq/…). The
	// integrated assembler accepts them; the lift normalizes the class.
	MNEMONICS[`b${cond}`] = { shapes: [["l"]], readsFlags: true };
}
