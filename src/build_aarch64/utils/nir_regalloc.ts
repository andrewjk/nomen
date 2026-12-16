import type BuildStatus from "../../build_c/BuildStatus.ts";
import type_from_value_node from "../../build_c/utils/type_from_value_node.ts";
import { ALL_FLOAT_TYPES, SCALAR_TYPES } from "../../built_in_types.ts";
import { mangled_label } from "../../check/utils/function_overload.ts";
import {
	analyze_dominance,
	analyze_loops,
	analyze_liveness,
	reachable_blocks,
	type DominanceResult,
} from "../../nir/analysis.ts";
import { build_cfg, type FlatStmt, type FunctionCfg } from "../../nir/cfg.ts";
import { lower_function } from "../../nir/from_ast.ts";
import type { NirFunction, NirExpr, NirStmt } from "../../nir/nir.ts";
import { analyze_traffic } from "../../nir/traffic.ts";
import { version_function } from "../../nir/version.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import { tree_is_call_free } from "../build_operation_node.ts";
import { publish_slp_pairs, slp_pair_enabled, slp_pair_hints } from "../slp_pair.ts";
import { value_number_loops } from "../value_number.ts";
import {
	owning_buffer_element_aarch64,
	owning_buffer_is_string_elem_aarch64,
} from "./owning_buffer_specialize.ts";
import { emit_promoted_load } from "./stack_var.ts";

/**
 * NIR-level int register allocation, stage 1 (ASM_PLAN_2 tranche G).
 *
 * Where tranche F left the int side, the whole-function pass promoted the
 * four hottest scalars into fixed callee-saved slots (x23-x26) by RAW READ
 * COUNT, with no notion of WHEN a value is live. clang's limb loops keep
 * ~10 scalars in registers simultaneously; our cap could not express that.
 *
 * This pass replaces the ranking with real dataflow over the canonical IR:
 *
 * - the lowered function builds its CFG (src/nir/cfg.ts) and runs may-
 *   liveness; a per-statement BACKWARD walk inside every block yields
 *   statement-granularity live sets;
 * - each def position interferes with everything live after it — two
 *   variables whose live ranges never overlap SHARE one register, so more
 *   variables fit than the pool has registers;
 * - a statement whose evaluation contains a call (or is a liveness
 *   barrier: raw asm, unmapped constructs) is a CROSSING POINT: a variable
 *   live across it must sit in a callee-saved register; a variable whose
 *   entire range avoids every call may live in the caller-saved extension
 *   pool x12-x15 (zero prologue cost — the same discipline tranche F
 *   proved for call-free LOOP bodies, generalized to any call-free range);
 * - a variable live INTO any loop header never gets a caller-saved
 *   register: the NEON vector loop's preheader/lanes clobber x9-x14, and
 *   the planner cannot know at plan time which loops will vectorize. Live
 *   ranges contained INSIDE a loop body (def'd and dead between header
 *   crossings — the Knuth-D limb temporaries this tranche exists for) are
 *   exactly the ones not live-in at the header, so the profitable case
 *   survives the gate.
 *
 * Crossing refinement: a statement whose only "call" is an inline method
 * with a call-free body (tranche F's `tree_is_call_free` verdict — BigInt
 * `mul_wide_hi` yes, `div128` → ___udivti3 no) is NOT a crossing point;
 * its expansion stays in x0-x9 and never issues `bl`.
 *
 * Eligibility otherwise mirrors plan_function_promotions: clean scalar
 * types only, declared exactly once, never a ref argument, never
 * address-taken, never colliding with a parameter name. PARAMS are PINNED
 * (they never share): the prologue initializes every promoted param's
 * register unconditionally, so two names on one register would race.
 * Params additionally interfere with everything live at function entry.
 *
 * Low-read extension: an int local with ANY root-body reads whose range is
 * call-free-contained and never spans a loop header becomes a caller-saved-
 * ONLY candidate — a contained ext-pool register has no prologue cost, so
 * even 1-2 textual reads pay (Knuth-D limb temporaries: `vv`, `lo_prod`,
 * `hi_prod` — def'd, multiplied, and dead within one iteration).
 *
 * Floats keep the legacy allocation exactly (d8-d15, hottest four) so the
 * float side is byte-stable with plan_function_promotions; this pass is
 * about the INT side.
 *
 * Kill-switch: `set_nir_regalloc_enabled` (default ON; false falls back
 * to the legacy pass — kept for A/B comparisons and debugging).
 */

let nir_regalloc_on = true;

/** Kill-switch for A/B byte-identity tests (default: ON — the NIR-level
 *  allocator replaced the legacy read-count pass in tranche G; set false
 *  to fall back to plan_function_promotions). */
export function nir_regalloc_enabled(): boolean {
	return nir_regalloc_on;
}

export function set_nir_regalloc_enabled(enabled: boolean): void {
	nir_regalloc_on = enabled;
}

let nir_site_promotion_on = true;

/**
 * Kill-switch for decl-site promotion (stage 3; default ON). OFF restores
 * the stage-2 exclusion of names declared more than once — every register
 * binding is function-wide and installed before the prologue, so emission
 * is byte-identical with and without the NIR cursor (the byte-identity
 * harness holds this off in both arms, the same way it holds off the NEON
 * vectorizer: the site hook is cursor-dependent by design).
 */
export function nir_site_promotion_enabled(): boolean {
	return nir_site_promotion_on;
}

export function set_nir_site_promotion_enabled(enabled: boolean): void {
	nir_site_promotion_on = enabled;
}

const CALLEE_SAVED_X = ["x23", "x24", "x25", "x26", "x27", "x28"];
/** Caller-saved extension pool: call-free-contained ranges only. x10/x11
 *  stay excluded (write barriers / tree temps), x9 is emitter scratch.
 *  Exported for the region bracket (extension-pool pins). */
export const CALLER_SAVED_EXT_X = ["x12", "x13", "x14", "x15"];
const D_POOL = ["d8", "d9", "d10", "d11", "d12", "d13", "d14", "d15"];
const MAX_D_REGS = 4;
/** Distinct callee-saved int registers this pass may claim. The legacy cap
 *  of 4 kept x27/x28 "available" to loop promotion and Buffer caches — but
 *  every runtime claimant (array_ptr_cache, Buffer data cache, loop
 *  promotion) already excludes `callee_saved_regs_used`, so claimed
 *  registers are respected. Tranche H lifts the cap to the full pool: 4+
 *  -read candidates were missing out purely on pool depth. (Re-barring
 *  LOW-read loop-spanning names into the pool was tried and reverted the
 *  same session: the admitted written loop state collides with the inline
 *  expansion path's claim seeding — mandelbrot hung at n=16. See
 *  ASM_PLAN_3.md tranche H.) */
const MAX_X_CALLEE = 6;
/** Reads (textual, function-wide) below which a CALLEE-SAVED promotion
 *  never pays its prologue save (legacy bar). Caller-saved assignments
 *  have no prologue cost and need only one root-body read. */
const MIN_READS = 4;
/** Tranche H (re-land, post expansion fixes): a NEVER-WRITTEN
 *  loop-spanning name (BigInt's bp/sp/divisor — one init at the declare,
 *  read-only after) repeats its reads EVERY iteration, so the prologue
 *  save amortizes immediately and loop-weighted traffic — not the raw
 *  count — decides the callee-saved bar. Written loop state (inductions,
 *  accumulators) is deliberately excluded: they already have
 *  loop-promotion bracketing coherence, and double-claiming them is the
 *  mandelbrot hang receipt. */
const LOOP_INVARIANT_MIN_WEIGHT = 8;
let callee_pool_extended = true;

/** Kill-switch for region-scoped pool claims + loop receiver pins
 *  (ASM_PLAN_5, default ON; OFF restores the function-wide-only plan —
 *  byte-identical). Lives here so the plan and the emitter bracket share
 *  one toggle without import cycles. */
let region_pool_on = true;

export function region_pool_enabled(): boolean {
	return region_pool_on;
}

export function set_region_pool_enabled(enabled: boolean): void {
	region_pool_on = enabled;
}

/** Buffer fast-path accessors whose receiver derivation a region pin
 *  materializes (the same window-safe family the staging pass trusts). */
const BUFFER_PIN_ACCESSORS = new Set([
	"load_int",
	"load",
	"load_float",
	"store_int",
	"store",
	"store_float",
	"store_or_int",
]);

/** The pin cache key for a heap array's data pointer (`arr + 8`): a
 *  separate namespace from the Buffer receiver keys. */
export function array_pin_key(name: string): string {
	return `@arr:${name}`;
}

/** The pin cache key for a heap array's length word (`const`, at data - 8). */
export function array_length_key(name: string): string {
	return `@len:${name}`;
}

/**
 * The array name when `call` is an inline `at`/`set` on a heap array of a
 * scalar element read through a plain name — the shape build_access_node's
 * inline strided path emits with x9/x1/x2 only, whose data pointer
 * (`arr + 8`) a loop can pin. Fixed (stack) arrays address their frame slot
 * directly and need no pin.
 */
export function pinnable_array_access(
	receiver: BaseNode | undefined,
	call: { node_type?: string; name?: string },
): string | null {
	if (!receiver || receiver.node_type !== "value") return null;
	if (call.node_type !== "access_func" || (call.name !== "at" && call.name !== "set")) return null;
	const name = (receiver as ValueNode).value;
	if (typeof name !== "string" || !/^[A-Za-z_]/.test(name) || name === "self") return null;
	const t = type_from_value_node(receiver);
	if (!t?.is_array || t.elem || t.is_view || t.is_nullable_array) return null;
	if (t.length && (t.length.start ?? -1) >= 0) return null;
	if (!t.name || t.name === "string" || !SCALAR_TYPES.includes(t.name)) return null;
	return name;
}

/**
 * Raw stable accessors (BigInt.get/set/get_at/set_at/data_ptr): indexed
 * limb access through the CURRENT data pointer. Their raw bodies only read
 * digits.data and issue indexed loads/stores — they never write the data
 * field and (being call-free) cannot reach ensure/grow, so they never
 * rewire the receiver path a region pin materializes. A may-def of the
 * receiver root by one of these calls is the accessor's own marshalling
 * (the D6-unnormalize receipt: `remainder.set(ri, …)` refused the
 * `remainder.digits` pin its own loop's load_int collected), NOT a foreign
 * write. Consulted ONLY for the own-roots marshalling allowance — these
 * calls derive nothing pinnable themselves.
 */
const RAW_STABLE_ACCESSORS = new Set(["get", "set", "get_at", "set_at", "data_ptr"]);

/** Accessor names whose receiver-root may-defs are the call's own
 *  marshalling rather than a cell rewrite. */
function marshalling_accessor(name: string): boolean {
	return BUFFER_PIN_ACCESSORS.has(name) || RAW_STABLE_ACCESSORS.has(name);
}

/**
 * A statement's pinned-accessor receiver roots (plus the raw stable
 * family — BigInt get/set/get_at/set_at/data_ptr on a BigInt-typed
 * receiver — whose may-defs are likewise marshalling, never a rewire).
 * A root-def is the accessor's own marshalling ONLY in an eval/declare
 * whose tree holds that accessor; an ASSIGN defining the root can rewire
 * the pinned field itself (see the region walk's roots_refused rule).
 */
function statement_marshalling_roots(node: unknown): Set<string> {
	const own_roots = new Set<string>();
	const seen = new Set<unknown>();
	const scan_own = (n: unknown): void => {
		if (!n || typeof n !== "object" || seen.has(n)) return;
		seen.add(n);
		if (Array.isArray(n)) {
			for (const e of n) scan_own(e);
			return;
		}
		if (typeof (n as { node_type?: string }).node_type !== "string") return;
		const a = n as AccessNode;
		const call = a.access;
		if (call && call.node_type === "access_func" && marshalling_accessor(call.name)) {
			if (BUFFER_PIN_ACCESSORS.has(call.name) || receiver_is_bigint(a.target)) {
				const key = plain_or_field_key(a.target);
				if (key) own_roots.add(key.split(".")[0]);
			}
		}
		// An array's inline `set` writes an element, never the array
		// pointer itself.
		if (call && pinnable_array_access(a.target, call)) {
			own_roots.add((a.target as ValueNode).value);
		}
		for (const v of Object.values(n)) scan_own(v);
	};
	scan_own(node);
	return own_roots;
}

/** The variable a receiver pin key is rooted at. */
function pin_key_root(key: string): string {
	if (key.startsWith("@arr:") || key.startsWith("@len:")) return key.slice(5);
	return key.split(".")[0];
}

