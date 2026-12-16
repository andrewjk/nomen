/**
 * Region-scoped pool claims (ASM_PLAN_5 tranche 1): loop-scoped Buffer
 * data-pointer materialization.
 *
 * The plan (nir_regalloc.ts) computes, per NIR loop, the callee-pool
 * registers whose function-wide occupants are dead throughout the loop's
 * blocks. The while-dispatch bracket borrows one around the loop body:
 *
 * - the displaced occupants are spilled to their frame slots at entry and
 *   reloaded at exit (their slots may be stale before the spill — the
 *   register is the current value — so the spill makes the round-trip
 *   coherent);
 * - the loop's loop-invariant Buffer receiver paths (plan-collected: the
 *   receiver root is never written or ref-arg'd inside the loop, and the
 *   loop contains no real call that could reallocate) are derived BEFORE
 *   the loop header into the borrowed register, and `buffer_data_cache`
 *   is pre-seeded (via `status.region_preseed`, which the loop builder
 *   applies after its own snapshot-clear) — so every in-loop accessor
 *   derivation emits nothing and the pointer is materialized once per
 *   LOOP, not once per iteration.
 *
 * Scratch pins (ASM_PLAN_6): a call-free loop whose pools are exhausted
 * borrows x4–x8 instead — registers this loop's emission provably never
 * touches (plan-side scan) and no other claimant ever assigns. Nothing to
 * spill, no claim bit, no restore: the pin dies with the bracket.
 *
 * Induction pins (ASM_PLAN_7 tranche 2): the same scratch borrow for a
 * loop-carried scalar induction (written in the latch, read everywhere) —
 * entry load before the header, name bound for the bracket, final value
 * stored back after the loop. Emit-time loop promotion already covers
 * these while a pool register is free; the region bracket covers the
 * pool-exhausted remainder (the pidigits `pi` receipt).
 *
 * Soundness: the register is in `callee_saved_regs_used` for the whole
 * bracket, so every claimant (loop promotion, staging pins, tree pools,
 * inline expansions) refuses it; occupant liveness disjointness is from
 * the same renamed CFG the allocator assigned with; and the pre-seeded
 * cache keys die with the bracket (the builder's cache is a body-local
 * object, discarded at its exit). Nested loops re-snapshot: an inner loop
 * without its own plan misses and derives inline (today's behavior).
 *
 * Kill-switch: `set_region_pool_enabled(false)` (shared with the planner)
 * makes `region_pool_enter` return null — byte-identical output.
 */

import type BuildStatus from "../build_c/BuildStatus.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import {
	array_data_ptr_derivable,
	emit_array_data_ptr,
	emit_buffer_struct_addr,
} from "./build_access_node.ts";
import { emit_asm } from "./utils/code_buffer.ts";
import { CALLER_SAVED_EXT_X, NIR_SCRATCH_X, region_pool_enabled } from "./utils/nir_regalloc.ts";
import {
	allocate_stack_space,
	emit_promoted_load,
	emit_promoted_store,
	emit_var_load,
} from "./utils/stack_var.ts";

export interface RegionLease {
	/** One borrowed register per pinned receiver (never shared: two
	 *  receivers on one register would alias their data pointers).
	 *  `had_claim` records a pre-existing extension-pool exclusion bit
	 *  (restored, not cleared, at exit). */
	leases: {
		reg: string;
		displaced: { name: string; slot: number; key: string }[];
		had_claim: boolean;
		/** Base-fold registers (ASM_PLAN_6): scratch regs holding
		 *  `reg + base*8` for this pin — released from region_pinned at
		 *  exit, nothing to restore. */
		folds: string[];
	}[];
	/** Loop-induction pins (ASM_PLAN_7 tranche 2): scratch registers
	 *  holding a loop-carried scalar for the bracket — entry load before
	 *  the header, name bound for the bracket, final value stored back
	 *  after the loop. */
	inds: {
		reg: string;
		name: string;
		offset: number;
		type_name: string;
	}[];
}

/** Kill-switch for the scratch-pool receiver hoists (ASM_PLAN_7 tranche 3,
 *  default ON; OFF restores pool-pin-only bracket behavior — byte-identical
 *  output). Separate from the shared region-pool switch so the tranche's
 *  A/B arm isolates exactly the emit-time fallback. */
let scratch_hoist_on = true;

