import { mono_type_name } from "../../build_common/mono_name.ts";
import { has_flag_name } from "../../build_common/nullable_struct.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import { free_scoped_declarations } from "../build_auto_free.ts";
import type BuildStatus from "../BuildStatus.ts";
import type { ScopeArrays } from "../BuildStatus.ts";
import c_function_name from "./c_function_name.ts";
import { struct_global_named } from "./struct_global.ts";

/**
 * Begin a new C scope frame: allocate a fresh declarations array, push it onto
 * c_scope_stack, and make it the active scoped_declarations. Returns the frame
 * so the caller can assign it to status.scoped_declarations (mirroring the
 * existing save/restore idiom). Pair with leave_c_scope at scope exit.
 */
export function enter_c_scope(status: BuildStatus): DeclarationNode[] {
	const frame: DeclarationNode[] = [];
	if (!status.c_scope_stack) status.c_scope_stack = [];
	status.c_scope_stack.push(frame);
	// class_vars joins the copy-on-enter group (mirroring the aarch64
	// backend's stack_offsets_frames): the set is name-keyed, so a
	// declaration inside this frame must not permanently overwrite an
	// enclosing scope's entry, and a sibling scope must never inherit this
	// frame's entries. Without the copy, a class-backed trait local's
	// pointer-storage entry leaked into a same-named value-struct-backed
	// sibling (`var T s = Dog()` then `var T s = Drone()`), whose vtable
	// dispatch then passed the struct by value where its instance pointer
	// was expected — a clang type error (or worse).
	if (!status.class_vars_frames) status.class_vars_frames = [];
	status.class_vars_frames.push(status.class_vars ?? new Set());
	status.class_vars = new Set(status.class_vars ?? []);
	// The array sets are keyed by name too (a `List a` after a block's
	// `Array a` was passed by value).
	const array_vars: ScopeArrays = {
		heap_array_vars: status.heap_array_vars,
		stack_array_vars: status.stack_array_vars,
		stack_array_lengths: status.stack_array_lengths,
	};
	(status.array_vars_frames ??= []).push(array_vars);
	status.heap_array_vars = new Set(status.heap_array_vars ?? []);
	status.stack_array_vars = new Set(status.stack_array_vars ?? []);
	status.stack_array_lengths = new Map(status.stack_array_lengths ?? []);
	return frame;
}

/** Pop the current scope frame from c_scope_stack (scope-exit counterpart to enter_c_scope). */
export function leave_c_scope(status: BuildStatus) {
	status.c_scope_stack?.pop();
	const saved_class_vars = status.class_vars_frames?.pop();
	if (saved_class_vars) status.class_vars = saved_class_vars;
	const saved_array_vars = status.array_vars_frames?.pop();
	if (saved_array_vars) {
		status.heap_array_vars = saved_array_vars.heap_array_vars;
		status.stack_array_vars = saved_array_vars.stack_array_vars;
		status.stack_array_lengths = saved_array_vars.stack_array_lengths;
	}
}

/**
 * Find a declaration by name in the active scope frame or any enclosing frame
 * on c_scope_stack (innermost frame first, so a shadowing inner declaration
 * wins). Returns the mv frame and the declaration's index, so a mv site
 * can resolve and splice a declaration living in an OUTER scope — a `mv`
 * inside an if/loop branch must still transfer ownership of variables
 * declared before the branch (mirrors aarch64's all_scope_frames).
 */
export function find_decl_in_c_scopes(
	status: BuildStatus,
	name: string,
): { frame: DeclarationNode[]; index: number } | undefined {
	const stack = status.c_scope_stack ?? [];
	for (let i = stack.length - 1; i >= 0; i--) {
		const index = stack[i].findIndex((d) => d.name === name);
		if (index !== -1) return { frame: stack[i], index };
	}
	const index = status.scoped_declarations.findIndex((d) => d.name === name);
	return index === -1 ? undefined : { frame: status.scoped_declarations, index };
}

