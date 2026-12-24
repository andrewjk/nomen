import emission_label from "../build_common/emission_label.ts";
import { is_overloaded, mangled_label } from "../check/utils/function_overload.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import StructNode from "../nodes/StructNode.ts";
import type BuildStatus from "./BuildStatus.ts";
import c_function_name from "./utils/c_function_name.ts";
import c_type from "./utils/c_type.ts";

/**
 * Emit an `foreign func`: a marshalling adapter under the function's normal
 * emission label that forwards to the C symbol (named by the declared Nomen
 * name). Call sites need no special handling — they emit a normal call to
 * the label.
 *
 * Free externs keep the parse-assigned `foreign_<name>` label; method
 * externs take the normal `Struct_method` label (passed via `struct_node`),
 * so the adapter — not the C symbol — owns the collision-prone bare name
 * (e.g. an adapter literally named `sqrt` would interpose libc and recurse
 * into itself).
 *
 * Marshalling rules (first cut, see CORE_RAW.md):
 * - string params stay FAT at the adapter boundary (call sites pass
 *   nomen_string by value); the symbol call marshals to the thin `char*`
 *   (`.ptr`). The buffer is NUL-terminated at ptr[len], so libc consumers
 *   work unchanged.
 * - a string RETURN wraps the symbol's char* result into a fat
 *   nomen_string with `strlen` for the len half — the caller receives an
 *   owned, correctly-sized string: `mv out string` takes the symbol's heap
 *   string over, plain `out string` copies it (NULL reads as "").
 * - scalars pass through 1:1 (float widens to double via c_type).
 *
 * The C symbol needs no prototype here: the prelude includes
 * stdio/stdlib/string/math, so libc declarations are already visible.
 */
export default function build_foreign(
	node: FunctionNode,
	status: BuildStatus,
	struct_node?: StructNode,
) {
	const method_label = struct_node
		? is_overloaded(struct_node, node.name)
			? mangled_label(node, struct_node.name)
			: `${struct_node.name}_${node.name.replace(/#/g, "")}`
		: undefined;
	const label = c_function_name(method_label ?? emission_label(node));
	const symbol = node.name.replace(/#/g, "");

	const param_texts: string[] = [];
	const arg_texts: string[] = [];
	for (const param of node.params) {
		const pname = c_function_name(param.name);
		if (param.type.name === "string") {
			param_texts.push(`nomen_string ${pname}`);
			arg_texts.push(`${pname}.ptr`);
		} else {
			param_texts.push(`${c_type(param.type.name)} ${pname}`);
			arg_texts.push(pname);
		}
	}

	const returns_string = node.return_type.name === "string";
	const returns_address = node.return_type.name === "uint64";
	let ret_text: string;
	if (!node.return_type.name) {
		ret_text = "void";
	} else if (returns_string) {
		ret_text = "nomen_string";
	} else {
		ret_text = c_type(node.return_type.name);
	}

	const signature = `${ret_text} ${label}(${param_texts.join(", ")})`;
	status.headers += `// Extern ${node.name} -> ${symbol}\n${signature};\n`;
	// A `uint64` foreign param is a raw address or a plain number (`size_t`):
	// only the symbol's prototype says which. It is passed as the integer it
	// is, and C converts it to a pointer where the symbol takes one.
	const passes_addresses = node.params.some((p) => p.type.name === "uint64");
	if (passes_addresses) {
		status.code += `#pragma GCC diagnostic push\n`;
		status.code += `#pragma GCC diagnostic ignored "-Wint-conversion"\n`;
	}
	status.code += `${signature} {\n`;
	const call_args = arg_texts.join(", ");
	if (returns_string) {
		// The caller owns (and frees) a string result. `mv out string` hands
		// over a heap string the symbol allocated; a plain `out string` is
		// the symbol's own memory (getenv), so copy it. NULL reads as ""
		// (copied, so it is owned too).
		status.code += `char* _r = ${symbol}(${call_args});\n`;
		if (!node.foreign_copies_return) {
			status.code += `if (!_r) return nomen_str_dup((nomen_string){ "", 0 });\n`;
			status.code += `return (nomen_string){ _r, (long long)strlen(_r) };\n`;
		} else {
			status.code += `if (!_r) _r = "";\n`;
			status.code += `return nomen_str_dup((nomen_string){ _r, (long long)strlen(_r) });\n`;
		}
	} else if (returns_address) {
		// A `uint64` foreign return is a raw address (malloc/calloc/realloc):
		// re-interpret the symbol's pointer result as an integer.
		status.code += `return (unsigned long long)(size_t)${symbol}(${call_args});\n`;
	} else if (node.return_type.name) {
		status.code += `return ${symbol}(${call_args});\n`;
	} else {
		status.code += `${symbol}(${call_args});\n`;
	}
	status.code += `}\n`;
	if (passes_addresses) status.code += `#pragma GCC diagnostic pop\n`;
	status.code += `\n`;
}
