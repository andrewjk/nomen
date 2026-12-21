import type BuildStatus from "../../build_c/BuildStatus.ts";
import { is_child } from "../../build_common/in_place_push.ts";
import { ALL_FLOAT_TYPES, SCALAR_TYPES } from "../../built_in_types.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import { slp_pair_enabled, slp_pair_entry_pack, slp_pair_hints } from "../slp_pair.ts";
import aarch64_size from "./aarch64_size.ts";
import collect_var_refs from "./collect_var_refs.ts";
import { allocate_stack_space, emit_promoted_load } from "./stack_var.ts";

/**
 * Shared per-loop register promotion (ASM_PLAN phase 4).
 *
 * This is the promotion core that used to live duplicated inline in
 * build_while_loop_node and build_for_loop_node (~110 identical lines each):
 * scan the loop's condition/body/update for variable traffic, and reserve
 * callee-saved registers for the hottest scalar locals (reads >= 3, never
 * address-taken, never redeclared in the loop body, not already claimed by
 * the whole-function allocator). Each promotion emits its width-aware
 * `emit_promoted_load` immediately (loop-entry cache fill) and the caller is
 * responsible for the loop-exit `emit_promoted_store` write-backs plus the
 * `register_allocations` snapshot/restore.
 *
 * Register-class bookkeeping is split by pool: a d-register claimed by an
 * enclosing loop's promotion or a Buffer data-pointer cache must block the
 * FLOAT pool, not just the x pool.
 */

const CALLEE_SAVED_REGS = ["x23", "x24", "x25", "x26", "x27", "x28"];
const FLOAT_CALLEE_SAVED = ["d8", "d9", "d10", "d11", "d12", "d13", "d14", "d15"];
// Caller-saved extension pool (ASM_PLAN_2 tranche D addendum): for
// CALL-FREE loop bodies nothing can clobber v24-v31 mid-loop, so hot
// locals may live there with no prologue saves. Distinct from the tree
// allocator's d16-d23 temps (no overlap).
const FLOAT_CALLER_SAVED_EXT = ["d24", "d25", "d26", "d27", "d28", "d29", "d30", "d31"];
// Int caller-saved extension pool (ASM_PLAN_2 tranche F): same contract
// as FLOAT_CALLER_SAVED_EXT — call-free loop bodies only, values synced
// to their home slots by the loop-exit store-backs. x10/x11 stay
// excluded (write-barrier address math), x12-x15 are additionally
// clobbered by the NEON vector loop, so the caller gates this pool off
// when a vector plan rides. x9 is the emitter's address scratch.
const INT_CALLER_SAVED_EXT = ["x12", "x13", "x14", "x15"];

export interface PromotedVar {
	name: string;
	reg: string;
	offset: number;
	type_name: string;
}

/**
 * Whether loop candidate `name` may SHARE an already-claimed register
 * (tranche G stage 2): the function-level allocator's interference
 * adjacency must show NO edge between `name` and ANY current occupant of
 * `reg` — their live ranges provably never overlap, so the bracketing
 * entry load / exit store-back cannot observe or clobber an occupant.
 * (An occupant live across the loop always interferes with body defs of
 * `name` and is refused; an occupant live only after the loop interferes
 * at `name`'s defs for the same reason.) Param claims are pinned — their
 * prologue inits are unconditional. A register with NO registered
 * occupant is refused even when "used" (its owner lives outside
 * register_allocations — an enclosing loop's claim, a Buffer cache, a
 * stale inline-expansion leak — and is unknown here): sharing into an
 * unknown owner is what corrupted main's loop induction when mbrot was
 * inline-expanded inside it. Without the facts (inline-expanded bodies,
 * flag off) sharing is refused: avoid-mode.
 *
 * Stage 3: names and adjacency keys no longer coincide — a redeclared
 * name lives in the adjacency under several `name@N` site keys, and its
 * register is bound by SOURCE name in the frame maps. Both sides are
 * therefore expanded through `source_keys` and EVERY candidate-key ×
 * occupant-key pair must be edge-free (the mul_to receipt: a plain-name
 * lookup missed the site-keyed adjacency entirely and shared lo_prod onto
 * the induction i's register).
 */
