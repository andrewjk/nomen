import type BuildStatus from "../build_c/BuildStatus.ts";
import type { NirStmt } from "../nir/nir.ts";
import IfElseNode from "../nodes/IfElseNode.ts";
import { emit_cond_branch } from "./build_operation_node.ts";
import { build_block_with_cursor } from "./emit_nir.ts";
import { enter_scope_frame, exit_scope_frame } from "./utils/auto_destroy.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import { with_dest_hints_parked } from "./utils/dest_hints.ts";

let label_counter = 0;

export function reset_label_counter() {
	label_counter = 0;
}

/** Allocate the next if-statement label number (shared with the NIR-driven
 *  emission path so both produce identical label numbering). */
export function next_if_label(): number {
	return label_counter++;
}

export default function build_if_else_node(
	node: IfElseNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "if" },
) {
	return with_dest_hints_parked(status, () => build_if_else_node_inner(node, status, nir));
}

function build_if_else_node_inner(
	node: IfElseNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "if" },
) {
	// An if with no condition is an internal-invariant violation: the checker
	// never produces one (every IfElseNode is parsed or desugared with a
	// condition). The historic Init-main desugar residue routed a malformed
	// node here and TypeError'd the build driver with no diagnosis. This is
	// the ground-truth backstop — the build fails with the offending node
	// instead of crashing.
	if (!node.condition) {
		if (!status.build_errors) status.build_errors = [];
		status.build_errors.push({
			message: `aarch64 cannot build an if with no condition — an unlowered if node reached the emitter (internal-invariant violation)`,
			start: node.start,
		});
		return;
	}

	const label = next_if_label();
	const old_scoped_declarations = enter_scope_frame(status);

	// Branch-aware condition lowering: comparisons branch directly off the
	// operand `cmp` instead of materializing a 0/1 into x0 first.
	emit_cond_branch(
		node.condition,
		node.else_branch ? `else_${label}` : `end_${label}`,
		false,
		status,
	);
	ensure_newline(status);

	// Snapshot the Buffer data-pointer cache before the conditional so each
	// branch starts from the dominating (pre-branch) state. A cache entry
	// loaded inside one branch is dropped on restore, which is sound: it is
	// not valid in a sibling branch that may not have executed the load.
	const pre_cache = status.buffer_data_cache;
	const pre_array_cache = status.array_ptr_cache;

	// heap_string_fields records are per-path "may be heap" facts. Each
	// branch gets a copy of the pre-branch set — the then branch's records
	// describe a path that did not run when the else branch builds, and
	// trusting them made the else branch's store free the still-constructed
	// literal as heap. The join keeps the union (a field recorded by EITHER
	// branch holds heap on that path, so the scope-exit reclaim must cover
	// both); mirroring the C backend's build_if_else_node.
	const pre_heap_string_fields = status.heap_string_fields;

	if (node.else_branch) {
		// Each branch is its OWN scope: a `then`-branch local (e.g. a heap
		// string) must not stay visible while the `else` branch builds, or a
		// `return`/fall-through cleanup in the else branch would free it a
		// second time (it was already released at the then-branch's end).
		const then_frame = enter_scope_frame(status);
		status.buffer_data_cache = new Map(pre_cache);
		status.array_ptr_cache = new Map(pre_array_cache);
		status.heap_string_fields = new Set(pre_heap_string_fields ?? []);
		build_block_with_cursor(node.if_branch!, nir?.then_branch, status);
		const then_fields = status.heap_string_fields;
		exit_scope_frame(status, then_frame);
		emit_asm(status, `b end_${label}\n`);
		emit_asm(status, `else_${label}:\n`);
		const else_frame = enter_scope_frame(status);
		status.buffer_data_cache = new Map(pre_cache);
		status.array_ptr_cache = new Map(pre_array_cache);
		status.heap_string_fields = new Set(pre_heap_string_fields ?? []);
		build_block_with_cursor(node.else_branch, nir?.else_branch, status);
		const else_fields = status.heap_string_fields;
		exit_scope_frame(status, else_frame);
		const merged = new Set(pre_heap_string_fields ?? []);
		for (const key of then_fields ?? []) merged.add(key);
		for (const key of else_fields ?? []) merged.add(key);
		status.heap_string_fields = merged;
	} else {
		if (node.if_branch) {
			const then_frame = enter_scope_frame(status);
			status.buffer_data_cache = new Map(pre_cache);
			status.array_ptr_cache = new Map(pre_array_cache);
			status.heap_string_fields = new Set(pre_heap_string_fields ?? []);
			build_block_with_cursor(node.if_branch, nir?.then_branch, status);
			exit_scope_frame(status, then_frame);
		}
	}

	status.buffer_data_cache = pre_cache;
	status.array_ptr_cache = pre_array_cache;

	emit_asm(status, `end_${label}:\n`);

	exit_scope_frame(status, old_scoped_declarations);
}