/** The receiver key a buffer_cache_key pin would take: a plain name or
 *  exactly one field hop off a name (deeper chains and exotic receivers
 *  return null — no pin). */
/** AST value nodes in identifier positions carry the bare name (no
 *  is_identifier_like flag — that is a NIR-leaf concept); refuse literals
 *  and keywords so keys always name a variable. */
const NON_NAME_VALUES = new Set(["null", "true", "false", "this", "self", "super"]);

function plain_or_field_key(receiver: BaseNode): string | null {
	const name_ok = (v: unknown): v is string =>
		typeof v === "string" && v.length > 0 && !/^[0-9-]/.test(v) && !NON_NAME_VALUES.has(v);
	if (receiver.node_type === "value") {
		const v = (receiver as unknown as { value?: unknown }).value;
		return name_ok(v) ? v : null;
	}
	if (receiver.node_type === "access") {
		const a = receiver as AccessNode;
		if (a.target && a.target.node_type === "value" && a.access?.node_type === "access_field") {
			const v = (a.target as unknown as { value?: unknown }).value;
			const field = (a.access as unknown as { name?: unknown }).name;
			if (name_ok(v) && name_ok(field)) return `${v}.${field}`;
		}
	}
	return null;
}

/**
 * Whether an accessor receiver is BigInt-typed (the raw stable family's
 * marshalling allowance applies only there — a `set` on any other type may
 * rewire). Value nodes carry the checker's attribution; field-hop receivers
 * resolve through their root. Missing attribution is conservative (false).
 */
function receiver_is_bigint(receiver: BaseNode): boolean {
	const t = (receiver as unknown as { type?: { name?: unknown } }).type;
	if (t && t.name === "BigInt") return true;
	if (receiver.node_type === "access") {
		const target = (receiver as AccessNode).target;
		if (target && target !== receiver) return receiver_is_bigint(target);
	}
	return false;
}

/** Kill-switch for the tranche-H callee-pool extension (default ON; OFF
 *  restores MAX_X_CALLEE = 4 and the raw-read-only bar — byte-identical). */
export function nir_callee_pool_extended(): boolean {
	return callee_pool_extended;
}

export function set_nir_callee_pool_extended(enabled: boolean): void {
	callee_pool_extended = enabled;
}

interface Candidate {
	name: string;
	reads: number;
	weight: number;
	type_name: string;
	/** A low-read call-free-contained local: caller-saved ext pool ONLY
	 *  (it never cleared the callee-saved prologue-cost bar). */
	caller_only: boolean;
}

/** Per-name facts derived from statement-granularity liveness over the
 *  ROOT function's CFG (nested functions analyze as their own units). */
interface RangeFacts {
	/** Read occurrences in the root body (nested bodies not counted). */
	reads: number;
	/** The range crosses a call or liveness barrier — callee-saved only. */
	crosses_call: boolean;
	/** Live into some loop header — never caller-saved (NEON preheaders). */
	loop_blocked: boolean;
	/** Live into the header of a loop that hosts (or encloses) a NEON
	 *  kernel — the vector preheader/lanes pin x11-x15 there, so the name
	 *  may not take the caller-saved pool. Equals loop_blocked when the
	 *  vector loops can't be placed on this CFG's headers. */
	ext_blocked: boolean;
}

export interface NirRegisterPlan {
	allocs: Map<string, string>;
	/** Callee-saved registers ONLY — the prologue's save/restore set.
	 *  Caller-saved ext regs must not ride it. */
	callee_saved: Set<string>;
	/** Function-wide interference adjacency (name → interfering names) —
	 *  exported so LOOP promotion can share function-claimed registers
	 *  when its candidate provably never overlaps the occupants. Keys are
	 *  source names for uniquely-declared variables, decl-site keys
	 *  (`name@N`) for ambiguous ones (stage 3). */
	adj: Map<string, Set<string>>;
	/** Param claims — pinned, never shared with loop promotions. */
	pinned: Set<string>;
	/** Source name → every key it owns in the renamed view (its plain name
	 *  when uniquely declared; all its `name@N` site keys otherwise). Loop
	 *  promotion's candidates are plain AST names, so sharing checks must
	 *  consult edges for EVERY key a name could be — a single-key lookup
	 *  would miss site-keyed occupants and "share" over a live range (the
	 *  stage-3 rebirth of the stage-2 vacuous-share bug). */
	source_keys: Map<string, string[]>;
	/** Decl-site allocations (stage 3): key → source name + register. The
	 *  emitter binds these at the declare site (frame-scoped), not from
	 *  function entry — two sibling scopes declaring the same name each
	 *  bind their own register. */
	sites: Map<string, { name: string; reg: string }>;
	/** Field-pair SLP lanes (ASM_PLAN_4): ordered (a, b) pairs the plan
	 *  allocated — a in its d-register (lane 0), b lane-resident in
	 *  vN.d[1] (excluded from the candidate set). The caller publishes
	 *  these on status.slp_pair_hints / slp_pair_vregs. */
	pairs: { a: string; b: string; vreg: string }[];
	/** Region-scoped pool claims (ASM_PLAN_5): per loop, pool registers
	 *  whose occupants are dead inside the loop (with the occupants the
	 *  emitter must spill/reload around the body) and the loop's
	 *  loop-invariant Buffer receiver paths to pin. `dead` is EVERY
	 *  occupant key (site keys included) — the emitter's bound-register
	 *  check allows a pin whose register is bound only to proven-dead
	 *  names, so function-wide occupants (visible in the live
	 *  register_allocations map but dead here) borrow while emit-time
	 *  promotion claims (unknown to the plan) still refuse. */ /** Registers holding a LOOP-CARRIED name (live into some loop header):
	 *  the emit-side loop promotion must never claim or bracket-share one
	 *  of these — its entry load / exit store-back would clobber the
	 *  occupant's crossing value (see the computation site for the full
	 *  receipt). */
	loop_carry_regs: Set<string>;
	region_free: {
		node: BaseNode;
		pins: {
			reg: string;
			displaced: { name: string; key: string; type_name: string }[];
			dead: string[];
			/** Base-folded addressing (ASM_PLAN_6): scratch registers holding
			 *  `pin + base*8` at bracket entry — the accessor staging emits
			 *  `base + var` indexes straight off these with the bare var. */
			folds: { base: string; reg: string }[];
		}[];
		vars: {
			reg: string;
			name: string;
			/** Decl-site key for multi-declared sources (`name@N`): the
			 *  emitter installs it into `nir_site_allocs` for the bracket
			 *  and the declare site binds the source name itself. Plain
			 *  (uniquely-declared) vars bind by name directly. */
			key?: string;
			type_name: string;
			displaced: { name: string; key: string; type_name: string }[];
			dead: string[];
		}[];
		/** Loop inductions (ASM_PLAN_7 tranche 2): loop-carried scalars the
		 *  region bracket pins into scratch registers (entry load, exit
		 *  store-back) — the pool-exhausted remainder emit-time loop
		 *  promotion cannot reach. Plain uniquely-declared names only; the
		 *  emitter binds each by name for the bracket. */
		inds: {
			reg: string;
			name: string;
			type_name: string;
			dead: string[];
		}[];
		receivers: { key: string; node: BaseNode; call: BaseNode }[];
		/** The scratch-set scan verdict for this loop's region (see the
		 *  region_free type on the plan function): the emitter may draw an
		 *  emit-time fallback receiver hoist from NIR_SCRATCH_X under it. */
		scratch_ok: boolean;
	}[];
}

export interface NirRegisterPlanOptions {
	/** Enables the inline-call-free crossing refinement (tranche F's
	 *  `tree_is_call_free`); omitted = every has_call statement crosses. */
	status?: BuildStatus;
	/** Parameter names never to promote (e.g. a method's `self`, which the
	 *  method ABI parks in x19/x20 with its own conventions). */
	exclude_params?: Set<string>;
	/** The function hosts a RESIDENT kernel (value-level lane allocator):
	 *  the kernel's preheader/peel pins buffer pointers in x12-x15 across
	 *  its whole enclosing loop, where an ext-pool allocation's
	 *  interference share proof is vacuous (the pins' live range has no
	 *  textual overlap with the kernel temps). Exclude the ext pool —
	 *  contained temporaries fall back to frame slots; the vector path
	 *  keeps them in its own v-cell registers. */
	exclude_ext_pool?: boolean;
	/** Loops that host or enclose a vector-plannable loop (this function's
	 *  collect_vector_scratch_loops). Given, only names live into THEIR
	 *  headers are kept off the caller-saved pool; omitted, every loop
	 *  header gates (any loop might vectorize). */
	vector_loops?: ReadonlySet<BaseNode>;
}

interface RangeAnalysis {
	facts: Map<string, RangeFacts>;
	/** name → CFG blocks where the name is live or defined (region checks) */
	block_members: Map<string, Set<number>>;
	/** Natural loops (header block id + the loop's block set). */
	loop_list: { header: number; blocks: Set<number>; exits: number[] }[];
	/** Per-block liveness (region membership input). */
	liveness: { live_in: Set<string>[]; live_out: Set<string>[] };
	/** Symmetric interference adjacency (def-point rule: a def interferes
	 *  with everything live after it). */
	adj: Map<string, Set<string>>;
	/** Dominator sets (region checks: nesting-complete loop bodies). */
	dominance: DominanceResult;
}

/** Every assign-target name in the lowered body (any list depth) — the
 *  tranche-H write-free gate for loop-invariant promotion. While/for
 *  UPDATE statements are walked: `y += 1` in the header writes y, and
 *  missing it admitted the inductions (the first mandelbrot hang). */
function collect_nir_assign_targets(stmts: readonly NirStmt[]): Set<string> {
	const out = new Set<string>();
	const walk = (list: readonly NirStmt[]): void => {
		for (const s of list) {
			switch (s.kind) {
				case "assign": {
					let e = s.target;
					while (e.kind === "wrap") e = e.inner ?? e;
					if (e.kind === "leaf" && e.name) out.add(e.name);
					break;
				}
				case "while":
					if (s.update) walk([s.update]);
					walk(s.body);
					break;
				case "for":
					out.add(s.item_name);
					if (s.update) walk([s.update]);
					walk(s.body);
					break;
				case "if":
					walk(s.then_branch);
					walk(s.else_branch);
					break;
				case "switch_match":
					for (const a of s.arms) walk(a.branch);
					if (s.otherwise) walk(s.otherwise);
					break;
				case "async_block":
				case "nested_func":
					walk(s.body);
					break;
				default:
					break;
			}
		}
	};
	walk(stmts);
	return out;
}

/**
 * Whether storing into a value of this type may emit calls (a strdup of a
 * literal, a free of the old value). Scalars, views and refs never do; an
 * unknown type is assumed to.
 */
function store_may_call(t: Type | undefined): boolean {
	if (!t?.name) return true;
	if (t.is_view || t.is_ref) return false;
	return !(SCALAR_TYPES.includes(t.name) && !t.is_array);
}

function is_clean_scalar_type(t: {
	name?: string;
	is_array?: boolean;
	is_view?: boolean;
	is_ref?: boolean;
	is_nullable?: boolean;
}): boolean {
	return (
		!!t.name &&
		SCALAR_TYPES.includes(t.name) &&
		!t.is_array &&
		!t.is_view &&
		!t.is_ref &&
		!t.is_nullable
	);
}

/**
 * Nesting-complete loop body for region checks (ASM_PLAN_5 soundness hole:
 * the lru receipt). The bracket's dynamic execution is NOT just the natural
 * loop: a `break` path escapes the body without reaching the latch, yet its
 * blocks execute INSIDE the bracket (the lru receipt: the sh-loop sits on
 * the find-loop's break path — the outer borrow tested the sh-loop's
 * induction dead and destroyed it mid-bracket). The region set is therefore
 * the analyzed body PLUS a backward closure from the loop's exits that
 * stops at the header and admits only header-dominated blocks:
 *
 * - break-path blocks are dominated by the header and flow to an exit —
 *   folded (they execute during the bracket);
 * - the exit blocks themselves stay OUT: they hold the post-loop
 *   statements (real calls, receiver writes, x4–x8 use are all legal
 *   there — the pin is dead). Names boundary-live at an exit are refused
 *   transitively instead — analyze_ranges makes every name live-out of a
 *   body block a member of that block, and the exit's live-in is the
 *   union of its preds' live-out;
 * - post-loop siblings of an ENCLOSING loop are dominated by this header
 *   but flow away from the exits — never walked (the D4 receipt: the
 *   previous dominance+reach characterization folded si2/D5 and the
 *   `ensure` tail into the mi loop's region through the enclosing
 *   back-edge, and a real call inside a folded sibling refused the mi
 *   entry although the bracket never executes those blocks);
 * - exit-less nested loops (`while true` with no break) never reach latch
 *   or exit — folded explicitly from the loop list (dominated, no exits).
 *
 * Both region uses stay sound with the tight body: borrowed occupants
 * round-trip through their home slot for exactly the bracket, and a
 * receiver pin's pre-seeded cache dies with the bracket, so foreign writes
 * outside it cannot corrupt it.
 */