export function scratch_hoist_enabled(): boolean {
	return scratch_hoist_on;
}

export function set_scratch_hoist_enabled(enabled: boolean): void {
	scratch_hoist_on = enabled;
}

/**
 * Pick a scratch register (x8 first) for a refused pin's receiver hoist.
 * The plan's scan verdict (`entry.scratch_ok`) already proved this loop's
 * emission never touches x4–x8; the choice here only steers around every
 * OTHER kind of hold: this entry's own fold registers (preloading a fold
 * from its pin would destroy a hoisted pointer), open brackets'
 * `region_pinned` holds, live data-cache/array-pin entries, and — defense
 * in depth, since no allocator ever assigns x4–x8 — current
 * `register_allocations` bindings. Returns null when every scratch
 * register is spoken for (a missed pin, never a miscompile).
 */
function choose_scratch_fallback(status: BuildStatus, taken: Set<string>): string | null {
	const cached = new Set(status.buffer_data_cache?.values() ?? []);
	for (const reg of NIR_SCRATCH_X) {
		if (taken.has(reg)) continue;
		if (status.region_pinned?.get(reg)) continue;
		if (cached.has(reg)) continue;
		if (status.array_ptr_cache) {
			let hit = false;
			for (const r of status.array_ptr_cache.values()) {
				if (r === reg) {
					hit = true;
					break;
				}
			}
			if (hit) continue;
		}
		let bound = false;
		for (const [, r] of status.register_allocations?.entries() ?? []) {
			if (r === reg) {
				bound = true;
				break;
			}
		}
		if (bound) continue;
		return reg;
	}
	return null;
}

/**
 * Whether a pin register bound in the live `register_allocations` map may
 * still borrow: every name currently bound to it must be proven dead
 * throughout this loop (the plan's per-pin dead-occupant keys, expanded
 * through the shared source-key table — a bound source name owns every key
 * it could be). Function-wide occupants are bound function-wide whether or
 * not they are live here, so a blanket bound check would refuse every
 * occupied register; emit-time promotion claims (loop inductions installed
 * as scopes open — invisible to the plan) own keys outside the dead set
 * and still refuse (the edigits receipt). Without the shared facts, refuse:
 * avoid-mode.
 */
function pin_borrowable(status: BuildStatus, pin: { reg: string; dead: string[] }): boolean {
	// An open bracket's pin is never re-borrowed by a nested loop: the two
	// brackets would round-trip through one home slot (or no slot), and the
	// inner exit would restore the outer pin value into the occupant's home
	// (or lose the outer pin entirely) — the outer resume then reads the
	// wrong value. Nested loops pin other registers or derive inline. The
	// same discipline covers region-scoped source variables (their register
	// holds the loop-local's live value for the whole bracket).
	if (status.region_pinned?.get(pin.reg)) return false;
	// Data-cache entries are evicted below instead (the pointer re-derives
	// on the next miss); fixed-array pins may never be disturbed.
	if (status.array_ptr_cache) {
		for (const r of status.array_ptr_cache.values()) {
			if (r === pin.reg) return false;
		}
	}
	let bound = false;
	for (const [, reg] of status.register_allocations?.entries() ?? []) {
		if (reg === pin.reg) {
			bound = true;
			break;
		}
	}
	// Nothing bound: nothing to clobber (loop promotion installs its own
	// claims into this map as scopes open, so emit-time claims are visible
	// here too).
	if (!bound) return true;
	const shared = status.nir_alloc_shared;
	if (!shared) return false;
	const dead = new Set(pin.dead);
	for (const [name, reg] of status.register_allocations?.entries() ?? []) {
		if (reg !== pin.reg || name === undefined) continue;
		// Fast path: the bound name IS a dead plan occupant of this
		// register — its value is not needed in or across the loop, and
		// the bracket's spill/reload round-trips it. Sibling site keys of
		// the same source live on OTHER registers (any key on this
		// register would be an occupant, hence in the dead set — a pin is
		// only offered when every occupant is dead), so no expansion is
		// needed. Without this, the expansion below vetoes plain occupants
		// via same-source site keys elsewhere (the D4 receipt: x14 bound
		// to borrow1/sum/p_ll/p_val, all dead, refused over hi_prod@N on
		// no register near this loop).
		if (dead.has(name)) continue;
		const keys = shared.source_keys.get(name) ?? [name];
		for (const key of keys) {
			if (!dead.has(key)) return false;
		}
	}
	return true;
}

