import { tuple_helpers_c } from "../build_common/tuple_helpers.ts";
import RawNode from "../nodes/RawNode.ts";
import type BuildStatus from "./BuildStatus.ts";
import { c_typedef_mangling } from "./utils/c_type.ts";

export default function build_raw_node(node: RawNode, status: BuildStatus) {
	// Target selection happened at the fold (stage 5, docs/COMPTIME.md)
	// — only blocks that exist for this target survive to the backends. On
	// the C backend every surviving block is C source; the `#raw("c")`
	// dialect is the aarch64 companion's concern.
	const code = node.value;
	const scope = node.scope ?? "block";
	// A tuple string helper the body calls (Channel's `T_tuple_copy`).
	if (code) status.headers += tuple_helpers_c(code, status);
	if (code) {
		if (scope === "file") {
			if (!status.emitted_file_scope_blocks) {
				status.emitted_file_scope_blocks = new Set();
			}
			// Dedup: generic struct monomorphization emits the same file-scope
			// block (pool infrastructure, type defs, etc.) multiple times.
			if (status.emitted_file_scope_blocks.has(code)) return;
			status.emitted_file_scope_blocks.add(code);
			// A block's `static` helpers serve the functions around them,
			// which the whole-program prune (prune_c_functions.ts) may drop:
			// a helper left without callers is expected, not a warning.
			const block =
				`#pragma GCC diagnostic push\n` +
				`#pragma GCC diagnostic ignored "-Wunused-function"\n` +
				`#pragma GCC diagnostic ignored "-Wunused-variable"\n` +
				`${code}\n` +
				`#pragma GCC diagnostic pop\n`;
			if (status.emit_mode === "system" && c_typedef_mangling()) {
				// A GUI system TU: the Controls library's file-scope blocks
				// DEFINE shared globals and helpers (nomen_last_click_kind,
				// nomen_pane_register…). Its header is included by every user
				// TU linked against it, so in the header each definition would
				// land in both objects — they go in the system TU's own code
				// instead (spliced after its `#include "main.h"` in build.ts).
				status.system_file_scope_code = (status.system_file_scope_code ?? "") + block;
			} else {
				status.headers += block;
			}
		} else {
			// Raw bodies see fat nomen_string params directly (there is no
			// thin ABI — see docs/MEMORY.md): a C `char*` is the explicit
			// `.ptr` half, and the body is emitted verbatim.
			status.code += `${code}\n`;
		}
	}
}