function region_loop_blocks(
	cfg: FunctionCfg,
	dominance: DominanceResult,
	header: number,
	analyzed: Set<number>,
	all_loops: { header: number; blocks: Set<number>; exits: number[] }[],
): Set<number> {
	const body = new Set<number>(analyzed);
	// Backward closure from the exits: every header-dominated block that can
	// reach an exit without re-passing the header executes during the
	// bracket. Seeded with the exit-side successors of the body (so the
	// closure covers break paths), but only their PREDS are added: the exit
	// blocks themselves hold the POST-LOOP statements (real calls, receiver
	// writes, x4–x8 use — all legal after the bracket; the pin is dead
	// there), and names boundary-live at an exit are already refused
	// transitively — analyze_ranges makes every name live-out of a body
	// block a member of that block, and the exit's live-in is the union of
	// its preds' live-out.
	const stack: number[] = [];
	for (const b of analyzed) {
		for (const s of cfg.blocks[b].succs) {
			if (!analyzed.has(s) && dominance.reachable[s]) stack.push(s);
		}
	}
	while (stack.length > 0) {
		const b = stack.pop()!;
		for (const p of cfg.blocks[b].preds) {
			if (!dominance.reachable[p] || body.has(p) || p === header) continue;
			if (!dominance.dom[p]?.has(header)) continue;
			body.add(p);
			stack.push(p);
		}
	}
	// Exit-less nested loops: their blocks reach neither latch nor exit.
	for (const other of all_loops) {
		if (other.header === header) continue;
		if (other.exits.length > 0) continue;
		if (!dominance.dom[other.header]?.has(header)) continue;
		for (const b of other.blocks) body.add(b);
	}
	return body;
}

/**
 * Scratch-set pool (ASM_PLAN_6): the caller-saved registers with NO role in
 * any emission path a call-free loop can exercise. A call-free loop cannot
 * marshal calls (args ride x0–x7, sret x8 — all call-side), the allocator's
 * pools are x12–x15/x23–x28, loop promotion takes x16/x17, staging and tree
 * eval stay in x0–x3/x9–x11, and the raw accessor bodies (Buffer load/store
 * family, BigInt get/set/get_at/set_at/data_ptr, mul_wide_hi) confine
 * themselves to x0–x3 — so x4–x8 appear nowhere. Offered x8-first; a loop
 * proves eligibility with the scratch scan in the region section below
 * (statement-shape gate + `inline_call_scratch_safe` per accessor call).
 */
export const NIR_SCRATCH_X = ["x8", "x7", "x6", "x5", "x4"];

/** Hosted value expression of one NIR statement (null for control kinds). */
function hosted_nir_expr(s: NirStmt): NirExpr | null {
	switch (s.kind) {
		case "declare":
			return s.decl.init;
		case "assign":
			return s.rhs;
		case "return":
			return s.value;
		case "eval":
			return s.expr;
		default:
			return null;
	}
}

/** Foldable term text of a NIR leaf: an identifier name, or a non-negative
 *  integer literal that stays inside the aarch64 add-immediate range once
 *  scaled (`pin + imm*8`). */
function nir_leaf_text(leaf: NirExpr): string | null {
	if (leaf.kind !== "leaf") return null;
	if (leaf.name) return leaf.name;
	const v = (leaf.node as unknown as { value?: unknown }).value;
	return typeof v === "string" && /^\d+$/.test(v) && Number(v) <= 511 ? v : null;
}

/** The two term texts of a pure `+` chain over an AST tree (the
 *  checker-hoisted `_param_N` initializers — allocations never lower to
 *  NIR, so their chains are analyzed on the AST). Null unless the chain
 *  has exactly two foldable terms. */
function ast_pair_terms(root: BaseNode): string[] | null {
	const terms: string[] = [];
	const walk = (n0: BaseNode): boolean => {
		let n = n0;
		while ((n as unknown as { value?: BaseNode }).value && n.node_type === "grouped") {
			n = (n as unknown as { value: BaseNode }).value;
		}
		if (n.node_type === "op") {
			const op = n as unknown as {
				op?: string;
				left_value?: BaseNode;
				right_value?: BaseNode;
			};
			if (op.op !== "+" || !op.left_value || !op.right_value) return false;
			return walk(op.left_value) && walk(op.right_value);
		}
		if (n.node_type !== "value") return false;
		const v = (n as unknown as { value?: unknown }).value;
		if (typeof v !== "string") return false;
		if (/^\d+$/.test(v)) {
			if (Number(v) > 511) return false;
			terms.push(v);
			return true;
		}
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return false;
		if (v === "true" || v === "false" || v === "self") return false;
		terms.push(v);
		return true;
	};
	if (!walk(root)) return null;
	return terms.length === 2 ? terms : null;
}

/** Every method-call expr in the statement tree, keyed by its AST access
 *  node → the NIR index-argument expr. The plan's NIR view carries the VN
 *  spine rewrites (`temp + induction`) even under mutate=false, where the
 *  AST still shows the raw `_param_N` leaf — this is what makes the
 *  base-fold decomposition plan-visible. */
function collect_nir_index_args(stmts: readonly NirStmt[], into: Map<unknown, NirExpr>): void {
	const walk_stmt = (s: NirStmt): void => {
		const e = hosted_nir_expr(s);
		if (e) walk_expr(e);
		switch (s.kind) {
			case "while":
				if (s.cond) walk_expr(s.cond);
				if (s.update) walk_stmt(s.update);
				walk_stmts(s.body);
				return;
			case "for":
				if (s.list) walk_expr(s.list);
				if (s.update) walk_stmt(s.update);
				walk_stmts(s.body);
				return;
			case "if":
				walk_expr(s.cond);
				walk_stmts(s.then_branch);
				walk_stmts(s.else_branch);
				return;
			case "switch_match":
				if (s.scrutinee) walk_expr(s.scrutinee);
				for (const a of s.arms) {
					if (a.condition) walk_expr(a.condition);
					walk_stmts(a.branch);
				}
				if (s.otherwise) walk_stmts(s.otherwise);
				return;
			default:
				return;
		}
	};
	const walk_stmts = (list: readonly NirStmt[]): void => {
		for (const s of list) walk_stmt(s);
	};
	const walk_expr = (e: NirExpr): void => {
		switch (e.kind) {
			case "method_call":
				into.set(e.node, e.facts.args[0] ?? null);
				walk_expr(e.receiver);
				for (const a of e.facts.args) walk_expr(a);
				return;
			case "call":
				for (const a of e.facts.args) walk_expr(a);
				return;
			case "binary":
				walk_expr(e.left);
				walk_expr(e.right);
				return;
			case "wrap":
				if (e.inner) walk_expr(e.inner);
				return;
			case "path":
				walk_expr(e.receiver);
				return;
			case "flow":
				if (e.scrutinee) walk_expr(e.scrutinee);
				return;
			default:
				return;
		}
	};
	walk_stmts(stmts);
}

/**
 * Comment-stripped aarch64 text of a raw-only method body, or null when the
 * body has any non-raw statement, matched no aarch64 arm (a C/companion
 * path emits a real call), or is a companion-C (`#c`) block.
 */
function raw_only_asm(func: FunctionNode): string | null {
	let asm = "";
	let saw_arm = false;
	for (const stmt of func.statements ?? []) {
		if ((stmt as unknown as { node_type?: string }).node_type !== "raw") return null;
		const raw = stmt as unknown as { value?: string; is_c?: boolean };
		const code = raw.value ?? "";
		if (!code) continue;
		if (raw.is_c) return null;
		asm += (asm ? "\n" : "") + code;
		saw_arm = true;
	}
	if (!saw_arm) return null;
	return asm
		.split("\n")
		.map((l) => l.replace(/\/\/.*$/, ""))
		.join("\n");
}

/**
 * Whether ONE inline accessor call's expansion can never touch x4–x8. The
 * expansion is either the raw body (spliced verbatim, with the x19→x0
 * rewrite or an x19/x0-only prologue) or the buffer pipeline's indexed
 * form (x0–x3 + x9) — both escape the scan only through the raw text.
 * Refusals: non-raw bodies (arbitrary emission), >4 params (call-site
 * staging reaches x4+), mv-element/string-element Buffers and
 * Array_string accessors (their specializations emit x4/x20-pair
 * sequences), and any body text that mentions a scratch register.
 */
function inline_call_scratch_safe(
	target: BaseNode | undefined,
	acc: { name?: string; mangled_name?: string },
	status: BuildStatus | undefined,
): boolean {
	if (!status) return false;
	// A heap array's inline at/set uses x9 and x0–x3 only.
	if (pinnable_array_access(target, { node_type: "access_func", name: acc.name })) return true;
	let type_name = target ? type_from_value_node(target)?.name : undefined;
	if (
		!type_name &&
		target?.node_type === "value" &&
		(target as ValueNode).value === "self" &&
		status.current_struct
	) {
		type_name = status.current_struct.name;
	}
	if (!type_name) return false;
	const struct = status.structs.find((s) => s.name === type_name);
	if (!struct) return false;
	if (
		owning_buffer_element_aarch64(struct, status) ||
		owning_buffer_is_string_elem_aarch64(struct)
	) {
		return false;
	}
	const func = struct.functions.find(
		(f) =>
			f.is_inline &&
			f.name === acc.name &&
			(acc.mangled_name ? mangled_label(f, struct.name) === acc.mangled_name : true),
	);
	if (!func) return false;
	if (struct.name === "Array_string" && ["at", "set", "first", "at_end"].includes(acc.name ?? "")) {
		return false;
	}
	if (func.params.length > 4) return false;
	const asm = raw_only_asm(func);
	if (asm === null) return false;
	return !/\bx[4-8]\b/.test(asm);
}

/**
 * Statement-granularity liveness walk. Per reachable block: start from the
 * block's live-out, fold the terminator, then walk statements BACKWARD —
 * at each statement the current set IS live-after, defs cut it, reads add
 * to it, barriers reset it to the universe. Defs interfere with the
 * live-after set; call/barrier statements mark everything live across
 * them as crossing. Params get virtual defs at function entry.
 *
 * A statement whose only "call" is an inline method with a call-free body
 * (tranche F's `tree_is_call_free` verdict — e.g. BigInt `mul_wide_hi`)
 * is NOT a crossing point: its expansion stays in x0-x9 and never issues
 * `bl`. Requires `status` for the struct lookup; without it every
 * has_call statement crosses (conservative).
 */