function can_share_claimed_register(status: BuildStatus, name: string, reg: string): boolean {
	const shared = status.nir_alloc_shared;
	if (!shared || !status.register_allocations) return false;
	// A candidate the function plan has NO facts about (its name owns no
	// source key — a body-declared local the plan never tracked, or a
	// prior loop promotion's bracket binding) must never share: the
	// adjacency lookup below is then VACUOUS (no keys → no edges → "no
	// interference"), yet the bracketing entry load / exit store-back mv
	// a different variable through this register across the whole loop. An
	// occupant whose only live supply crosses the bracket boundary without
	// a textual overlap (loop-carried, read once per iteration at the
	// header: `search` read by `index_of_from("<", search)`) is clobbered
	// before its first read (the find_raw_text_end receipt: t/matched
	// shared x24/x25 onto search and the loop ran from a garbage index).
	if (!shared.source_keys.has(name)) return false;
	// Active region pins (ASM_PLAN_5) never share: the pin holds a loop's
	// materialized data pointer for the whole bracket, and the interference
	// adjacency knows nothing about it — sharing the induction (or any loop
	// local) onto the pin register destroys one of them (the knucleotide
	// count_seq receipt: the j-loop shared its induction onto the data pin
	// x26 and loaded `[x26, x26, lsl #3]`). Fresh claims already avoid pins
	// through callee_saved_regs_used; this closes the sharing path.
	if (status.region_pinned?.get(reg)) return false;
	// Loop-carried registers (BuildStatus.nir_loop_carry_regs) never share:
	// an occupant live into a loop header has its crossing value in this
	// register, and the bracket's entry load / exit store-back would
	// replace it with the candidate's (the pairwise adjacency carries no
	// edge for a header-only read — the vacuous-proof case above).
	if (status.nir_loop_carry_regs?.has(reg)) return false;
	const cand_keys = shared.source_keys.get(name)!;
	let occupants = 0;
	for (const [occupant, occupant_reg] of status.register_allocations) {
		if (occupant_reg !== reg || occupant === name) continue;
		occupants++;
		if (shared.pinned.has(occupant)) return false;
		// Same vacuous-lookup rule for the occupant side: an occupant the
		// plan has no keys for (another loop promotion's binding) carries
		// no adjacency facts — its register cannot be provably disjoint.
		const occ_keys = shared.source_keys.get(occupant);
		if (!occ_keys) return false;
		for (const occ_key of occ_keys) {
			for (const cand_key of cand_keys) {
				if (shared.adj.get(cand_key)?.has(occ_key)) return false;
			}
		}
	}
	return occupants > 0;
}

/**
 * Value-node names assigned in this statement subtree (`x = …`, `x += …`,
 * `obj.f = …` assigns the object root's field — the ROOT name counts as a
 * write for promotion purposes only when it's a plain value target).
 */
function collect_assign_targets(node: BaseNode, out: Set<string>): void {
	if (!node || typeof node !== "object") return;
	const n = node as unknown as Record<string, unknown>;
	if (n.node_type === "assign" || n.node_type === "assign_decl") {
		const left = n.left_value as BaseNode | undefined;
		if (left && left.node_type === "value") {
			const v = (left as unknown as { value: string }).value;
			if (v && v !== "null" && !v.startsWith('"')) out.add(v);
		}
	}
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope") continue;
		const v = n[key];
		if (Array.isArray(v)) {
			for (const item of v) {
				if (item && typeof item === "object" && "node_type" in (item as object)) {
					collect_assign_targets(item as BaseNode, out);
				}
			}
		} else if (v && typeof v === "object" && "node_type" in (v as object)) {
			collect_assign_targets(v as BaseNode, out);
		}
	}
}

/**
 * Promote the loop's hottest variables and emit their entry loads. Mutates
 * `status.register_allocations` (creating the map when absent) and seeds
 * `status.callee_saved_regs_used` with every claimed register. Returns the
 * promoted bindings in promotion order — the caller emits the matching
 * store-backs at loop exit.
 */