/**
 * Resolve every displaced occupant's frame slot for the bracket's
 * spill/reload round-trip: reuse one already registered, or PRE-ALLOCATE
 * (the tranche-D-addendum machinery — `preallocated_decl_slots` makes the
 * later declare reuse the exact slot; without the reuse the spill/reload
 * stays sound, just frame-wasteful).
 */
function resolve_displaced(
	status: BuildStatus,
	displaced: { name: string; key: string }[],
): { name: string; slot: number; key: string }[] {
	const resolved: { name: string; slot: number; key: string }[] = [];
	for (const d of displaced) {
		let slot = status.stack_offsets?.get(d.name);
		if (slot === undefined) {
			if (!status.stack_offsets) status.stack_offsets = new Map();
			slot = allocate_stack_space(status, 8, 8);
			status.stack_offsets.set(d.name, slot);
			if (!status.preallocated_decl_slots) status.preallocated_decl_slots = new Map();
			status.preallocated_decl_slots.set(d.name, 8);
		}
		resolved.push({ name: d.name, slot, key: d.key });
	}
	return resolved;
}

/**
 * Borrow a region-free pool register around `node`'s loop: emit the
 * displaced occupants' spills, derive each loop-invariant receiver's data
 * pointer into the register, and publish the cache pre-seed for the loop
 * builder. Region-scoped source variables (plan-assigned loop-contained
 * locals) borrow the remaining free registers the same way and publish
 * their `register_allocations` bindings through `region_preseed.vars` —
 * the loop builder installs them AFTER its snapshot, so its exit restore
 * drops the bindings with the bracket. Returns null when the plan has no
 * entry, the switch is off, a NEON/unroll plan already owns this loop's
 * emission, or no lease resolves.
 */