export function analyze_ranges(
	cfg: FunctionCfg,
	status?: BuildStatus,
	vector_loops?: ReadonlySet<BaseNode>,
): RangeAnalysis {
	const crossing = (node: BaseNode | undefined): boolean => {
		if (!status || !node) return true;
		return !tree_is_call_free(node, status, new Set());
	};
	const facts = new Map<string, RangeFacts>();
	const adj = new Map<string, Set<string>>();
	const facts_of = (name: string): RangeFacts => {
		let f = facts.get(name);
		if (!f) {
			f = { reads: 0, crosses_call: false, loop_blocked: false, ext_blocked: false };
			facts.set(name, f);
		}
		return f;
	};
	const add_edge = (a: string, b: string): void => {
		if (a === b) return;
		let sa = adj.get(a);
		if (!sa) {
			sa = new Set();
			adj.set(a, sa);
		}
		sa.add(b);
		let sb = adj.get(b);
		if (!sb) {
			sb = new Set();
			adj.set(b, sb);
		}
		sb.add(a);
	};
	const reach = reachable_blocks(cfg);
	const liveness = analyze_liveness(cfg);
	// Names whose stores can emit calls the NIR expression never shows: an
	// owned string declared from a literal is strdup'd (malloc + memcpy), and
	// rewriting a string/struct frees the old value. A declare or assign of
	// one is a call point, so a scalar living across it must not sit in a
	// caller-saved register (receipt: `var flag = false; var s = ""` put
	// flag in x12, and the strdup's `bl _malloc` clobbered it before the
	// `if flag` test).
	const heap_names = new Set<string>();
	for (const p of cfg.params) if (store_may_call(p.type)) heap_names.add(p.name);
	for (const b of cfg.blocks) {
		for (const s of b.stmts) {
			// A loop item binds an element (`for ref x of names`): rewriting
			// it strdups the new string and frees the displaced one, just
			// like a declared heap local (receipt: the loop counter sat in
			// x12 across `x = "cc"` and memcpy clobbered it).
			if (s.op === "loop_item") {
				const item_type = (s.node as { item?: { type?: Type } } | undefined)?.item?.type;
				if (store_may_call(item_type)) heap_names.add(s.name);
				continue;
			}
			if (s.op !== "declare") continue;
			const decl_type = (s.node as { type?: Type } | undefined)?.type;
			if (store_may_call(decl_type)) heap_names.add(s.name);
		}
	}
	const hidden_call = (s: FlatStmt): boolean =>
		(s.op === "declare" && heap_names.has(s.name)) ||
		(s.op === "assign" && s.defs.some((d) => heap_names.has(d)));
	/** name → CFG blocks where the name is live at the boundary or defined
	 *  (conservative per-block membership for region-scoped allocation). */
	const block_members = new Map<string, Set<number>>();
	const member_of = (name: string, id: number): void => {
		let s = block_members.get(name);
		if (!s) {
			s = new Set();
			block_members.set(name, s);
		}
		s.add(id);
	};
	for (const b of cfg.blocks) {
		if (!reach[b.id]) continue;
		for (const v of liveness.live_in[b.id]) member_of(v, b.id);
		for (const v of liveness.live_out[b.id]) member_of(v, b.id);
		let live = new Set(liveness.live_out[b.id]);
		const mark_crossing = (names: Iterable<string>): void => {
			for (const v of names) facts_of(v).crosses_call = true;
		};
		if (b.term.t === "branch" || b.term.t === "return") {
			const t = b.term;
			const has_real_call =
				t.barrier ||
				(t.has_call && crossing(t.t === "branch" ? t.cond?.node : (t.value?.node as BaseNode)));
			if (has_real_call) {
				mark_crossing(live);
				mark_crossing(t.reads);
			}
			for (const r of t.reads) {
				facts_of(r).reads++;
				live.add(r);
			}
		}
		for (let i = b.stmts.length - 1; i >= 0; i--) {
			const s = b.stmts[i];
			if (s.barrier || (s.has_call && crossing(s.node)) || hidden_call(s)) {
				mark_crossing(live);
				mark_crossing(s.reads);
			}
			// live-before = (live-after − defs) ∪ reads: a statement that
			// reads what it writes (`n = n * 16 + d`) keeps it live above.
			// Each def still interferes with the statement's own reads (the
			// emitters may write the target before the last operand read).
			for (const r of s.reads) facts_of(r).reads++;
			for (const d of s.defs) {
				for (const v of live) add_edge(d, v);
				for (const r of s.reads) add_edge(d, r);
				live.delete(d);
				member_of(d, b.id);
			}
			for (const r of s.reads) live.add(r);
			if (s.barrier) live = new Set(cfg.names);
		}
		if (b.id === cfg.entry) {
			// Virtual param defs at function entry: a param's register is
			// written in the prologue, so it interferes with everything
			// live at entry (including other params).
			for (const p of cfg.params) {
				for (const v of live) add_edge(p.name, v);
				live.delete(p.name);
			}
		}
	}
	// Loop-header gate for the caller-saved pool.
	const dominance = analyze_dominance(cfg);
	const loops = analyze_loops(cfg, dominance);
	for (const loop of loops.loops) {
		for (const v of liveness.live_in[loop.header]) {
			facts_of(v).loop_blocked = true;
		}
	}
	// Caller-saved gate: only loops that host or enclose a vector-plannable
	// loop (`vector_loops`) clobber x11-x15, so only names live
	// into THEIR headers are kept off the pool. Without the set, or when a
	// vector loop is not one of this CFG's headers, every loop gates (the
	// conservative plan-time model: any loop might vectorize).
	let per_loop = vector_loops !== undefined;
	if (vector_loops) {
		const header_nodes = new Set(cfg.loop_headers.values());
		for (const n of vector_loops) {
			if (!header_nodes.has(n)) per_loop = false;
		}
	}
	for (const loop of loops.loops) {
		if (per_loop && !vector_loops!.has(cfg.loop_headers.get(loop.header)!)) continue;
		for (const v of liveness.live_in[loop.header]) {
			facts_of(v).ext_blocked = true;
		}
	}
	return {
		facts,
		adj,
		block_members,
		loop_list: loops.loops.map((l) => ({
			header: l.header,
			blocks: new Set(l.blocks),
			exits: [...l.exits],
		})),
		liveness,
		dominance,
	};
}

/**
 * Plan register assignments for a function body. Eligibility mirrors
 * plan_function_promotions (traffic-driven); assignment differs:
 * statement-granularity interference lets non-overlapping int ranges
 * SHARE registers, and call-free-contained int ranges may take the
 * caller-saved x12-x15 extension pool instead of spending a callee-saved
 * register (and its prologue save).
 */
/**
 * Float candidates belonging to a planned SLP pair walk first (their
 * lane-0 members must reach the d-pool before singles eat the budget);
 * every other candidate keeps its sorted order. Pair lane-1 members are
 * dropped (they take no register).
 */
function slp_pairs_ordered(
	candidates: Candidate[],
	partner_of: Map<string, string> | undefined,
): Candidate[] {
	if (!partner_of || partner_of.size === 0) return candidates;
	const pairs: Candidate[] = [];
	const rest: Candidate[] = [];
	for (const c of candidates) {
		if (partner_of.has(c.name)) pairs.push(c);
		else rest.push(c);
	}
	return [...pairs, ...rest];
}