export function promote_loop_locals(
	status: BuildStatus,
	scoped_declarations: DeclarationNode[],
	sources: { condition?: BaseNode; statements: BaseNode[]; update?: BaseNode | null },
	options?: {
		call_free?: boolean;
		int_ext?: boolean;
		exclude?: Set<string>;
		/** Read on every pass by code the loop itself emits (a range loop's
		 *  counter and bound): each counts as hot as the bar requires, read
		 *  in the body or not. */
		per_pass?: BaseNode[];
	},
): PromotedVar[] {
	const promoted: PromotedVar[] = [];
	const all_refs = new Map<string, { reads: number; address_taken: boolean }>();

	const merge_refs = (refs: Map<string, { reads: number; address_taken: boolean }>) => {
		for (const [name, info] of refs) {
			const existing = all_refs.get(name);
			if (existing) {
				existing.reads += info.reads;
				if (info.address_taken) existing.address_taken = true;
			} else {
				all_refs.set(name, {
					reads: info.reads,
					address_taken: info.address_taken,
				});
			}
		}
	};

	if (sources.condition) {
		merge_refs(collect_var_refs(sources.condition));
	}
	for (const stmt of sources.statements) {
		merge_refs(collect_var_refs(stmt));
	}
	if (sources.update) {
		merge_refs(collect_var_refs(sources.update));
	}
	for (const n of options?.per_pass ?? []) {
		const refs = collect_var_refs(n);
		for (const info of refs.values()) info.reads = Math.max(info.reads, 3);
		merge_refs(refs);
	}
	// VN-rewritten positions (ASM_PLAN_5 tranche 6): the raw AST still
	// shows the unsplit index chains, but the emitter builds the REWRITTEN
	// trees — use-site splices (direct value positions) and hoisted
	// `_param` init replacements (the alloc channel). Counting those trees
	// gives the hoisted `_vn_N` invariant bases their real per-loop reads,
	// so a base read every iteration can ride this loop's bracket instead
	// of re-loading its slot (the D4 loops' `ldr x10, [x29, #base]`).
	const hosts = new Set<BaseNode>();
	const walk_hosts = (n: BaseNode): void => {
		if (!n || typeof n !== "object") return;
		hosts.add(n);
		const any_n = n as unknown as Record<string, unknown>;
		for (const key of Object.keys(any_n)) {
			if (key === "parent" || key === "scope") continue;
			const v = any_n[key];
			if (Array.isArray(v)) {
				for (const item of v) {
					if (item && typeof item === "object" && "node_type" in (item as object)) {
						walk_hosts(item as BaseNode);
					}
				}
			} else if (v && typeof v === "object" && "node_type" in (v as object)) {
				walk_hosts(v as BaseNode);
			}
		}
	};
	for (const stmt of sources.statements) walk_hosts(stmt);
	if (sources.condition) walk_hosts(sources.condition);
	if (sources.update) walk_hosts(sources.update);
	const vn_ctx = status.nir_emit_ctx;
	for (const host of hosts) {
		const use = vn_ctx?.use_sites?.get(host);
		if (use) {
			for (const sp of use.splices) merge_refs(collect_var_refs(sp.init));
		}
		const inits = status.vn_param_inits?.get(host);
		if (inits) {
			for (const tree of inits.values()) merge_refs(collect_var_refs(tree));
		}
	}

	const eligible: {
		name: string;
		reads: number;
		offset: number;
		type_name: string;
	}[] = [];
	// Body-declared names are promotable when declared exactly ONCE (the
	// accumulator/const-local pattern: `var a = 0.0` / `const float bj_x =
	// …` — the slot write executes per iteration and reads should come
	// from the register). Declared twice = redeclared → two slots, one
	// register: unsound, keep excluded.
	const body_decl_count = new Map<string, number>();
	const body_decl_type = new Map<string, string>();
	{
		const count_declares = (node: BaseNode): void => {
			if (!node || typeof node !== "object") return;
			const n = node as unknown as Record<string, unknown>;
			if (n.node_type === "declare") {
				const dn = n as unknown as {
					name?: string;
					type?: {
						name?: string;
						is_nullable?: boolean;
						is_array?: boolean;
						is_view?: boolean;
						is_ref?: boolean;
					};
					is_ref_binding?: boolean;
				};
				if (dn.name) {
					body_decl_count.set(dn.name, (body_decl_count.get(dn.name) ?? 0) + 1);
					// Only a clean scalar is register-classable: a nullable `int?`
					// keeps its flag (and a call result's sret value) in the slot
					// pair, so a register copy of the value half goes stale.
					const t = dn.type;
					const clean = !!t && !t.is_nullable && !t.is_array && !t.is_view && !t.is_ref;
					if (!body_decl_type.has(dn.name))
						body_decl_type.set(dn.name, clean ? (t.name ?? "") : "");
					// An ELEMENT/instance BORROW declared inside the loop (`ref
					// row = rows.at(i)`) registers its alias BEFORE promotion
					// scans eligibility: the slot holds a pointer to the
					// aliased slot, not a value, so promoting it (the
					// float-pool path reads the slot's 8 bytes as the value)
					// fed every use a stale d-register. function_ref_params is
					// both the promotion exclusion and the use-side deref
					// signal; the declare build adds the same name later (a
					// Set — idempotent).
					if (dn.is_ref_binding === true) {
						if (!status.function_ref_params) status.function_ref_params = new Set();
						status.function_ref_params.add(dn.name);
					}
				}
			}
			for (const key of Object.keys(n)) {
				if (key === "parent" || key === "scope") continue;
				const v = n[key];
				if (Array.isArray(v)) {
					for (const item of v) {
						if (is_child(item)) {
							count_declares(item as BaseNode);
						}
					}
				} else if (v && typeof v === "object" && "node_type" in (v as object)) {
					count_declares(v as BaseNode);
				}
			}
		};
		for (const stmt of sources.statements) count_declares(stmt);
	}
	const redeclared = new Set(
		[...body_decl_count.entries()].filter(([, c]) => c > 1).map(([n]) => n),
	);
	// Accumulator-aware eligibility (ASM_PLAN_2 tranche D): a variable
	// WRITTEN in the loop body is a loop-carried accumulator/induction —
	// its slot round-trips execute every iteration even when the TEXT has
	// a single read (e.g. `var a = 0.0` read once as `a = a + …`). Those
	// qualify with reads >= 1; everything else keeps the reads >= 3 bar.
	const body_writes = new Set<string>();
	for (const stmt of sources.statements) {
		collect_assign_targets(stmt, body_writes);
	}
	for (const [name, info] of all_refs) {
		// Call-free extension mode (ASM_PLAN_2 tranche F): entry loads and
		// exit store-backs amortize across every iteration, so ANY var read
		// at least once in the body is a candidate (hottest first, all the
		// aliasing/redeclare exclusions below still apply). Outside that
		// mode the classic bars hold: reads >= 3, or the accumulator rule
		// (written in the body with reads >= 1 — ASM_PLAN_2 tranche D).
		const ext_mode = options?.call_free === true && options?.int_ext === true;
		const is_accumulator = body_writes.has(name) && info.reads >= 1;
		if (info.reads < (ext_mode ? 1 : 3) && !is_accumulator) continue;
		if (info.address_taken) continue;
		if (redeclared.has(name)) continue;
		// Machinery-owned single-use temps (`_param_N` call-arg hoists,
		// `_vn_N` value-numbering temps) never promote: the forwarding pass
		// re-emits their initializers at the single use site and elides the
		// declare, so a promotion entry load reads an uninitialized slot
		// while the use reads the register — garbage indices into heap
		// buffers (the pidigits receipt). They qualified only under the
		// reads>=1 ext bar (single-use by construction).
		//
		// Tranche 6 refinement: a `_vn_N` temp whose declare SURVIVED
		// forwarding (multi-use by construction — the forwarder takes only
		// single uses) wrote its slot before this loop and nothing writes a
		// `_vn_` temp inside any loop, so the entry load reads the hoisted
		// value and the exit store-back rewrites the same value — the base
		// rides the bracket register-resident (the D4 receipt: the store
		// index reloaded its hoisted base's slot every iteration).
		if (name.startsWith("_param_")) continue;
		if (name.startsWith("_vn_")) {
			const def = status.nir_emit_ctx?.vn_temp_defs?.get(name);
			if (!def || status.nir_emit_ctx?.forward_defs?.has(def)) continue;
		}
		// Aliasing-aware exclusions (critical for accumulator eligibility —
		// a promoted alias/ref breaks write-through semantics):
		if (options?.exclude?.has(name)) continue;
		if (status.function_ref_params?.has(name)) continue;
		if (status.function_ref_params?.has(`&${name}`)) continue;
		if (status.heap_strings?.has(name)) continue;
		if (status.class_alias_vars?.has(name)) continue;
		if (status.ref_class_slots?.has(name)) continue;
		if (status.heap_array_vars?.has(name)) continue;
		if (status.function_struct_param_slots?.has(name)) continue;
		if (status.register_allocations?.has(name)) continue;
		// Field-pair SLP (ASM_PLAN_4): a REGISTERED pair member never
		// promotes as a single — the lane-1 member lives in its partner's
		// vN.d[1] (slot-synced by the fuses); promoting it here would make
		// pair_vreg decline at emission and split the pair's atomic .2d
		// writes (the stale-lane corruption class).
		if (status.slp_pair_hints?.has(name)) continue;
		// Body-declared vars have no scoped declaration yet — their recorded
		// declare type is authoritative (and required: an unknown type can't
		// be register-classed).
		const dtype = body_decl_type.get(name);
		if (dtype !== undefined && !SCALAR_TYPES.includes(dtype)) continue;
		// Shadow gate: a body-declared name that shadows an OUTER declaration
		// must not be promoted — the register would diverge from the name-
		// keyed slot model after the loop (the documented shadowed-local
		// divergence class).
		if (dtype !== undefined && scoped_declarations.some((d) => d.name === name)) {
			continue;
		}
		const decl = scoped_declarations.find((d) => d.name === name);
		let type_name = "";
		if (decl) {
			type_name = decl.type?.name || "";
			if (!SCALAR_TYPES.includes(type_name)) continue;
		} else if (dtype === undefined) {
			// No body declare and no scoped declaration: the candidate is a
			// PARAMETER (or a for-loop item). Resolve params through
			// `function_param_types` (recorded at prologue time): a known
			// FLOAT must ride the float pool — the legacy ""→int default
			// claimed an x-register floats never use, starving both pools
			// (mandelbrot's mbrot ci/cr) — and only a clean scalar
			// (non-array/view/ref/nullable) is register-classable.
			const ptype = status.function_param_types?.get(name);
			if (ptype) {
				if (
					!ptype.name ||
					!SCALAR_TYPES.includes(ptype.name) ||
					ptype.is_array ||
					ptype.is_view ||
					ptype.is_ref ||
					ptype.is_nullable
				) {
					continue;
				}
				type_name = ptype.name;
			}
			// Not a parameter either: consult the declare-type registry before
			// the int default. An `async { }` block swaps in a FRESH
			// scoped_declarations list, so an outer local resolves through no
			// frame here — without the registry its recorded type was lost and
			// a `string` (16-byte ptr/len pair) promoted as an 8-byte scalar:
			// only the ptr half round-tripped, the len half read whatever
			// happened to occupy the partner register, and the post-loop use
			// saw a wrong or empty string (the async-loop string receipt).
			// Only `string` is rejected here — the fat pair is the one scalar
			// the register model can't hold. Other non-scalars keep the legacy
			// int-default promotion (an 8-byte pointer/first-word cache whose
			// slot stays authoritative at address-take and call boundaries),
			// which existing codegen materializes and depends on.
			const local_type = status.function_local_types?.get(name);
			if (local_type?.name === "string") continue;
			// A scalar keeps its own type: an `int32` local of an outer scope
			// promoted as an `int` read and wrote 8 bytes of its 4-byte slot,
			// and the store-back overwrote the local next to it.
			// (An array or raw pointer is named after its element.)
			if (
				local_type?.name &&
				SCALAR_TYPES.includes(local_type.name) &&
				!local_type.is_array &&
				!local_type.is_view &&
				!local_type.is_ref &&
				!local_type.is_pointer &&
				!local_type.is_nullable
			) {
				type_name = local_type.name;
			}
			// Genuinely unknown (""): explicit INT default — for-loop items
			// and `while i < n` int params legitimately promote through it.
		}
		// Declare-slot pre-allocation (ASM_PLAN_2 tranche D addendum): a
		// body-declared local has no slot until its declare builds — which
		// happens AFTER this pass ran. Allocate the slot NOW (same size and
		// alignment the declare build uses) and record it in
		// `preallocated_decl_slots`; the declare build detects the record and
		// reuses this exact offset, so the entry load below, the exit
		// store-back, and every slot access share one slot. (The naive
		// version that pre-allocated without the declare-side reuse let the
		// entry load read a stale slot the declare never wrote — run-
		// dependent output from uninitialized memory.) Only names with a
		// known scalar declare type reach this point, so the size is sound;
		// outer-scope vars always have their slot already.
		let offset = status.stack_offsets?.get(name);
		if (offset === undefined) {
			if (dtype === undefined || dtype === "") continue;
			const size = aarch64_size(dtype);
			if (!status.stack_offsets) status.stack_offsets = new Map();
			offset = allocate_stack_space(status, size, size);
			status.stack_offsets.set(name, offset);
			if (!status.preallocated_decl_slots) status.preallocated_decl_slots = new Map();
			status.preallocated_decl_slots.set(name, size);
		}
		eligible.push({ name, reads: info.reads, offset, type_name: type_name || dtype || "" });
	}

	eligible.sort((a, b) => b.reads - a.reads);

	// Field-pair SLP hints (ASM_PLAN_4): adjacent float declares whose
	// initializers lane-match plan as LANE PAIRS — a in dN (lane 0, its
	// normal promotion) and b in vN.d[1] (b is NOT register-promoted; its
	// slot stays synced by the emission fuses). dN+1 is blocked for the
	// pair's lifetime (a scalar write there would zero b's lane). The
	// scan is register-blind; this scope registers only the pairs whose
	// BOTH members are among its own eligible names (the rest were
	// claimed by the function-level allocator or wait for a nested
	// loop's own promotion). Kill switch off → no hints → allocation
	// identical to the scalar path.
	//
	// Call-free gate (foreign-sqrt nbody receipt): a scalar write to dN
	// zeroes vN's high lane, so a pair is only sound when every in-loop
	// write to its members fuses into a lane-preserving .2d op. The
	// shape-level write gate cannot guarantee emission fusion — a nested
	// `bl` (non-call-free loop) forces scalar promotion bars and the
	// emission declines, leaving scalar dN writes that zero the partner
	// lane mid-flight (outer (vx,vy) in v10 clobbered by inner scalar
	// `fsub d10`). Only form pairs in call-free loops, where the emission
	// can actually fuse.
	const slp_plan =
		slp_pair_enabled() && status.function_return_label && options?.call_free === true
			? slp_pair_hints(sources.statements, status)
			: undefined;
	const eligible_names = new Set(eligible.map((e) => e.name));
	// Only pairs whose BOTH members are this scope's eligible names can
	// register here.
	const loop_hints = new Map<string, string>();
	if (slp_plan) {
		for (const [a, b] of slp_plan.pairs) {
			if (eligible_names.has(a) && eligible_names.has(b)) {
				loop_hints.set(a, b);
				loop_hints.set(b, a);
			}
		}
	}
	const eligible_by_name = new Map(eligible.map((e) => [e.name, e]));
	const allocated_pairs = new Set<string>();

	if (!status.register_allocations) {
		status.register_allocations = new Map();
	}

	const used_regs = new Set(status.register_allocations.values());
	const used_x = new Set<string>();
	const used_d = new Set<string>();
	for (const r of used_regs) {
		if (r.startsWith("d")) used_d.add(r);
		else used_x.add(r);
	}
	// Avoid callee-saved registers already claimed by an enclosing loop's
	// promoted variables or Buffer data-pointer caches — reusing one would
	// clobber the outer loop's value across this loop's body. Split by
	// register class so a claimed d-register actually blocks the float
	// pool (adding every name to used_x left d8-d15 claims invisible to
	// the FLOAT_CALLEE_SAVED scan).
	if (status.callee_saved_regs_used) {
		for (const r of status.callee_saved_regs_used) {
			if (r.startsWith("d")) used_d.add(r);
			else used_x.add(r);
		}
	}
	// NIR-level function allocation (ASM_PLAN_2 tranche G): caller-saved
	// ext registers held by call-free-contained variable ranges. This set
	// survives the inline-expansion path's register_allocations clear, so
	// a loop inside an inline-expanded body cannot reclaim one while the
	// caller's variable is live across the expansion.
	if (status.nir_caller_saved_claimed) {
		for (const r of status.nir_caller_saved_claimed) used_x.add(r);
	}
	// Active region pins (ASM_PLAN_5) are invisible to the interference
	// adjacency, so neither fresh claims (here) nor sharing
	// (can_share_claimed_register) may touch them.
	if (status.region_pinned) {
		for (const r of status.region_pinned.keys()) used_x.add(r);
	}
	// Loop-carried registers (see BuildStatus.nir_loop_carry_regs): the
	// bracket's entry load / exit store-back would clobber the occupant's
	// crossing value. Blocked for fresh claims via the used-sets below, and
	// for bracket shares inside can_share_claimed_register.
	const loop_carry_regs = status.nir_loop_carry_regs;
	// Decl-site registers (stage 3) are PRIVATE to their declare sites: the
	// emitter binds them at the declare (when the name has no live
	// binding), and the function allocator's occupancy check for a shared
	// site register only saw the SEED's occupants — never this loop's
	// claims. A loop claim (or share) onto a site register can therefore
	// collide with the site's own binding: mul_to's D-arm loop shared x15
	// for lo_prod (legal vs the seeded cur2) while the plan had given site
	// hi_prod@15 the same x15 — two claims, one register, both live in the
	// loop body. Loops never claim or share a site register; the site's
	// availability to its own declare is unaffected.
	const site_regs = new Set<string>();
	if (status.nir_site_allocs) {
		for (const s of status.nir_site_allocs.values()) site_regs.add(s.reg);
	}
	const float_pool =
		options?.call_free === true
			? [...FLOAT_CALLEE_SAVED, ...FLOAT_CALLER_SAVED_EXT]
			: FLOAT_CALLEE_SAVED;
	// Int pool: callee-saved first, then the call-free caller-saved
	// extension (gated off when a NEON plan rides — its preheader/lanes
	// clobber x12-x15).
	// Inside a free-function splice the extension goes first: a
	// callee-saved claim there costs the host a prologue save per call.
	const x_pool =
		options?.call_free === true && options?.int_ext === true
			? (status.free_splice_depth ?? 0) > 0
				? [...INT_CALLER_SAVED_EXT, ...CALLEE_SAVED_REGS]
				: [...CALLEE_SAVED_REGS, ...INT_CALLER_SAVED_EXT]
			: CALLEE_SAVED_REGS;
	let x_idx = 0;
	let d_idx = 0;
	for (const v of eligible) {
		if (allocated_pairs.has(v.name)) continue;
		const is_float = ALL_FLOAT_TYPES.includes(v.type_name);
		if (is_float) {
			// Pair-aware allocation first (field-pair SLP): when this name
			// and its planned partner are both eligible and unclaimed,
			// promote v into dN (lane 0) and BLOCK dN+1 (the partner's
			// high lane — a scalar write there would zero it). The partner
			// itself is NOT promoted: its value lives in vN.d[1], kept in
			// sync with its slot by the emission fuses; a live-in partner
			// (declared outside this loop) gets its slot packed into the
			// lane at entry. Falls through to the ordinary single scan
			// when no suitable vN is available.
			const partner_name = loop_hints.get(v.name);
			const partner = partner_name ? eligible_by_name.get(partner_name) : undefined;
			if (partner && !allocated_pairs.has(partner.name)) {
				while (d_idx + 1 < float_pool.length) {
					const reg0 = float_pool[d_idx]!;
					const reg1 = float_pool[d_idx + 1]!;
					const n0 = parseInt(reg0.slice(1), 10);
					// v0/v1/v2 are the fuses' scratch — never pair homes
					// (v8 may host a pair; the loop builder drops a NEON
					// plan when slp_pair_vregs holds v8). The lane register
					// must be strictly free (no sharing: the pair's lane
					// has no bracketing to keep a shared occupant sound).
					if (n0 < 3) {
						d_idx++;
						continue;
					}
					if (site_regs.has(reg0) || site_regs.has(reg1)) {
						d_idx++;
						continue;
					}
					if (loop_carry_regs?.has(reg0) || loop_carry_regs?.has(reg1)) {
						d_idx++;
						continue;
					}
					if (used_d.has(reg0)) {
						if (!can_share_claimed_register(status, v.name, reg0)) {
							d_idx++;
							continue;
						}
					}
					if (used_d.has(reg1)) {
						d_idx++;
						continue;
					}
					break;
				}
				if (d_idx + 1 < float_pool.length) {
					const reg = float_pool[d_idx]!;
					const lane1 = float_pool[d_idx + 1]!;
					status.register_allocations.set(v.name, reg);
					used_d.add(reg);
					used_d.add(lane1);
					// The lane register is claimed like a promotion: an
					// inline expansion's own loop promotion (which clears
					// register_allocations) must not hand it to its local.
					if (!status.callee_saved_regs_used) status.callee_saved_regs_used = new Set();
					status.callee_saved_regs_used.add(lane1);
					promoted.push({
						name: v.name,
						reg,
						offset: v.offset,
						type_name: v.type_name,
					});
					emit_promoted_load(status, reg, v.offset, v.type_name);
					// Publish the partnership + reserve vN against the
					// float-tree temp pool (a scalar d16+ write zeroes the
					// upper half of the v register).
					const vreg = `v${parseInt(reg.slice(1), 10)}`;
					if (!status.slp_pair_hints) status.slp_pair_hints = new Map();
					status.slp_pair_hints.set(v.name, partner.name);
					status.slp_pair_hints.set(partner.name, v.name);
					if (parseInt(reg.slice(1), 10) >= 16) {
						if (!status.slp_pair_vregs) status.slp_pair_vregs = new Set();
						status.slp_pair_vregs.add(vreg);
					}
					// Live-in partner: pack its incoming slot value into
					// the lane so pair reads inside see the old value.
					const partner_declared_in_loop = body_decl_count.has(partner.name);
					if (!partner_declared_in_loop) {
						slp_pair_entry_pack(vreg, partner.name, status);
					}
					allocated_pairs.add(v.name);
					allocated_pairs.add(partner.name);
					d_idx += 2;
					continue;
				}
			}
			// First pool register that is FREE or legally SHAREABLE with a
			// function-level occupant (tranche G stage 2 — see
			// can_share_claimed_register; the bracketing entry load and
			// exit store-back keep the loop's copy coherent). Site
			// registers are skipped entirely (stage 3, see site_regs).
			while (d_idx < float_pool.length) {
				if (site_regs.has(float_pool[d_idx])) {
					d_idx++;
					continue;
				}
				if (loop_carry_regs?.has(float_pool[d_idx])) {
					d_idx++;
					continue;
				}
				if (!used_d.has(float_pool[d_idx])) break;
				if (can_share_claimed_register(status, v.name, float_pool[d_idx])) break;
				d_idx++;
			}
			if (d_idx >= float_pool.length) continue;
			const reg = float_pool[d_idx];
			status.register_allocations.set(v.name, reg);
			used_d.add(reg);
			promoted.push({
				name: v.name,
				reg,
				offset: v.offset,
				type_name: v.type_name,
			});
			// The cached register must be loaded with the slot's width —
			// bool/char/int8 slots are 1-byte strb stores, so a full-width
			// `ldr` would pull dirty stack bytes into the cache.
			emit_promoted_load(status, reg, v.offset, v.type_name);
			d_idx++;
		} else {
			// Share-aware scan, same contract as the float branch above.
			while (x_idx < x_pool.length) {
				if (site_regs.has(x_pool[x_idx])) {
					x_idx++;
					continue;
				}
				if (loop_carry_regs?.has(x_pool[x_idx])) {
					x_idx++;
					continue;
				}
				if (!used_x.has(x_pool[x_idx])) break;
				if (can_share_claimed_register(status, v.name, x_pool[x_idx])) break;
				x_idx++;
			}
			if (x_idx >= x_pool.length) continue;
			const reg = x_pool[x_idx];
			status.register_allocations.set(v.name, reg);
			used_x.add(reg);
			promoted.push({
				name: v.name,
				reg,
				offset: v.offset,
				type_name: v.type_name,
			});
			emit_promoted_load(status, reg, v.offset, v.type_name);
			x_idx++;
		}
	}

	if (promoted.length > 0) {
		if (!status.callee_saved_regs_used) {
			status.callee_saved_regs_used = new Set();
		}
		for (const p of promoted) {
			// Caller-saved extension regs are NOT callee-saved — the prologue
			// must not save them (call-free loop, storeback covers the exit).
			if (!p.reg.startsWith("d2") && !p.reg.startsWith("d3") && !/^x1[0-5]$/.test(p.reg)) {
				status.callee_saved_regs_used.add(p.reg);
			}
			// Ext-pool claims (x12-x15 / d24-d31) must still SURVIVE the
			// inline-expansion path's register_allocations clear: an
			// expansion's own loop promotion consults
			// `nir_caller_saved_claimed` (it cannot consult this loop's
			// bindings — the map was cleared), and without the record it
			// reclaims the register for its own local while this loop's
			// bracketed value is live (mandelbrot: byte_val=x13 reclaimed
			// by the inlined mbrot's `outer`).
			if (p.reg.startsWith("d2") || p.reg.startsWith("d3") || /^x1[0-5]$/.test(p.reg)) {
				if (!status.nir_caller_saved_claimed) status.nir_caller_saved_claimed = new Set();
				status.nir_caller_saved_claimed.add(p.reg);
			}
		}
	}

	return promoted;
}
