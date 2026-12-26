import { is_reserved_symbol } from "../build_common/reserved_names.ts";

/**
 * A user symbol named like a register (`func b1`, `func x2`) can't be
 * referenced by name: `bl b1` and `adr x0, b1` read the operand as the
 * register. Rename each such label definition (and its references in branch,
 * address and symbol-directive positions) to `__nm_<name>`, and keep the
 * `_<name>` alias the C side links against.
 *
 * A global named like a C symbol (`var strlen`) is renamed the same way: on ELF
 * its label is the C function's. Branches keep the name, they mean C's. So is one
 * named like an instruction (`var b`), whose own lines keep the word.
 */
const REGISTER_NAME = /^(?:[xwbhsdqv](?:[0-9]|[12][0-9]|3[01])|sp|wsp|xzr|wzr|lr|fp)$/i;

/** The words of A64 assembly: a global named like one (`var b`, `var eq`) can't be
 *  told from the instruction by a pass that renames whole words. */
const ASM_WORDS = new Set(
	`
	abs adc adcs add addp adds addv adr adrp and ands asr asrv b bfc bfi bfm bfxil bic bics bif bit bl
	blr br brk bsl cas casa casal casl cbnz cbz ccmn ccmp cinc cinv clrex cls clz cmeq cmge cmgt cmhi
	cmhs cmle cmlt cmn cmp cmtst cneg cnt cset csetm csel csinc csinv csneg dmb dsb dup eon eor eret
	ext extr fabd fabs fadd faddp fccmp fcmeq fcmge fcmgt fcmp fcmpe fcsel fcvt fcvtas fcvtau fcvtl
	fcvtms fcvtmu fcvtn fcvtns fcvtnu fcvtps fcvtpu fcvtzs fcvtzu fdiv fmadd fmax fmaxnm fmaxp fmaxv
	fmin fminnm fminp fminv fmla fmls fmov fmsub fmul fneg fnmadd fnmsub fnmul frinta frinti frintm
	frintn frintp frintx frintz fsqrt fsub hint hlt hvc ins isb ldadd ldadda ldaddal ldaddl ldar ldarb
	ldarh ldaxr ldclr ldclral ldeor ldeoral ldnp ldp ldpsw ldr ldrb ldrh ldrsb ldrsh ldrsw ldset
	ldsetal ldur ldurb ldurh ldursb ldursh ldursw ldxr lsl lslv lsr lsrv madd mla mls mneg mov movi
	movk movn movz mrs msr msub mul mvn mvni neg negs ngc nop not orn orr prfm rbit ret rev rev16 rev32
	rev64 ror rorv sbc sbcs sbfiz sbfm sbfx scvtf sdiv sev shl shll smaddl smax smaxv smin sminv smlal
	smnegl smov smsubl smulh smull sshl sshll sshr stadd stlr stlrb stlrh stlxr stnp stp str strb strh
	stur sturb sturh stxr sub subs svc swp swpa swpal swpl sxtb sxth sxtl sxtw sxtx sys tbl tbnz tbx tbz
	trn1 trn2 tst uaddlv ubfiz ubfm ubfx ucvtf udf udiv umaddl umax umaxv umin uminv umlal umnegl umov
	umsubl umulh umull ushl ushll ushr uxtb uxth uxtl uxtw uxtx uzp1 uzp2 wfe wfi xtn yield zip1 zip2
	al cc cs eq ge gt hi hs le lo ls lt mi msl ne nv pl vc vs
	ish ishld ishst ld ldst nsh st sy
	`
		.trim()
		.split(/\s+/),
);

export default function rename_register_labels(code: string, globals: string[] = []): string {
	const names = new Set<string>();
	for (const m of code.matchAll(/^([A-Za-z_][\w$.]*):/gm)) {
		if (REGISTER_NAME.test(m[1])) names.add(m[1]);
	}
	const branch_alt = [...names].join("|");
	const reserved = new Set(
		globals.filter((name) => is_reserved_symbol(name) || ASM_WORDS.has(name)),
	);
	if (reserved.size > 0) {
		for (const m of code.matchAll(/^([A-Za-z_][\w$.]*):/gm)) {
			if (reserved.has(m[1])) names.add(m[1]);
		}
	}
	if (names.size === 0) return code;
	const alt = [...names].join("|");
	const safe = (name: string): string => `__nm_${name}`;
	return (
		code
			// Definitions and symbol directives.
			.replace(new RegExp(`^(${alt}):`, "gm"), (_, n) => `${safe(n)}:`)
			.replace(new RegExp(`^(\\.globl\\s+)(${alt})$`, "gm"), (_, p, n) => `${p}${safe(n)}`)
			.replace(new RegExp(`^(_(?:${alt})\\s*=\\s*)(${alt})$`, "gm"), (_, p, n) => `${p}${safe(n)}`)
			// Direct branches.
			.replace(
				new RegExp(`^(\\s*(?:bl|b)\\s+)(${branch_alt || "(?!)"})\\b`, "gm"),
				(_, p, n) => `${p}${safe(n)}`,
			)
			// Address materialization (adr / adrp @PAGE / add @PAGEOFF / ldr =sym).
			.replace(
				new RegExp(`^(\\s*(?:adr|adrp)\\s+\\w+,\\s*)(${alt})\\b`, "gm"),
				(_, p, n) => `${p}${safe(n)}`,
			)
			.replace(new RegExp(`\\b(${alt})(@PAGE(?:OFF)?)`, "g"), (_, n, s) => `${safe(n)}${s}`)
			.replace(
				new RegExp(`^(\\s*ldr\\s+\\w+,\\s*=)(${alt})\\b`, "gm"),
				(_, p, n) => `${p}${safe(n)}`,
			)
			.replace(new RegExp(`^(\\s*\\.quad\\s+)(${alt})$`, "gm"), (_, p, n) => `${p}${safe(n)}`)
	);
}