export function plan_nir_registers(
	func: {
		params: { name: string; type: Type; is_variadic?: boolean }[];
		statements: BaseNode[];
	},
	nir: NirFunction,
	options?: NirRegisterPlanOptions,
): NirRegisterPlan {
	const exclude_ext_pool = options?.exclude_ext_pool === true;
	const allocs = new Map<string, string>();
	const callee_saved = new Set<string>();
	const pinned = new Set<string>();
	const site_allocs = new Map<string, { name: string; reg: string }>();

	// Stage 3 (decl-site disambiguation): every source name declared more
	// than once anywhere in the lowered body — sibling-loop consts, shadow
	// redeclares, same-named locals across arms — is renamed per declare
	// site (`name@N`), so each site gets its own live range, interference
	// edges and register instead of being excluded wholesale. Uniquely
	// declared names bind identity: the versioned view is byte-equal to the
	// original lowering and the plan keys stay source names. Kill-switch
	// off restores the stage-2 wholesale exclusion.
	const source_decl_counts = analyze_traffic(nir).decl_counts;
	const multi = nir_site_promotion_enabled()
		? new Set([...source_decl_counts.entries()].filter(([, c]) => c > 1).map(([n]) => n))
		: new Set<string>();
	const { renamed, sites } = version_function(nir, multi);
	const traffic = analyze_traffic(renamed);

	const address_taken = new Set<string>();
	for (const [name, info] of traffic.variables) {
		if (info.address_taken) address_taken.add(name);
	}
	const param_names = new Set(func.params.map((p) => p.name));
	const excluded = (name: string): boolean => !!options?.exclude_params?.has(name);

	const cfg = build_cfg(renamed);
	const analysis = analyze_ranges(cfg, options?.status, options?.vector_loops);
	const { facts, adj } = analysis;

	// Source name → every key it owns in the renamed view (see
	// NirRegisterPlan.source_keys). Every declare contributes its key; a
	// uniquely-declared name's key IS its plain name.
	const source_keys = new Map<string, string[]>();
	const add_key = (source: string, key: string): void => {
		const list = source_keys.get(source);
		if (list) list.push(key);
		else source_keys.set(source, [key]);
	};
	for (const decl of traffic.decls) {
		const site = sites.get(decl.name);
		add_key(site?.source ?? decl.name, decl.name);
	}

	// Writes are collected over the RENAMED body so every target carries its
	// decl-site key: the raw lowering's targets are plain names, and a
	// shadowed site checked against them looks never-written (the
	// shadowed-local regression the bar's first landing caught — the outer
	// site was admitted and the shadow's writes landed in its register).
	const body_writes = collect_nir_assign_targets(renamed.body);

	const candidates: Candidate[] = [];
	for (const decl of traffic.decls) {
		if (!is_clean_scalar_type({ name: decl.type_name, ...decl.modifiers })) continue;
		// An element/instance BORROW's slot holds a pointer to the aliased
		// slot — a promoted "value" is the entry-time pointer and every use
		// must go through the slot + deref chain (see DeclEntry.ref_binding).
		if (decl.ref_binding) continue;
		const key = decl.name;
		const site = sites.get(key);
		const source = site?.source ?? key;
		// A declare inside a nested_func is its own compilation unit — the
		// nested build plans (and binds) its own body; the enclosing plan
		// never grants it a register.
		if (site?.nested) continue;
		// Kill-switch off: names declared more than once are excluded
		// wholesale, exactly as in stage 2.
		if (!nir_site_promotion_enabled() && (source_decl_counts.get(source) ?? 0) > 1) continue;
		// A declare sharing a parameter's name (shadowing or not) keeps the
		// conservative exclusion — the pre-stage-3 model never promoted
		// either name there.
		if (param_names.has(source)) continue;
		if (traffic.ref_arg_names.has(key)) continue;
		if (address_taken.has(key)) continue;
		const r = traffic.variables.get(key);
		if (!r || r.reads < 1) continue;
		const is_float = ALL_FLOAT_TYPES.includes(decl.type_name);
		const f = facts.get(key);
		const loop_invariant_hot =
			!is_float &&
			f !== undefined &&
			f.loop_blocked &&
			r.weighted_reads >= LOOP_INVARIANT_MIN_WEIGHT &&
			!body_writes.has(key);
		if (r.reads < MIN_READS && !loop_invariant_hot) {
			// Low-read extension: int locals only, caller-saved-only, and
			// only with a provably call-free, loop-free-contained range.
			if (is_float) continue;
			if (!f || f.reads < 1 || f.crosses_call || f.ext_blocked) continue;
			candidates.push({
				name: key,
				reads: r.reads,
				weight: r.weighted_reads,
				type_name: decl.type_name,
				caller_only: true,
			});
			continue;
		}
		if (!is_float) {
			// Int candidates must have at least one live-range position in
			// the root body — reads that exist only inside nested functions
			// (separate compilation units) are not promotable here.
			if (!f || f.reads < 1) continue;
		}
		candidates.push({
			name: key,
			reads: r.reads,
			weight: r.weighted_reads,
			type_name: decl.type_name,
			caller_only: false,
		});
	}
	for (const param of func.params) {
		if (param.is_variadic) continue;
		if (excluded(param.name)) continue;
		if (!is_clean_scalar_type(param.type)) continue;
		// Source-name counts (not the renamed view's): a param whose name is
		// declared anywhere in the body stays excluded, exactly as before.
		if ((source_decl_counts.get(param.name) ?? 0) !== 0) continue;
		if (traffic.ref_arg_names.has(param.name)) continue;
		if (address_taken.has(param.name)) continue;
		const r = traffic.variables.get(param.name);
		if (!r || r.reads < MIN_READS) continue;
		if (!ALL_FLOAT_TYPES.includes(param.type.name ?? "")) {
			const f = facts.get(param.name);
			if (!f || f.reads < 1) continue;
		}
		candidates.push({
			name: param.name,
			reads: r.reads,
			weight: r.weighted_reads,
			type_name: param.type.name,
			caller_only: false,
		});
	}
	// The region computation (below) runs even with no candidates: a
	// function whose locals never promote still has borrowable pool
	// registers for its loops' receiver pins.
	const no_candidates = candidates.length === 0;

	// Hottest first — same ranking the legacy pass and the benchmarks
	// were tuned around (raw reads, then loop-weighted, V8 stable sort).
	candidates.sort((a, b) => b.reads - a.reads || b.weight - a.weight);

	// Field-pair SLP (ASM_PLAN_4): the function-level hint plan over the
	// AST (eligible = unrenamed float candidates). The lane-1 member of
	// each pair is REMOVED from the candidate walk — it lives in vN.d[1],
	// slot-synced by the emission fuses — and the walk pairs its partner
	// into (dN, dN+1) with dN+1 blocked (floats never share registers, so
	// skipping the slot index is the whole block).
	//
	// Call-free gate (foreign-sqrt nbody receipt — see loop_promotion.ts):
	// a non-call-free function forces scalar emission somewhere, and a
	// scalar dN write zeroes the partner lane. Only plan pairs when the
	// whole function body is call-free.
	const slp_pairs: { a: string; b: string; vreg: string }[] = [];
	let slp_partner_of: Map<string, string> | undefined;
	let slp_lane_of: Map<string, string> | undefined;
	const func_call_free =
		options?.status !== undefined &&
		func.statements.every((st) => tree_is_call_free(st, options.status!, new Set()));
	if (slp_pair_enabled() && options?.status && func_call_free) {
		const float_names = new Set(
			candidates
				.filter((c) => ALL_FLOAT_TYPES.includes(c.type_name) && !sites.has(c.name))
				.map((c) => c.name),
		);
		const plan = slp_pair_hints(func.statements, options.status);
		// Register only the pairs whose BOTH members are this allocator's
		// candidates; the rest (e.g. loop-body consts below the read bar)
		// stay unregistered for the loop promotion to claim.
		const registrable = plan.pairs.filter(([a, b]) => float_names.has(a) && float_names.has(b));
		slp_partner_of = new Map(registrable);
		slp_lane_of = new Map(registrable.map(([a, b]) => [b, a]));
	}

	// Register → EVERY name sharing it. Sharing means several names live
	// in one physical register, so a single name→reg map would forget the
	// earlier occupants and let an interfering latecomer slip in (the
	// fannkuch-redux corruption the benchmark receipt caught: p0 and
	// flips overlapped through a chain of non-interfering sharers).
	const held = new Map<string, Set<string>>();
	const occupants_of = (reg: string): Set<string> => {
		let s = held.get(reg);
		if (!s) {
			s = new Set();
			held.set(reg, s);
		}
		return s;
	};
	let d_used = 0;
	let x_callee_used = 0;
	// Float pairs walk FIRST (each consumes two d-slots), then everything
	// else in sorted order — the int side's relative order (and therefore
	// its allocations) is unchanged.
	const pair_first = slp_pairs_ordered(candidates, slp_partner_of);
	// Loop-carried names whose callee-pool attempt failed retry the ext
	// pool AFTER every other candidate (appended to the iteration — a
	// for-of over a growing array visits the new tail).
	const order = no_candidates ? [] : [...pair_first];
	const ext_overflow = new Set<string>();
	for (const c of order) {
		// The lane-1 member of a planned pair gets NO register — it lives
		// in its partner's vN.d[1] (slot-synced by the emission fuses).
		if (slp_lane_of?.has(c.name)) continue;
		if (ALL_FLOAT_TYPES.includes(c.type_name)) {
			// Float side: legacy allocation, byte-stable with the old pass.
			if (d_used >= MAX_D_REGS) continue;
			const partner = slp_partner_of?.get(c.name);
			if (partner !== undefined && d_used + 1 < MAX_D_REGS) {
				// Pair: a in dN (lane 0), dN+1 blocked for the lane. The
				// lane rides callee_saved so an inline expansion's own loop
				// promotion (which clears register_allocations) cannot
				// hand it to its own local and zero the lane.
				const reg = D_POOL[d_used];
				const lane = D_POOL[d_used + 1];
				allocs.set(c.name, reg);
				const site = sites.get(c.name);
				if (site) site_allocs.set(c.name, { name: site.source, reg });
				occupants_of(reg).add(c.name);
				callee_saved.add(reg);
				callee_saved.add(lane);
				slp_pairs.push({ a: c.name, b: partner, vreg: `v${reg.slice(1)}` });
				d_used += 2;
				continue;
			}
			if (d_used >= MAX_D_REGS) continue;
			const reg = D_POOL[d_used++];
			allocs.set(c.name, reg);
			const site = sites.get(c.name);
			if (site) site_allocs.set(c.name, { name: site.source, reg });
			occupants_of(reg).add(c.name);
			callee_saved.add(reg);
			continue;
		}
		const f = facts.get(c.name);
		if (!f) continue;
		const pinned_name = param_names.has(c.name);
		const caller_eligible = !pinned_name && !f.crosses_call && !f.ext_blocked && !exclude_ext_pool;
		if (c.caller_only && !caller_eligible) continue;
		// Caller-saved first (no prologue cost, keeps callee regs for loops
		// and Buffer caches), then callee-saved. Every non-caller_only int
		// candidate cleared the traffic MIN_READS bar and has >= 1 root
		// read, so the callee pool is always an option; the
		// distinct-register cap below bounds how many fresh callee slots
		// the pass may claim.
		// A loop-carried name tries the callee pool first: the ext pool is
		// the only home of call-free CONTAINED temporaries (caller_only
		// candidates can't go callee), so a carried name taking it first
		// strands an in-loop temp in a frame slot (spectral-norm's t2). The
		// ext pool is its overflow once the callee cap is reached.
		const carried = f.loop_blocked && !c.caller_only;
		const overflow_pass = ext_overflow.has(c.name);
		const pool_order = overflow_pass
			? CALLER_SAVED_EXT_X
			: carried
				? CALLEE_SAVED_X
				: [
						...(caller_eligible ? CALLER_SAVED_EXT_X : []),
						...(c.caller_only ? [] : CALLEE_SAVED_X),
					];
		for (const reg of pool_order) {
			const occupants = occupants_of(reg);
			const is_callee = CALLEE_SAVED_X.includes(reg);
			if (occupants.size === 0) {
				const callee_cap = nir_callee_pool_extended() ? MAX_X_CALLEE : 4;
				if (is_callee && x_callee_used >= callee_cap) continue;
				allocs.set(c.name, reg);
				{
					const site = sites.get(c.name);
					if (site) site_allocs.set(c.name, { name: site.source, reg });
				}
				occupants.add(c.name);
				if (pinned_name) pinned.add(c.name);
				if (is_callee) {
					x_callee_used++;
					callee_saved.add(reg);
				}
				break;
			}
			// Sharing: the newcomer must be non-pinned and must not
			// interfere with ANY current occupant (nor may an occupant be
			// a pinned param — its prologue init is unconditional).
			if (pinned_name) continue;
			let blocked = false;
			for (const occupant of occupants) {
				if (param_names.has(occupant) || adj.get(c.name)?.has(occupant)) {
					blocked = true;
					break;
				}
			}
			if (blocked) continue;
			allocs.set(c.name, reg);
			{
				const site = sites.get(c.name);
				if (site) site_allocs.set(c.name, { name: site.source, reg });
			}
			occupants.add(c.name);
			break;
		}
		if (carried && !overflow_pass && caller_eligible && !allocs.has(c.name)) {
			ext_overflow.add(c.name);
			order.push(c);
		}
	}
	// ------------------------------------------------------------------
	// Region-scoped pool claims (ASM_PLAN_5): pool registers whose every
	// function-wide occupant is dead throughout a loop's blocks are FREE
	// inside that loop. The emitter borrows them around the loop body
	// (spilling/restoring the displaced occupants through their slots) —
	// the register then serves as a region-pinned Buffer data pointer, so
	// the receiver-path derivation runs once per LOOP instead of once per
	// iteration. Occupant liveness membership is from the same renamed
	// CFG the assignment used; occupants without a resolvable source name
	// refuse the register (the emitter's spill needs their slots).
	const region_free: {
		node: BaseNode;
		pins: {
			reg: string;
			displaced: { name: string; key: string; type_name: string }[];
			dead: string[];
			/** Base-folded addressing (ASM_PLAN_6): scratch registers holding
			 *  `pin + base*8` at bracket entry — the accessor staging emits
			 *  `base + var` indexes straight off these with the bare var. */
			folds: { base: string; reg: string }[];
		}[];
		vars: {
			reg: string;
			name: string;
			key?: string;
			type_name: string;
			displaced: { name: string; key: string; type_name: string }[];
			dead: string[];
		}[];
		/** Loop inductions (ASM_PLAN_7 tranche 2) — see NirRegisterPlan. */
		inds: {
			reg: string;
			name: string;
			type_name: string;
			dead: string[];
		}[];
		receivers: { key: string; node: BaseNode; call: BaseNode }[];
		/** The scratch-set scan verdict for this loop's region (statement
		 *  shapes + per-accessor inline_call_scratch_safe): the loop's
		 *  emission provably never touches x4–x8. Published so the emitter
		 *  can draw an emit-time fallback receiver hoist from NIR_SCRATCH_X
		 *  when a planned pin register is refused (tranche 3). Always true
		 *  for scratch-path entries (their resolution gates on it). */
		scratch_ok: boolean;
	}[] = [];
	/** Scratch candidates (ASM_PLAN_6): pool-exhausted call-free loops whose
	 *  scan passed. Resolved to entries after the walk so an outer loop
	 *  containing another candidate can defer its scratch registers to the
	 *  inner (hotter) loop. */
	const scratch_pending: {
		node: BaseNode;
		region_blocks: Set<number>;
		receiver_count: number;
		receiver_folds: Map<string, { base: string; reg: string }[]>;
		receivers: { key: string; node: BaseNode; call: BaseNode }[];
		/** Loop inductions (ASM_PLAN_7 tranche 2): scratch registers are
		 *  assigned at push time (after the receiver pins and fold regs);
		 *  the resolution below passes them through with the pins. */
		inds: { reg: string; name: string; type_name: string; dead: string[] }[];
	}[] = [];
	// Resident-kernel pin reservation (value-level lane allocator): the
	// kernel's preheader and per-group pins hold buffer POINTERS in
	// x11/x12/x13/x15 across its whole enclosing loop. Occupy them with
	// sentinel bindings so every downstream claim system — the region pool's
	// occupancy/borrow scan and the emit-side bracket's used-set — refuses
	// them (a bracket "share proof" against the kernel temps' contained
	// ranges is vacuous where the pins are live).
	if (exclude_ext_pool) {
		allocs.set("__neon_pin_0", "x11");
		allocs.set("__neon_pin_1", "x12");
		allocs.set("__neon_pin_2", "x13");
		allocs.set("__neon_pin_3", "x14"); // second-group vector index
		allocs.set("__neon_pin_4", "x15");
	}
	if (region_pool_enabled()) {
		const reg_occupants = new Map<string, string[]>();
		for (const [name, reg] of allocs) {
			if (!CALLEE_SAVED_X.includes(reg) && !CALLER_SAVED_EXT_X.includes(reg)) continue;
			const list = reg_occupants.get(reg);
			if (list) list.push(name);
			else reg_occupants.set(reg, [name]);
		}
		/** AST access node → the NIR index-argument expr (post VN-splice:
		 *  the plan's NIR view carries the `temp + induction` rewrite even
		 *  under mutate=false, where the AST still shows the raw `_param_N`
		 *  leaf). Built once per function. */
		const nir_index_args = new Map<unknown, NirExpr>();
		collect_nir_index_args(renamed.body, nir_index_args);
		for (const loop of analysis.loop_list) {
			const node = cfg.loop_headers.get(loop.header);
			if (!node) continue;
			// Nesting-complete body (see region_loop_blocks): the analyzed
			// set can miss nested blocks, and every check below must see
			// them — a nested-live occupant or a nested foreign write is
			// otherwise invisible to the outer bracket.
			const region_blocks = region_loop_blocks(
				cfg,
				analysis.dominance,
				loop.header,
				loop.blocks,
				analysis.loop_list,
			);
			const decl_types = new Map<string, string>();
			for (const d of traffic.decls) decl_types.set(d.name, d.type_name);
			// Region-free registers: enumerated ONCE in pool order (callee
			// first — prologue-paid, call-proof — then the caller-saved
			// extension pool, zero prologue cost but only sound in loops
			// with no real call). The first `receiver_count` serve as
			// receiver pins (the tranche-1..4 behavior — same order, same
			// choice); the rest host region-scoped source variables.
			const free_regs: {
				reg: string;
				displaced: { name: string; key: string; type_name: string }[];
				dead: string[];
			}[] = [];
			for (const reg of [...CALLEE_SAVED_X, ...CALLER_SAVED_EXT_X]) {
				const occupants = reg_occupants.get(reg) ?? [];
				// Unoccupied registers are trivially borrowable (nothing to
				// spill); occupied ones need EVERY occupant dead in the loop
				// (block-membership disjointness from the same renamed CFG
				// the assignment used — a boundary-live occupant is a member
				// of a loop block and refuses the register).
				//
				// Shared registers (N non-interfering ranges, N values) borrow
				// through a SINGLE home slot — the first plain occupant's. At
				// most one occupant can need the entry value after the loop (a
				// second live-across occupant would be live at the same
				// boundary point and interfere with the first, so it cannot
				// share the register — and any boundary-live occupant is a
				// member and refuses above). The entry spill therefore saves
				// exactly the value the exit reload must restore; every other
				// occupant is dead across the bracket, so leaving their home
				// slots untouched is coherent. (The edigits receipt's N-slot
				// spill clobbered every sharer's home with one value; the
				// single-slot round-trip is its fix.) Site-keyed occupants
				// (ambiguous identity) can never supply the home slot, but no
				// longer veto the register — only the displaced occupant's
				// slot round-trips. A register held only by site keys has no
				// home slot and stays unborrowed.
				let free = true;
				const displaced: { name: string; key: string; type_name: string }[] = [];
				const dead: string[] = [];
				for (const key of occupants) {
					const members = analysis.block_members.get(key);
					if (members && [...members].some((b) => region_blocks.has(b))) {
						free = false;
						break;
					}
					dead.push(key);
					if (displaced.length > 0) continue;
					// A site-keyed occupant (`name@N`) has no home slot of its
					// own: the emitter spills by SOURCE name, and that slot is
					// shared with every other site of the name — one of which
					// may be live across the bracket (the rx_shift_and receipt:
					// the dead first-loop `s0`'s spill overwrote the second
					// loop's live `s0`, which the inner loop's base fold then
					// read back).
					if (sites.has(key)) continue;
					const source = key;
					const type_name = decl_types.get(key) ?? "";
					// The emitter pre-allocates an 8-byte slot for the spill;
					// anything else (floats ride d-regs; unknown types are
					// refused) cannot be round-tripped safely.
					if (!type_name || type_name === "float" || type_name === "double") continue;
					displaced.push({ name: source, key, type_name });
				}
				if (!free) continue;
				// Occupied registers need a home slot for the round-trip;
				// unoccupied ones borrow with nothing to spill.
				if (occupants.length > 0 && displaced.length === 0) continue;
				free_regs.push({ reg, displaced, dead });
			}
			// Loop receiver collection: Buffer fast-path accessor calls
			// whose receiver is a plain name or one field hop — the shapes
			// buffer_cache_key pins. Any real (non-call-free-refined) call
			// or a write of a receiver ROOT inside the loop refuses the
			// pins (the receiver cell could be reallocated).
			const receivers = new Map<string, { node: BaseNode; call: BaseNode }>();
			const length_receivers = new Map<string, { node: BaseNode; call: BaseNode }>();
			/** Roots written by something other than their own accessors. */
			const roots_rewritten = new Set<string>();
			let refuse = false;
			const seen = new Set<unknown>();
			/** Base-fold candidates (ASM_PLAN_6): the `load_int`/`store_int`
			 *  calls whose index argument may be `invariant + induction` —
			 *  resolved against the loop's writes and the NIR-spliced index
			 *  args after the refuse gate. */
			const fold_calls: { node: BaseNode; key: string }[] = [];
			const collect = (node: unknown): void => {
				if (!node || typeof node !== "object" || refuse || seen.has(node)) return;
				seen.add(node);
				if (Array.isArray(node)) {
					for (const e of node) collect(e);
					return;
				}
				if (typeof (node as { node_type?: string }).node_type !== "string") return;
				// Checker-hoisted `_param_N` allocations — they ride the
				// ACCESS node that owns the hoisted argument, not the
				// statement. Their initializers are the plan-side stand-in
				// for the emitter's forwarding map (populated only during
				// the body build): a foldable index argument that arrives
				// as a `_param_N` leaf resolves through its allocation.
				const allocs_on_node = (node as unknown as { allocations?: BaseNode[] }).allocations;
				if (Array.isArray(allocs_on_node)) {
					for (const a of allocs_on_node) {
						const decl = a as unknown as { name?: unknown; value?: BaseNode };
						if (typeof decl.name === "string" && /^_param_\d+$/.test(decl.name) && decl.value) {
							param_allocs.set(decl.name, decl.value);
						}
					}
				}
				const n = node as BaseNode;
				if (n.node_type === "access") {
					const acc = n as AccessNode;
					const call = acc.access;
					const array_name = call ? pinnable_array_access(acc.target, call) : null;
					if (array_name) {
						receivers.set(array_pin_key(array_name), { node: acc.target, call: n });
					}
					// `arr.length` on the same kind of array: a `const` word
					// at data - 8, pinned after the data pointers.
					if (
						call?.node_type === "access_field" &&
						(call as unknown as { name?: string }).name === "length" &&
						pinnable_array_access(acc.target, { node_type: "access_func", name: "at" })
					) {
						length_receivers.set(array_length_key((acc.target as ValueNode).value), {
							node: acc.target,
							call: n,
						});
					}
					if (call && call.node_type === "access_func" && BUFFER_PIN_ACCESSORS.has(call.name)) {
						const receiver = acc.target;
						const key =
							receiver && (receiver.node_type === "value" || receiver.node_type === "access")
								? plain_or_field_key(receiver)
								: null;
						if (key) {
							receivers.set(key, { node: receiver, call: n });
							if (
								(call.name === "load_int" || call.name === "store_int") &&
								(call as unknown as { params?: unknown[] }).params &&
								(call as unknown as { params: unknown[] }).params.length > 0
							) {
								fold_calls.push({ node: n, key });
							}
						}
					}
				}
				for (const v of Object.values(n)) collect(v);
			};
			/** Receiver roots written inside the loop by statements that are
			 *  NOT one of the loop's own pinned-accessor calls (whose
			 *  receiver may-defs are the accessor marshalling, not cell
			 *  writes). Any foreign write of the root refuses the key. */
			const roots_refused = new Set<string>();
			const roots_written = new Set<string>();
			/** Names defined inside the region — the induction side of a
			 *  base-fold pair must be one of these, the invariant side must
			 *  not be. */
			const loop_writes = new Set<string>();
			/** `_param_N` name → the allocation's initializer tree (see the
			 *  collection in the region walk below). */
			const param_allocs = new Map<string, BaseNode>();
			for (const bId of region_blocks) {
				const b = cfg.blocks[bId];
				if (!b) continue;
				for (const s of b.stmts) {
					// The statement's own pinned-accessor receiver roots (plus the
					// raw stable family — BigInt get/set/get_at/set_at/data_ptr
					// on a BigInt-typed receiver — whose may-defs are likewise
					// marshalling, never a rewire).
					const own_roots = statement_marshalling_roots(s.node);
					for (const d of s.defs) {
						loop_writes.add(d);
						const R = d.split(".")[0];
						// A root-def is the accessor's own marshalling ONLY in
						// an eval/declare whose tree holds that accessor. An
						// ASSIGN defining the root (`root = …` or the path
						// form `root.field = …`) can rewire the pinned field
						// itself — refuse every key rooted there.
						if (s.op === "assign" || !own_roots.has(R)) {
							roots_rewritten.add(R);
							for (const key of receivers.keys()) {
								if (pin_key_root(key) === R) roots_refused.add(key);
							}
						} else {
							roots_written.add(R);
						}
					}
					if (s.barrier) refuse = true;
					if (
						s.has_call &&
						(!options?.status || !tree_is_call_free(s.node, options.status, new Set()))
					)
						refuse = true;
					collect(s.node);
				}
				if (b.term.t === "branch") {
					if (
						b.term.has_call &&
						(!options?.status ||
							!b.term.cond?.node ||
							!tree_is_call_free(b.term.cond.node, options.status, new Set()))
					)
						refuse = true;
					if (b.term.cond) collect(b.term.cond.node);
				}
			}
			if (refuse) continue;
			for (const key of receivers.keys()) {
				const array_key = key.startsWith("@arr:");
				if (roots_refused.has(key) || (array_key && roots_rewritten.has(pin_key_root(key)))) {
					receivers.delete(key);
				}
			}
			for (const [key, info] of length_receivers) {
				if (!roots_rewritten.has(pin_key_root(key))) receivers.set(key, info);
			}
			// Scratch-set modeling (ASM_PLAN_6): a call-free loop's emission
			// provably avoids the caller-saved scratch registers x4–x8 (no
			// call marshaling, raw-only accessors confined to x0–x3, no
			// struct-return paths). The scan walks the same
			// nesting-complete region the receiver collection used (body
			// blocks, condition terminators, update statements — the update
			// rides the latch block, a header pred). One unsafe shape fails
			// the loop; the kill-switch is the shared region_pool gate. The
			// verdict gates BOTH scratch uses: pins for pool-exhausted
			// loops, and base-fold registers on any pin.
			const scratch_seen = new Set<unknown>();
			let scratch_ok = true;
			const scratch_walk = (n: unknown): void => {
				if (!n || typeof n !== "object" || !scratch_ok || scratch_seen.has(n)) return;
				scratch_seen.add(n);
				if (Array.isArray(n)) {
					for (const e of n) scratch_walk(e);
					return;
				}
				if (typeof (n as { node_type?: string }).node_type !== "string") return;
				const w = n as BaseNode;
				if (
					w.node_type === "raw" ||
					w.node_type === "func_call" ||
					w.node_type === "spawn" ||
					w.node_type === "break" ||
					w.node_type === "continue" ||
					w.node_type === "return" ||
					w.node_type === "for" ||
					w.node_type === "panic" ||
					w.node_type === "todo" ||
					w.node_type === "let" ||
					w.node_type === "async_block"
				) {
					// Raw blocks are liveness barriers; func/spawn are
					// real calls (dead here — the refuse gate — but kept
					// as defense); break/continue/return emit invisible
					// cleanup and exit paths the scan cannot see; fors
					// materialize iterators (and the for-of element copy
					// arm reads x8); panic/todo/let/async emit calls or
					// late binding.
					scratch_ok = false;
					return;
				}
				if (w.node_type === "access") {
					const acc = (w as AccessNode).access;
					if (
						acc &&
						acc.node_type === "access_func" &&
						!inline_call_scratch_safe(
							(w as AccessNode).target,
							acc as unknown as { name?: string; mangled_name?: string },
							options?.status,
						)
					) {
						scratch_ok = false;
						return;
					}
				}
				for (const v of Object.values(w)) scratch_walk(v);
			};
			// Loop inductions (ASM_PLAN_7 tranche 2): scalar names WRITTEN
			// inside the region AND live into the header (loop-carried —
			// the pre-loop definition dominates, the latch rewrites it),
			// read in the region, with no function-wide register. Emit-time
			// loop promotion already registerizes these when a pool
			// register is free (its accumulator rule admits every
			// written-and-read loop scalar); the region bracket covers the
			// pool-exhausted remainder via scratch (entry load, exit
			// store-back, region_pinned) — the pidigits `pi` receipt (6
			// slot ops/iteration in the D3 q_hat loop).
			//
			// Single plain names only (site-keyed/multi-declared sources
			// skip — one bracket-wide binding cannot serve sibling scopes),
			// and cross-boundary life only (some member block outside the
			// region — the entry value exists): purely body-contained names
			// stay with the vars path below. The same aliasing/ref/
			// address-taken/machinery-temp exclusions the function-wide
			// walk applies, plus the vars' traffic bar.
			const ind_cands: {
				key: string;
				source: string;
				reads: number;
				weight: number;
				type_name: string;
			}[] = [];
			{
				const live_in = analysis.liveness.live_in[loop.header];
				const seen_sources = new Set<string>();
				for (const decl of traffic.decls) {
					const key = decl.name;
					const site = sites.get(key);
					const source = site?.source ?? key;
					if (source !== key) continue;
					if (source.includes("@")) continue;
					if (seen_sources.has(source)) continue;
					if (allocs.has(key)) continue;
					if (param_names.has(key)) continue;
					if (excluded(key)) continue;
					if (key.startsWith("_param_") || key.startsWith("_vn_")) continue;
					if (traffic.ref_arg_names.has(key)) continue;
					if (address_taken.has(key)) continue;
					if (!is_clean_scalar_type({ name: decl.type_name, ...decl.modifiers })) continue;
					if (decl.ref_binding) continue;
					if (ALL_FLOAT_TYPES.includes(decl.type_name)) continue;
					if (!loop_writes.has(key)) continue;
					if (!live_in?.has(key)) continue;
					const members = analysis.block_members.get(key);
					if (!members || members.size === 0) continue;
					let contained = true;
					for (const b of members) {
						if (!region_blocks.has(b)) {
							contained = false;
							break;
						}
					}
					if (contained) continue;
					const r = traffic.variables.get(key);
					if (!r || (r.reads < 2 && r.weighted_reads < LOOP_INVARIANT_MIN_WEIGHT)) continue;
					seen_sources.add(source);
					ind_cands.push({
						key,
						source,
						reads: r.reads,
						weight: r.weighted_reads,
						type_name: decl.type_name,
					});
				}
				ind_cands.sort((a, b) => b.weight - a.weight || b.reads - a.reads);
			}
			// Induction soundness (ASM_PLAN_7 tranche 2): scratch registers
			// die on ANY call (args ride x0–x7), but three call sources are
			// invisible to the refuse gate and the scratch scan above:
			//  - struct operator calls (`s + "ab"` → `bl string_add`): an
			//    `op` node the NIR models as call-free arithmetic;
			//  - scope-exit destruction: heap-mv locals declared in the
			//    loop are destroyed per iteration (`bl ..._destroy` + free)
			//    with no statement modeling it;
			//  - whole-value assigns to outer heap vars (`s = ...` frees the
			//    old value; class reassignment destroys) — likewise
			//    unflagged.
			// The pin is therefore offered only into heap-free regions: no
			// operator_func op, no string-typed traffic, no non-scalar
			// in-region declare, and no foreign write to a non-scalar root
			// (foreign = non-marshalling, mirroring the receiver walk
			// above: accessor marshalling may-defs of the receiver path are
			// the call's own setup, not cell writes). Pool receiver pins
			// predate this proof and keep their own gates; the induction —
			// often the ONLY scratch borrower in its loop (the string_concat
			// hang receipt: the loop's `bl string_add`/`bl _free` clobbered
			// the pinned induction) — must not be the first to trust an
			// unproven bracket.
			let ind_safe = true;
			{
				// Renamed-key → scalar type, for traffic touched in the
				// region (declares first, then params).
				const decl_type_of = new Map<string, { name?: string } & Record<string, unknown>>();
				for (const decl of traffic.decls) {
					if (!decl_type_of.has(decl.name)) {
						decl_type_of.set(decl.name, { name: decl.type_name, ...decl.modifiers });
					}
				}
				const param_type_of = new Map<string, Type>();
				for (const param of func.params) param_type_of.set(param.name, param.type);
				const type_of = (
					key: string,
				):
					| {
							name?: string;
							is_array?: boolean;
							is_view?: boolean;
							is_ref?: boolean;
							is_nullable?: boolean;
					  }
					| undefined => {
					const decl = decl_type_of.get(key);
					if (decl)
						return {
							name: decl.name,
							is_array: decl.is_array as boolean | undefined,
							is_view: decl.is_view as boolean | undefined,
							is_ref: decl.is_ref as boolean | undefined,
							is_nullable: decl.is_nullable as boolean | undefined,
						};
					return param_type_of.get(key) ?? undefined;
				};
				// Operator calls + non-scalar in-region declares, over the
				// region's ASTs (parent/scope links skipped — the walk must
				// stay inside the bracket).
				const seen_nodes = new Set<unknown>();
				const walk_region_ast = (n: unknown): void => {
					if (!ind_safe || !n || typeof n !== "object" || seen_nodes.has(n)) return;
					seen_nodes.add(n);
					if (Array.isArray(n)) {
						for (const e of n) walk_region_ast(e);
						return;
					}
					if (typeof (n as { node_type?: string }).node_type !== "string") return;
					const w = n as BaseNode & {
						operator_func?: unknown;
						type?: Type;
					};
					if (w.node_type === "op" && w.operator_func !== undefined && w.operator_func !== null) {
						ind_safe = false;
						return;
					}
					if (w.node_type === "declare") {
						const t = w.type;
						// Machinery temps (`_param_N` hoists, `_vn_N` temps)
						// carry no declare type here; their initializers are
						// still walked for operator calls below, their calls
						// fold into the statement's has_call, and any heap
						// value they ferry lands in a gated name (assign
						// target, field, or call arg).
						const dname = (w as { name?: unknown }).name;
						if (
							typeof dname === "string" &&
							(dname.startsWith("_param_") || dname.startsWith("_vn_"))
						) {
							// fall through to the child walk below
						} else if (!t || !is_clean_scalar_type(t)) {
							ind_safe = false;
							return;
						}
					}
					for (const [k, v] of Object.entries(w)) {
						if (k === "parent" || k === "scope") continue;
						walk_region_ast(v);
					}
				};
				// Touched keys (reads + defs, renamed space) for the
				// string-traffic and foreign-write rules below.
				const region_touch = new Set<string>();
				for (const bId of region_blocks) {
					if (!ind_safe) break;
					const b = cfg.blocks[bId];
					if (!b) continue;
					for (const s of b.stmts) {
						for (const r of s.reads) region_touch.add(r);
						for (const d of s.defs) region_touch.add(d);
						walk_region_ast(s.node);
					}
					if (b.term.t === "branch" || b.term.t === "return") {
						for (const r of b.term.reads) region_touch.add(r);
						if (b.term.t === "branch" && b.term.cond?.node) walk_region_ast(b.term.cond.node);
						if (b.term.t === "return" && b.term.value?.node) walk_region_ast(b.term.value.node);
					}
				}
				// String-typed traffic (plain keys; dotted reads are field
				// loads — no calls — and dotted writes are priced below).
				// Machinery temps (`_param_N` call-arg hoists, `_vn_N`
				// value-numbering temps) are invisible here: their
				// initializers ride the statement's `allocations` (walked
				// for operator calls above) and their calls fold into the
				// statement's has_call (the refuse gate) — a temp read
				// itself never calls.
				if (ind_safe) {
					for (const key of region_touch) {
						if (key.includes(".")) continue;
						if (key.startsWith("_param_") || key.startsWith("_vn_")) continue;
						if (type_of(key)?.name === "string") {
							ind_safe = false;
							break;
						}
					}
				}
				// Foreign writes: non-marshalling defs. Dotted ones are real
				// field writes (may destroy/free the old heap field); plain
				// ones must be known clean scalars (`self` excepted — method
				// field stores emit no calls and self dies at function
				// exit, outside every bracket; machinery temps excepted —
				// see the string rule above).
				if (ind_safe) {
					for (const bId of region_blocks) {
						if (!ind_safe) break;
						const b = cfg.blocks[bId];
						if (!b) continue;
						for (const s of b.stmts) {
							const roots = statement_marshalling_roots(s.node);
							for (const d of s.defs) {
								const root = d.split(".")[0];
								if (s.op !== "assign" && roots.has(root)) continue;
								if (d.includes(".")) {
									ind_safe = false;
									break;
								}
								if (root === "self") continue;
								if (root.startsWith("_param_") || root.startsWith("_vn_")) continue;
								const t = type_of(root);
								if (!t || !is_clean_scalar_type(t)) {
									ind_safe = false;
									break;
								}
							}
							if (!ind_safe) break;
						}
					}
				}
			}
			// The scratch scan runs when EITHER receivers or (provably
			// heap-free) induction candidates exist (tranche 2: an
			// induction-only starved loop earns the same x4–x8 proof its
			// receiver pins ride).
			if (receivers.size > 0 || (ind_cands.length > 0 && ind_safe)) {
				for (const bId of region_blocks) {
					const b = cfg.blocks[bId];
					if (!b) continue;
					for (const s of b.stmts) scratch_walk(s.node);
					if (b.term.t === "branch" && b.term.cond?.node) scratch_walk(b.term.cond.node);
				}
			}
			// Base-folded addressing (ASM_PLAN_6 tranche 3): for each pinned
			// receiver, group its load_int/store_int calls whose index
			// argument is `<invariant> + <induction>` (both plain names, in
			// the NIR-spliced view) by the invariant leaf. Each distinct
			// base earns one scratch register preloaded with
			// `data_ptr + base*8` at bracket entry; the accessor staging
			// then indexes with the bare induction — the per-access base
			// read + add disappear. Gated on the scratch verdict (the fold
			// register rides x4–x8 for the whole bracket) and on the
			// induction being register-assigned.
			const receiver_count0 = Math.min(receivers.size, 2);
			const fold_start = free_regs.length === 0 ? receiver_count0 : 0;
			const receiver_folds = new Map<string, { base: string; reg: string }[]>();
			let fold_used = 0;
			// Writes by SOURCE name: the `_param_N` terms are AST names
			// (plain `s0`) while loop_writes holds the renamed view's keys
			// (`s0@3` for a multi-declared name), so a site-keyed write of
			// the base would otherwise pass as loop-invariant and the fold
			// would keep the entry value after the loop rewrote it. Any
			// site of the name written in the loop counts.
			const write_sources = new Set<string>();
			for (const d of loop_writes) write_sources.add(sites.get(d)?.source ?? d);
			const written_in_loop = (t: string): boolean =>
				loop_writes.has(t) || write_sources.has(sites.get(t)?.source ?? t);
			if (scratch_ok && fold_start < NIR_SCRATCH_X.length && fold_calls.length > 0) {
				for (const [key] of [...receivers.entries()].slice(0, 2)) {
					const folds: { base: string; reg: string }[] = [];
					const bases = new Set<string>();
					for (const fc of fold_calls) {
						if (fold_start + fold_used >= NIR_SCRATCH_X.length) break;
						if (fc.key !== key) continue;
						// Two index-argument shapes reach the fold: a NIR
						// `base + var` binary (the VN-spliced form — the
						// Knuth-D chains), or a `_param_N` leaf whose
						// allocation initializer is a 2-term `+` chain (the
						// un-spliced user-code form — VN deliberately skips
						// literal-only invariant prefixes).
						const idx = nir_index_args.get(fc.node);
						if (!idx) continue;
						let e: NirExpr = idx;
						while (e.kind === "wrap") e = e.inner ?? e;
						let ln: string | null = null;
						let rn: string | null = null;
						if (e.kind === "binary" && (e.node as unknown as { op?: string }).op === "+") {
							ln = nir_leaf_text(e.left);
							rn = nir_leaf_text(e.right);
						} else if (e.kind === "leaf" && e.name && /^_param_\d+$/.test(e.name)) {
							const terms = param_allocs.has(e.name)
								? ast_pair_terms(param_allocs.get(e.name)!)
								: null;
							if (terms) {
								ln = terms[0];
								rn = terms[1];
							}
						}
						if (!ln || !rn || ln === rn) continue;
						const lW = written_in_loop(ln);
						const rW = written_in_loop(rn);
						if (lW === rW) continue;
						const ind = lW ? ln : rn;
						const base = lW ? rn : ln;
						if (base.startsWith("_param_")) continue;
						if (bases.has(base)) continue;
						// The induction must ride a register at access time —
						// the folded addressing is `[fold, ind_reg, lsl #3]`.
						const ind_reg = allocs.get(ind);
						if (!ind_reg || !ind_reg.startsWith("x")) continue;
						bases.add(base);
						const reg = NIR_SCRATCH_X[fold_start + fold_used];
						fold_used += 1;
						folds.push({ base, reg });
					}
					if (folds.length > 0) receiver_folds.set(key, folds);
				}
			}
			if (free_regs.length === 0) {
				if (receivers.size === 0 && (ind_cands.length === 0 || !ind_safe)) continue;
				if (!scratch_ok) continue;
				// Induction pins take the scratch registers left after the
				// receiver pins and fold regs (hottest first); the pool
				// path below assigns its own last-resort scratch inds the
				// same way (from its fold offset). Unproven brackets
				// (ind_safe false) take none.
				const receiver_count = Math.min(receivers.size, 2);
				const inds: { reg: string; name: string; type_name: string; dead: string[] }[] = [];
				if (ind_safe) {
					for (const c of ind_cands) {
						if (receiver_count + fold_used + inds.length >= NIR_SCRATCH_X.length) break;
						inds.push({
							reg: NIR_SCRATCH_X[receiver_count + fold_used + inds.length],
							name: c.source,
							type_name: c.type_name,
							dead: [],
						});
					}
				}
				scratch_pending.push({
					node,
					region_blocks,
					receiver_count,
					receiver_folds,
					receivers: [...receivers.entries()]
						.map(([key, info]) => ({ key, node: info.node, call: info.call }))
						.slice(0, 2),
					inds,
				});
				continue;
			}
			// Partition: receiver pins first (pool order preserved), the
			// remaining free registers host the loop's region-scoped source
			// variables — loop-contained hot int locals with no
			// function-wide register (the D2 spill slots). Containment is
			// block-membership ⊆ the loop's nesting-complete region (the
			// var is defined inside the loop, dead after it), plus a
			// live-in refusal at the header (no entry value to load), the
			// same aliasing/ref/address-taken exclusions the function-wide
			// walk applies, and a traffic bar (read twice, or hot by loop
			// weighting — single-use staging consts round-trip their slots
			// every iteration too).
			const receiver_count = Math.min(receivers.size, 2);
			const pins = free_regs.slice(0, receiver_count).map((p, i) => ({
				...p,
				folds: receiver_folds.get([...receivers.keys()][i]) ?? [],
			}));
			const vars: {
				reg: string;
				name: string;
				key?: string;
				type_name: string;
				displaced: { name: string; key: string; type_name: string }[];
				dead: string[];
			}[] = [];
			const var_regs = free_regs.slice(receiver_count);
			if (var_regs.length > 0) {
				const ranked: {
					key: string;
					source: string;
					reads: number;
					weight: number;
					type_name: string;
				}[] = [];
				// One binding per source name per loop: the emitter binds by
				// SOURCE name (the declare-site hook and register_allocations
				// are name-keyed), so two sibling sites of one name inside
				// the same loop could never both bind.
				const claimed_sources = new Set<string>();
				for (const decl of traffic.decls) {
					const key = decl.name;
					const source = sites.get(key)?.source ?? key;
					if (source.includes("@")) continue;
					if (claimed_sources.has(source)) continue;
					if (allocs.has(key)) continue;
					if (param_names.has(key)) continue;
					if (excluded(key)) continue;
					// Forwarding elides these machinery temps' declares.
					if (key.startsWith("_param_") || key.startsWith("_vn_")) continue;
					if (traffic.ref_arg_names.has(key)) continue;
					if (address_taken.has(key)) continue;
					if (!is_clean_scalar_type({ name: decl.type_name, ...decl.modifiers })) continue;
					if (decl.ref_binding) continue;
					if (ALL_FLOAT_TYPES.includes(decl.type_name)) continue;
					const members = analysis.block_members.get(key);
					if (!members || members.size === 0) continue;
					let contained = true;
					for (const b of members) {
						if (!region_blocks.has(b)) {
							contained = false;
							break;
						}
					}
					if (!contained) continue;
					if (analysis.liveness.live_in[loop.header]?.has(key)) continue;
					const r = traffic.variables.get(key);
					if (!r || (r.reads < 2 && r.weighted_reads < LOOP_INVARIANT_MIN_WEIGHT)) continue;
					ranked.push({
						key,
						source,
						reads: r.reads,
						weight: r.weighted_reads,
						type_name: decl.type_name,
					});
				}
				ranked.sort((a, b) => b.weight - a.weight || b.reads - a.reads);
				for (const v of ranked) {
					if (vars.length >= var_regs.length) break;
					const home = var_regs[vars.length];
					claimed_sources.add(v.source);
					vars.push({
						reg: home.reg,
						name: v.source,
						key: v.key === v.source ? undefined : v.key,
						type_name: v.type_name,
						displaced: home.displaced,
						dead: home.dead,
					});
				}
			}
			// Loop inductions (ASM_PLAN_7 tranche 2) on the pool path: the
			// pool remainder (if any) stays with emit-time loop promotion
			// — the established mechanism while pool regs are provably
			// free — and the induction additionally takes a scratch
			// register. The scratch borrow is never worse than today:
			// where promotion would have registerized the induction
			// anyway the traffic just moves from a pool reg to scratch,
			// and where it could not (outranked, sharing-refused) the
			// slot traffic disappears. Contention with nested brackets
			// refuses at emit time (region_pinned) back to today's
			// codegen. Scratch assignment starts after this entry's fold
			// regs (pool-path folds already ride scratch[0..fold_used)).
			const pool_inds: { reg: string; name: string; type_name: string; dead: string[] }[] = [];
			if (scratch_ok && ind_safe) {
				for (const c of ind_cands) {
					if (fold_used + pool_inds.length >= NIR_SCRATCH_X.length) break;
					pool_inds.push({
						reg: NIR_SCRATCH_X[fold_used + pool_inds.length],
						name: c.source,
						type_name: c.type_name,
						dead: [],
					});
				}
			}
			if (pins.length === 0 && vars.length === 0 && pool_inds.length === 0) continue;
			// Borrowed callee-saved pins MUST ride the prologue/epilogue
			// save/restore set, or the function destroys the CALLER's live
			// value in them (the layout receipt: first_child's pin clobbered
			// measure_w's x25). Extension-pool pins are caller-saved: no
			// prologue save — exclusion rides nir_caller_saved_claimed at
			// emission instead.
			for (const pin of pins) {
				if (CALLEE_SAVED_X.includes(pin.reg)) callee_saved.add(pin.reg);
			}
			region_free.push({
				node,
				pins,
				vars,
				inds: pool_inds,
				receivers: [...receivers.entries()]
					.map(([key, info]) => ({ key, node: info.node, call: info.call }))
					.slice(0, 2),
				scratch_ok,
			});
		}
		// Resolve the scratch candidates: an outer candidate whose region
		// strictly contains another candidate's DEFERS — the inner loop's
		// builder snapshot-clears the pre-seeded cache, so an outer pin
		// would buy the inner loop nothing; the hotter inner loop takes the
		// register and the outer keeps today's no-entry behavior. (An outer
		// induction pin WOULD survive the inner bracket — its binding
		// restores with the snapshot — but it shares the entry's fate for
		// one discipline: hotter-inner-wins keeps the static register
		// assignment collision-free.) Sibling candidates (disjoint regions)
		// each borrow x8 around their own non-overlapping brackets — the
		// emit-side `region_pinned` refcount protects the register while a
		// bracket is open, and nothing restores a scratch pin (no displaced
		// occupants, no ABI role).
		for (const sp of scratch_pending) {
			const contained = scratch_pending.some(
				(o) =>
					o !== sp &&
					o.region_blocks.size < sp.region_blocks.size &&
					[...o.region_blocks].every((b) => sp.region_blocks.has(b)),
			);
			if (contained) continue;
			const pins = NIR_SCRATCH_X.slice(0, sp.receiver_count).map((reg, i) => ({
				reg,
				displaced: [],
				dead: [],
				folds: sp.receiver_folds.get(sp.receivers[i]?.key) ?? [],
			}));
			if (pins.length === 0 && sp.inds.length === 0) continue;
			region_free.push({
				node: sp.node,
				pins,
				vars: [],
				inds: sp.inds,
				receivers: sp.receivers,
				scratch_ok: true,
			});
		}
	}
	// Registers holding a LOOP-CARRIED name (live into some loop header —
	// the `loop_blocked` facts). The emit-side loop promotion brackets
	// (entry load before the header, exit store-back) must never mv a
	// different variable through one of these: an occupant whose only live
	// supply crosses the bracket boundary WITHOUT a textual overlap (read
	// once per iteration at the header) has no adjacency edge with an
	// in-loop candidate, so the pairwise-interference share proof is
	// vacuous exactly where it matters (the find_raw_text_end receipt:
	// t/matched bracket-shared x24/x25 over `search` and the scan ran from
	// a garbage index). Published for loop_promotion's claim + share scans.
	const loop_carry_regs = new Set<string>();
	for (const [key, f] of facts) {
		if (!f.loop_blocked) continue;
		const reg = allocs.get(key);
		if (reg) loop_carry_regs.add(reg);
	}
	return {
		allocs,
		callee_saved,
		adj,
		pinned,
		source_keys,
		sites: site_allocs,
		pairs: slp_pairs,
		region_free,
		loop_carry_regs,
	};
}