/**
 * Splice a declaration out of whichever scope frame holds it (the current
 * frame or an enclosing frame on c_scope_stack). Used at ownership-transfer
 * sites (`mv` args, alias moves) — without this, a declaration left in an
 * outer frame is reclaimed by that scope's exit cleanup even though the
 * callee/new owner now owns the value (latent double-free).
 */
export function splice_decl_from_c_scopes(
	status: BuildStatus,
	name: string,
): DeclarationNode | undefined {
	const hit = find_decl_in_c_scopes(status, name);
	if (!hit) return undefined;
	// A func local with a runtime owned flag keeps its scope-exit
	// registration: the move may be conditional, and the local may be given a
	// new closure later (in a nested block or a loop), so the move clears the
	// flag (at the statement boundary, or before a `return`'s reclaim)
	// instead of dropping the cleanup.
	const flag = hit.frame[hit.index].closure_owned_flag;
	if (flag) {
		(status.pending_mv_owns_sets ??= []).push(`${flag} = 0;`);
		return hit.frame[hit.index];
	}
	// So does a `mv` struct with a moved flag, when a nested block moves it, or
	// when it's a global, which any function may give a new value.
	const decl = hit.frame[hit.index];
	const on_every_path =
		hit.frame === status.scoped_declarations &&
		!decl.type.is_nullable &&
		!struct_global_named(name, status);
	const moved = on_every_path ? undefined : mark_struct_moved(decl, status);
	if (moved) {
		(status.pending_mv_owns_sets ??= []).push(moved);
		return decl;
	}
	return hit.frame.splice(hit.index, 1)[0];
}

/**
 * Mark the current top frame as a loop body, so break/continue know how far up
 * the scope stack to reclaim. Call AFTER entering the loop body scope.
 */
export function push_c_loop_frame(status: BuildStatus) {
	(status.c_loop_breaks ??= []).push({
		switch_base: status.c_switch_depth ?? 0,
		nursery_depth: status.nursery_stack?.length ?? 0,
	});
	if (!status.c_scope_stack?.length) return;
	if (!status.c_loop_frame_depth) status.c_loop_frame_depth = [];
	status.c_loop_frame_depth.push(status.c_scope_stack.length - 1);
}

/** Call AFTER the loop's closing brace: places the label a `break` from
 *  inside a lowered `switch` jumps to (c_loop_break). */
export function pop_c_loop_frame(status: BuildStatus) {
	status.c_loop_frame_depth?.pop();
	const frame = status.c_loop_breaks?.pop();
	if (frame?.label) status.code += `${frame.label}: ;\n`;
}

/** The C statement for a `break` out of the innermost loop: `break;`, or a
 *  `goto` past the loop when a C `switch` (a lowered `match`) sits between
 *  them and would catch a plain `break`. */
