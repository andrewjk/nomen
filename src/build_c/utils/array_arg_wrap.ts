import type BaseNode from "../../nodes/BaseNode.ts";
import type ParameterNode from "../../nodes/ParameterNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import build_node from "../build_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import c_type from "./c_type.ts";
import { begin_code_scratch, end_code_scratch } from "./code_scratch.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * A by-value heap `Array<T>` parameter is a `struct Array_<T>*` (header,
 * then elements). A non-heap argument — a stack local `T a[N]`, or a raw
 * `T[]` / `...T` param lowered to `T *xs` — would pass the bare element
 * pointer, and the callee reads `xs[1]` as the length (`xs + xs` inside a
 * function taking `int[] xs`). The checker copies a stack local into a heap
 * temp, but a raw param has no length until a call site stamps one, so it
 * reaches the build bare. Wrap each such argument in a header temp, as a
 * non-heap Array receiver is (array_receiver_wrap).
 *
 * The temps must outlive the call, so they're declared in a statement
 * expression around it: emit `prefix` before the call, each wrapped
 * argument's text from `args` in its place, and `; })` after the call.
 * `params[i]` is the callee parameter that `args[i]` binds.
 */
export default function array_arg_wraps(
	args: BaseNode[],
	params: ParameterNode[] | undefined,
	status: BuildStatus,
): { prefix: string; args: Map<number, string> } | undefined {
	if (!params) return undefined;
	let prefix = "";
	const wrapped = new Map<number, string>();
	for (let i = 0; i < args.length; i++) {
		const param = params[i];
		if (!param || param.is_self_param || param.is_variadic) continue;
		if (param.is_ref || param.type?.is_ref || param.type?.is_view) continue;
		if (param.type?.storage_kind !== "heap_array" || param.type.elem) continue;
		const arg = args[i];
		if (arg.node_type !== "value") continue;
		const name = (arg as ValueNode).value;
		const arg_type = type_from_value_node(arg);
		if (!arg_type?.is_array || arg_type.is_array_heap || arg_type.is_view || arg_type.elem) {
			continue;
		}
		if (arg_type.name !== param.type.name) continue;
		if (status.heap_array_vars?.has(name)) continue;
		let length: string | undefined;
		if (status.stack_array_lengths?.has(name)) {
			length = status.stack_array_lengths.get(name);
		} else if (arg_type.length) {
			const saved = begin_code_scratch(status);
			build_node(arg_type.length, status);
			length = end_code_scratch(status, saved);
		} else if (status.function_variadic_params?.has(name)) {
			length = `_${name}_len`;
		}
		if (!length) continue;
		const saved = begin_code_scratch(status);
		status.suppress_dereference = true;
		build_node(arg, status);
		status.suppress_dereference = false;
		const src = end_code_scratch(status, saved);
		const mono = `Array_${param.type.name}`;
		const elem_c = c_type(arg_type.name);
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		const wrap = `_arga_${id}`;
		const bytes = `${length} * sizeof(${elem_c})`;
		// A runtime length can't size a struct member (no VLA members): use a
		// flat byte buffer with the header at its start, as the receiver does.
		prefix +=
			`char ${wrap}[sizeof(struct ${mono}) + ${bytes}]; ` +
			`((struct ${mono}*)${wrap})->_vt = 0; ((struct ${mono}*)${wrap})->length = ${length}; ` +
			`memcpy(${wrap} + sizeof(struct ${mono}), ${src}, ${bytes}); `;
		wrapped.set(i, `(struct ${mono}*)${wrap}`);
	}
	if (!wrapped.size) return undefined;
	return { prefix: `({ ${prefix}`, args: wrapped };
}