/**
 * Seed a STANDALONE method/init/destroy body's build with its own
 * function-level allocation plan. Struct methods never went through
 * plan_function_promotions — build_struct_functions clears the promotion
 * maps and builds the body via build_body_with_cursor, so every method
 * local lived on the stack. This helper lowers + plans + seeds the SAME
 * status maps the emitters already consult, then loads each promoted
 * scalar param from its freshly-spilled prologue slot (the slot was just
 * written from the incoming register; a width-aware load zero-extends
 * exactly like a body read — the same argument the function-level
 * prologue makes).
 *
 * Call it AFTER the prologue's param spills, immediately before
 * build_body_with_cursor. The caller's existing post-body capture
 * (`callee_saved_regs_used` → save/restore patch) picks up the plan's
 * callee-saved registers automatically; caller-saved ext regs never enter
 * that set. Returns the plan (or undefined when nothing was promoted).
 */
export function seed_function_allocations(
	func: Parameters<typeof lower_function>[0],
	status: BuildStatus,
	options?: { exclude_params?: Set<string> },
): NirRegisterPlan | undefined {
	const nir = lower_function(func);
	if (nir.unknown_kinds.size > 0) {
		// The build_body_with_cursor call right after us lowers again and
		// throws the same tripwire; stay out of its way here.
		return undefined;
	}
	// Tranche M (ASM_PLAN_3): the SAME loop value-numbering rewrite
	// build_body_with_cursor will run on its own lowering — applied here
	// (planning-only: no AST mutation) so the plan is computed from the
	// traffic the emitter will actually produce, and the hoisted temps can
	// earn registers. The rewrite is deterministic, so both lowerings agree
	// on every temp name and site.
	const vn = value_number_loops(nir.body, func.statements, status, false);
	const plan_body = (vn.stmts !== nir.body ? vn.stmts : nir.body) as NirStmt[];
	const plan = plan_nir_registers(
		func,
		{ ...nir, body: plan_body },
		{
			status,
			exclude_params: options?.exclude_params,
		},
	);
	if (plan.allocs.size === 0) return undefined;
	// Split plain-name bindings (live from function entry) from decl-site
	// bindings (stage 3: bound at each declare site by the emitter, so
	// same-named locals in sibling scopes never share one register).
	const plain = new Map<string, string>();
	const site_table = new Map<string, { name: string; reg: string }>();
	for (const [key, reg] of plan.allocs) {
		const site = plan.sites.get(key);
		if (site) site_table.set(key, site);
		else plain.set(key, reg);
	}
	status.register_allocations = plain.size > 0 ? plain : undefined;
	if (site_table.size > 0) status.nir_site_allocs = site_table;
	status.callee_saved_regs_used = plan.callee_saved.size > 0 ? plan.callee_saved : undefined;
	// Interference facts for loop-promotion sharing (see BuildStatus).
	status.nir_alloc_shared = { adj: plan.adj, pinned: plan.pinned, source_keys: plan.source_keys };
	// Field-pair SLP (ASM_PLAN_4): publish the plan's lane pairs for the
	// method body the caller builds right after this.
	publish_slp_pairs(plan.pairs, status);
	// Caller-saved ext claims survive inline expansions (which clear
	// register_allocations); the method caller restores the old value.
	status.nir_caller_saved_claimed = new Set(
		[...plan.allocs.values()].filter((r) => /^x1[2-5]$/.test(r)),
	);
	if (status.nir_caller_saved_claimed.size === 0) status.nir_caller_saved_claimed = undefined;
	// Region-scoped pool claims (ASM_PLAN_5): the while-dispatch bracket
	// looks up this loop by its AST node — BigInt's Knuth-D loops are
	// METHODS, planned here, not through build_function_node.
	status.nir_region_free = new Map(
		plan.region_free.map((e) => [
			e.node,
			{
				pins: e.pins,
				vars: e.vars,
				inds: e.inds,
				receivers: e.receivers,
				scratch_ok: e.scratch_ok,
			},
		]),
	);
	if (status.nir_region_free.size === 0) status.nir_region_free = undefined;
	status.region_preseed = undefined;
	// Loop-carried registers (see the computation site): the emit-side
	// loop promotion refuses to claim or share these.
	status.nir_loop_carry_regs = plan.loop_carry_regs.size > 0 ? plan.loop_carry_regs : undefined;
	// A float param planned into a d register needs its entry load as much
	// as an int one does: the body reads the register from the first use.
	for (const param of func.params) {
		const reg = plan.allocs.get(param.name);
		if (!reg || !(reg.startsWith("x") || reg.startsWith("d"))) continue;
		const offset = status.stack_offsets?.get(param.name);
		if (offset !== undefined) {
			emit_promoted_load(status, reg, offset, param.type.name ?? "");
		}
	}
	return plan;
}