export function region_pool_enter(
	status: BuildStatus,
	node: BaseNode,
	has_transform_plan: boolean,
): RegionLease | null {
	if (!region_pool_enabled() || has_transform_plan) return null;
	const entry = status.nir_region_free?.get(node);
	if (!entry) return null;
	const has_pins = entry.pins.length > 0 && entry.receivers.length > 0;
	const has_vars = (entry.vars?.length ?? 0) > 0;
	const has_inds = (entry.inds?.length ?? 0) > 0;
	if (!has_pins && !has_vars && !has_inds) return null;

	// A register bound at EMIT time (loop promotion claims install into
	// register_allocations as scopes open — the plan's occupant map can't
	// see them) is NOT borrowable: the plan-time disjointness proof covers
	// only plan-assigned occupants. The edigits receipt: the inner c-loop's
	// induction `c` was promoted into x24 by the outer loop's promotion,
	// and the bracket's digits.data derivation destroyed the induction.
	// Function-wide occupants stay bound in the map whether or not they are
	// live here — the per-pin dead set (not the bare binding) decides those.
	const n = Math.min(entry.pins.length, entry.receivers.length);
	const leases: RegionLease["leases"] = [];
	// Scratch registers this entry already plans to hold: every pin's fold
	// registers. The tranche-3 fallback draws from the same set and must
	// never collide (preloading a fold from its pin would destroy a
	// hoisted data pointer). Planned induction registers are NOT seeded —
	// the ind assignment below skips the fallback's choices instead, and
	// seeding them would refuse an ind its own planned register. Gated on
	// the kill-switch so the OFF arm reserves nothing and stays
	// byte-identical.
	const taken_scratch = new Set<string>();
	if (scratch_hoist_enabled()) {
		for (const p of entry.pins) {
			for (const f of p.folds ?? []) taken_scratch.add(f.reg);
		}
	}
	const entries: {
		key: string;
		reg: string;
		folds?: { base: string; reg: string }[];
	}[] = [];
	for (let i = 0; i < n; i++) {
		const pin = entry.pins[i];
		const receiver = entry.receivers[i];
		// A heap array pin holds the array's data pointer (`@arr:<name>`)
		// or its length (`@len:<name>`); one whose pointer can't be derived
		// from its name stays unpinned.
		const array_length = receiver.key.startsWith("@len:");
		const array_name =
			receiver.key.startsWith("@arr:") || array_length ? receiver.key.slice(5) : null;
		if (array_name !== null && !array_data_ptr_derivable(array_name, status)) continue;
		const resolved = resolve_displaced(status, pin.displaced);
		let reg = pin.reg;
		// Scratch-fallback pin (ASM_PLAN_7 tranche 3): the planned register
		// is not borrowable at emission time — most often an ENCLOSING
		// bracket's pin holds it, a state the plan cannot see (the
		// spectral-norm receipt: the j-loop's planned x27 rode the i-loop's
		// u pin, so the j-loop re-derived u.data every iteration). The
		// scan verdict published with the entry proves this loop's
		// emission never touches x4–x8 — no real call, no unsafe statement
		// shape, every inline accessor confined to x0–x3 — so a scratch
		// register holds the data pointer for the bracket instead: same
		// derivation, nothing to spill, no claim bits, released with the
		// bracket.
		let scratch_fallback = false;
		if (!pin_borrowable(status, pin)) {
			const fallback =
				entry.scratch_ok && scratch_hoist_enabled()
					? choose_scratch_fallback(status, taken_scratch)
					: null;
			if (!fallback) continue;
			reg = fallback;
			scratch_fallback = true;
			taken_scratch.add(fallback);
		}
		if (!scratch_fallback) {
			// The register must not already hold a cache entry
			// (function-wide claims were checked at plan time;
			// emission-time claims are evicted — the pointer is re-derived
			// on the next miss).
			if (status.buffer_data_cache) {
				for (const [k, v] of status.buffer_data_cache) {
					if (v === reg) status.buffer_data_cache.delete(k);
				}
			}
			for (const d of resolved) {
				emit_asm(status, `str ${reg}, [x29, #${d.slot}]\n`);
			}
		}
		let had_claim = false;
		if (!scratch_fallback && CALLER_SAVED_EXT_X.includes(reg)) {
			// Extension-pool pins are caller-saved: no prologue save (the
			// entry spill + exit reload round-trips the displaced occupant
			// within the function). Exclusion rides
			// nir_caller_saved_claimed — the same split the buffer pipeline
			// uses for its x12–x15 hoists. A pre-existing bit is restored,
			// not cleared, at exit.
			if (!status.nir_caller_saved_claimed) status.nir_caller_saved_claimed = new Set();
			had_claim = status.nir_caller_saved_claimed.has(reg);
			status.nir_caller_saved_claimed.add(reg);
		} else if (!scratch_fallback && !NIR_SCRATCH_X.includes(reg)) {
			if (!status.callee_saved_regs_used) status.callee_saved_regs_used = new Set();
			status.callee_saved_regs_used.add(reg);
		}
		// Scratch pins (ASM_PLAN_6: x4–x8) take NEITHER claim set: they
		// have no allocator role anywhere (no pool ever assigns them), the
		// plan's scan proved this loop's emission cannot touch them, and
		// the pin is dead after the bracket (the pre-seeded cache dies with
		// the loop builder's snapshot restore) — so there is nothing to
		// save, spill, or restore. The `region_pinned` refcount below is
		// the only guard they need (nested brackets and loop promotion must
		// not touch the register while a pin is open).
		// Publish the active pin so loop promotion's sharing path refuses
		// it: the interference adjacency cannot see the pin, and sharing a
		// loop local onto it destroys one of them (the knucleotide
		// count_seq receipt). Reference-counted for nesting (an inner
		// bracket may borrow the same register — stack discipline restores
		// the outer pin at its exit — so the refusal lifts only when the
		// last bracket closes).
		if (!status.region_pinned) status.region_pinned = new Map();
		status.region_pinned.set(reg, (status.region_pinned.get(reg) ?? 0) + 1);
		if (array_name !== null) {
			emit_array_data_ptr(array_name, status);
			if (array_length) emit_asm(status, `ldr x9, [x9, #-8]\n`);
		} else {
			emit_buffer_struct_addr(receiver.node, status);
			emit_asm(status, `ldr x9, [x9, #8]\n`);
		}
		emit_asm(status, `mov ${reg}, x9\n`);
		// Base-folded addressing (ASM_PLAN_6 tranche 3): preload each
		// plan-assigned fold register with `pin + base*8`. The base is
		// loop-invariant (plan-proved) and its slot/register was written
		// before the bracket opens (the VN preheader declares emit as
		// sibling statements ahead of the loop), so the fold stays valid
		// for the whole bracket; matching `base + var` accessor indexes
		// then emit `[fold, var, lsl #3]` with no per-iteration base read
		// and no add. A fold whose base storage turned out untrustworthy
		// is simply never consulted — the emit-side lookup re-gates every
		// match against the live maps.
		const fold_regs: string[] = [];
		for (const f of pin.folds ?? []) {
			if (/^\d+$/.test(f.base)) {
				// Literal base: the fold is a constant offset.
				emit_asm(status, `add ${f.reg}, ${reg}, #${Number(f.base) * 8}\n`);
			} else {
				emit_var_load(status, "x10", f.base, 8);
				emit_asm(status, `add ${f.reg}, ${reg}, x10, lsl #3\n`);
			}
			status.region_pinned.set(f.reg, (status.region_pinned.get(f.reg) ?? 0) + 1);
			fold_regs.push(f.reg);
		}
		entries.push({ key: receiver.key, reg, folds: pin.folds ?? [] });
		leases.push({
			reg,
			displaced: scratch_fallback ? [] : resolved,
			had_claim,
			folds: fold_regs,
		});
	}
	// Region-scoped source variables: borrow their registers with the same
	// displaced-occupant round-trip and claim bookkeeping, and publish the
	// bindings for the loop builder to install after its snapshots (its
	// exit restores drop them — a register-bound loop local never leaks
	// past the bracket). Plain names go straight into
	// `register_allocations`; site-keyed vars install into
	// `nir_site_allocs` and bind at their declare sites. The var is
	// defined inside the loop and dead after it, so no entry load and no
	// exit store-back — only the displaced occupants' spill/reload frames
	// the borrow.
	const var_bindings: { name: string; reg: string; key?: string }[] = [];
	for (const v of entry.vars ?? []) {
		const resolved = resolve_displaced(status, v.displaced);
		if (!pin_borrowable(status, v)) continue;
		if (status.buffer_data_cache) {
			for (const [k, creg] of status.buffer_data_cache) {
				if (creg === v.reg) status.buffer_data_cache.delete(k);
			}
		}
		for (const d of resolved) {
			emit_asm(status, `str ${v.reg}, [x29, #${d.slot}]\n`);
		}
		let had_claim = false;
		if (CALLER_SAVED_EXT_X.includes(v.reg)) {
			if (!status.nir_caller_saved_claimed) status.nir_caller_saved_claimed = new Set();
			had_claim = status.nir_caller_saved_claimed.has(v.reg);
			status.nir_caller_saved_claimed.add(v.reg);
		} else {
			if (!status.callee_saved_regs_used) status.callee_saved_regs_used = new Set();
			status.callee_saved_regs_used.add(v.reg);
		}
		if (!status.region_pinned) status.region_pinned = new Map();
		status.region_pinned.set(v.reg, (status.region_pinned.get(v.reg) ?? 0) + 1);
		var_bindings.push(
			v.key ? { name: v.name, reg: v.reg, key: v.key } : { name: v.name, reg: v.reg },
		);
		leases.push({ reg: v.reg, displaced: resolved, had_claim, folds: [] });
	}
	// Loop inductions (ASM_PLAN_7 tranche 2): scratch-pinned loop-carried
	// scalars. The entry load seeds the register with the pre-loop value;
	// the loop builder binds the name for the bracket (after its snapshot
	// — the exit restore drops it); the exit store-back publishes the
	// final value. An enclosing loop's promotion (or the function plan)
	// already holding the name wins instead: its bracket keeps every
	// access coherent through its own register, and entry-loading the
	// stale slot here would corrupt it (the edigits receipt's shape).
	const ind_bindings: { name: string; reg: string }[] = [];
	const ind_leases: RegionLease["inds"] = [];
	// Scratch regs holding live data-cache entries are never borrowed
	// (the pin block evicts its own; a fallback choice below must steer
	// around everyone else's).
	const cached_regs = new Set(status.buffer_data_cache?.values() ?? []);
	const taken_ind_regs = new Set<string>();
	for (const ind of entry.inds ?? []) {
		if (status.register_allocations?.get(ind.name)) continue;
		const offset = status.stack_offsets?.get(ind.name);
		if (offset === undefined) continue;
		// The planned register first, then any free scratch register: the
		// plan's scan proves this loop's emission never touches ANY of
		// x4–x8 (see inline_call_scratch_safe), so fallback within the set
		// is sound — a nested bracket's holds refuse via region_pinned,
		// and the worst case is a missed pin, never a miscompile. (The
		// try_count/pi shape: the outer induction keeps x8, the hotter
		// inner one falls back to x7 — both win.)
		let chosen: string | null = null;
		for (const reg of [ind.reg, ...NIR_SCRATCH_X.filter((r) => r !== ind.reg)]) {
			if (taken_ind_regs.has(reg)) continue;
			if (taken_scratch.has(reg)) continue;
			if (cached_regs.has(reg)) continue;
			if (!pin_borrowable(status, { reg, dead: ind.dead })) continue;
			chosen = reg;
			break;
		}
		if (!chosen) continue;
		emit_promoted_load(status, chosen, offset, ind.type_name);
		if (!status.region_pinned) status.region_pinned = new Map();
		status.region_pinned.set(chosen, (status.region_pinned.get(chosen) ?? 0) + 1);
		ind_bindings.push({ name: ind.name, reg: chosen });
		ind_leases.push({ reg: chosen, name: ind.name, offset, type_name: ind.type_name });
		taken_ind_regs.add(chosen);
	}
	if (leases.length === 0 && ind_leases.length === 0) return null;
	status.region_preseed = { node, entries, vars: var_bindings, inds: ind_bindings };
	return { leases, inds: ind_leases };
}