export function c_loop_break(status: BuildStatus): string {
	const frame = status.c_loop_breaks?.[status.c_loop_breaks.length - 1];
	if (!frame || (status.c_switch_depth ?? 0) <= frame.switch_base) return "break;";
	frame.label ??= `_loop_break_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	return `goto ${frame.label};`;
}

/**
 * Reclaim declarations from every scope frame on c_scope_stack — a `return`
 * exits ALL enclosing scopes up to the function boundary, not just the
 * current one, so declarations living in outer frames (e.g. a class instance
 * declared before an `if (...) { ... return }`) must be freed before the
 * jump. Nothing is cleared: sibling return statements and the fall-through
 * path are mutually exclusive at runtime but are ALL emitted, so every path
 * needs its own copy of the frees (the function-tail scope-exit auto_free
 * serves the fall-through). Deferred frees are handled like build_auto_free.
 */
export function reclaim_all_c_scopes(status: BuildStatus) {
	// `for ref x of strings` items: a return inside the loop body leaves the
	// item owning a fresh heap value (an owned RHS stored mid-iteration, flag
	// set) with no writeback to consume it — free it under its owns-flag.
	// Registrations are live exactly while the item's loop body builds, so a
	// return outside the loop never sees the (out-of-scope) flag variable.
	if (status.ref_for_string_items?.size) {
		for (const item_name of status.ref_for_string_items) {
			status.code += `if (_owned_${item_name}) { free(${item_name}.ptr); }\n`;
		}
	}
	for (const reclaim of status.exit_reclaims ?? []) {
		if (reclaim.owner !== status.current_function_name) continue;
		if (reclaim.match && status.return_skip_matches?.has(reclaim.match)) continue;
		reclaim.emit();
	}
	const stack = status.c_scope_stack;
	if (!stack?.length) {
		free_scoped_declarations(status, status.scoped_declarations, true);
	} else {
		for (const frame of stack) {
			free_scoped_declarations(status, frame, true);
		}
	}
	if (status.deferred_frees?.length) {
		status.code += "\n// Deferred frees\n";
		for (const d of status.deferred_frees) {
			if (d.is_nullable) {
				status.code += `if (${d.temp}) { ${d.struct_name}_destroy(${d.temp}); free(${d.temp}); }\n`;
			} else {
				status.code += `${d.struct_name}_destroy(${d.temp}); free(${d.temp});\n`;
			}
		}
	}
}

/**
 * Reclaim declarations from every frame between the current scope and the
 * innermost loop's body frame (inclusive), then return the loop body index.
 * Used by break/continue: the freed declarations' scope-exit auto_free either
 * runs on the (mutually exclusive) non-jump path or is dead code after the
 * jump, so this never double-frees. The innermost frame is cleared afterwards
 * so its dead post-jump auto_free emits nothing.
 */
export function reclaim_to_loop_body(status: BuildStatus): number | undefined {
	const stack = status.c_scope_stack;
	const loopDepth = status.c_loop_frame_depth;
	if (!stack?.length || !loopDepth?.length) return undefined;
	const loopBodyIdx = loopDepth[loopDepth.length - 1];
	for (const reclaim of status.exit_reclaims ?? []) {
		if (reclaim.owner === status.current_function_name && reclaim.loop_depth >= loopDepth.length) {
			reclaim.emit();
		}
	}
	// The non-jump path still frees these, so their string-field records
	// stay (as at a return site).
	for (let i = stack.length - 1; i >= loopBodyIdx; i--) {
		free_scoped_declarations(status, stack[i], true);
	}
	// The innermost frame's scope-exit auto_free is unreachable after the jump
	// (the jump exits that scope), so clear it to avoid emitting dead
	// double-free code. Enclosing frames keep their declarations — their
	// auto_free still serves the non-jump path.
	stack[stack.length - 1].length = 0;
	return loopBodyIdx;
}

/**
 * A local moved into a case payload: the payload owns it now. A `mv` struct
 * says so with its run-time flag, since the case may be built on one path
 * only; any other donor leaves the frame.
 */
export function release_payload_donor(
	hit: { frame: DeclarationNode[]; index: number },
	status: BuildStatus,
): void {
	const moved = mark_struct_moved(hit.frame[hit.index], status);
	if (moved) {
		(status.pending_mv_owns_sets ??= []).push(moved);
	} else {
		hit.frame.splice(hit.index, 1);
	}
}

/**
 * The statement recording at run time that a `mv` struct local was moved out:
 * its flag (c_mv_owns_flags), or for a nullable one, that it's null now.
 */
export function mark_struct_moved(decl: DeclarationNode, status: BuildStatus): string | undefined {
	if (decl.type.is_array) return undefined;
	const type_name = mono_type_name(decl.type);
	const owning =
		!type_name.startsWith("_Tuple_") &&
		!type_name.startsWith("_Anon_") &&
		structs_named(status.structs, type_name).some((s) => s.is_owning && !s.is_class);
	if (!owning) return undefined;
	const flag = status.c_mv_owns_flags?.get(decl.name);
	if (flag) return `${flag} = 1;`;
	const is_param = status.function_ref_params?.has(decl.name);
	return decl.type.is_nullable && !is_param
		? `${has_flag_name(c_function_name(decl.name))} = 0;`
		: undefined;
}