/**
 * Close the lease: the loop builder's exit already restored its own cache
 * snapshot (the pre-seeded entries were body-local and discarded with it),
 * so only the displaced occupants' reloads and the claim bookkeeping
 * remain.
 */
export function region_pool_exit(status: BuildStatus, lease: RegionLease | null): void {
	if (!lease) return;
	for (const l of lease.leases) {
		// The pin STAYS in callee_saved_regs_used: the plan claims it
		// function-wide (plan.callee_saved → the prologue/epilogue
		// save/restore patch), so deleting it here would drop it from the
		// post-body patch and the function would destroy the CALLER's
		// value in that register (the layout corruption receipt).
		for (const d of l.displaced) {
			emit_asm(status, `ldr ${l.reg}, [x29, #${d.slot}]\n`);
		}
		// The promotion-sharing refusal lifts when the last bracket holding
		// the register closes (nesting: an inner bracket borrowing the same
		// register decrements to the outer's count — the outer pin stays
		// protected).
		const depth = (status.region_pinned?.get(l.reg) ?? 1) - 1;
		if (depth <= 0) status.region_pinned?.delete(l.reg);
		else status.region_pinned?.set(l.reg, depth);
		// Extension-pool exclusion is bracket-scoped (unlike callee pins,
		// which must persist for the prologue patch): the pin is dead, the
		// displaced occupant restored, so later loops may use the register
		// again. A pre-existing bit is restored, not cleared.
		if (depth <= 0 && CALLER_SAVED_EXT_X.includes(l.reg) && !l.had_claim) {
			status.nir_caller_saved_claimed?.delete(l.reg);
		}
		// Base-fold registers release their region_pinned claim with the
		// bracket; there is nothing to restore (scratch regs, dead after
		// the bracket — the fold cache entries die with the loop builder's
		// snapshot restore).
		for (const fr of l.folds) {
			const fd = (status.region_pinned?.get(fr) ?? 1) - 1;
			if (fd <= 0) status.region_pinned?.delete(fr);
			else status.region_pinned?.set(fr, fd);
		}
	}
	// Induction store-backs (ASM_PLAN_7 tranche 2): the register still
	// holds the loop's final value — the builder's own promoted
	// store-backs above touched only other registers (region_pinned
	// keeps every claimant off this one), and the binding the body used
	// was already dropped by the builder's exit restore. Width-aware: a
	// full-width str into a sub-word slot would clobber its neighbors.
	for (const ind of lease.inds) {
		emit_promoted_store(status, ind.reg, ind.offset, ind.type_name);
		const depth = (status.region_pinned?.get(ind.reg) ?? 1) - 1;
		if (depth <= 0) status.region_pinned?.delete(ind.reg);
		else status.region_pinned?.set(ind.reg, depth);
	}
	status.region_preseed = undefined;
}
