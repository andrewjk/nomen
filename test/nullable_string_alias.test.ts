import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("nullable_string_alias");

// A nullable string local assigned from an owned string local must not
// ALIAS it: both slots' auto-frees would release the same buffer (the
// aarch64 backend folded `"heap" + "!"` to rodata and the inferred
// last-use mv transferred the rodata pair into the heap-marked target —
// free(rodata) → SIGABRT). The assignment now dups any non-heap-owned RHS
// (mirroring the C backend's `string_var_owns_heap` mv gate), so the
// target always owns an independent copy.

describe("nullable string local ownership", () => {
	batch.test(
		"assign from owned local, source read after (interpolation)",
		`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = null
	owns = own.copy()
	Console.write("owns=\\{owns}\\n")
	Console.write("own=\\{own}\\n")
}
`,
		"nullable_string_alias_assign",
		"owns=heap!\nown=heap!\n",
		{ raw: true },
	);

	// NOTE: the direct mv spelling now works on both backends — see the
	// "true mv" tests below. This test pins the deep-copy spelling alongside
	// it (both are leak-free for this shape).
	batch.test(
		"assign from owned local as a true last use",
		`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = null
	// NOTE: the direct mv spelling now works on both backends — see the
	// "true mv" tests below. This test pins the deep-copy spelling alongside
	// it (both are leak-free for this shape).
	owns = own.copy()
	Console.write("owns=\\{owns}\\n")
}
`,
		"nullable_string_alias_move",
		"owns=heap!\n",
		{ raw: true },
	);

	batch.test(
		"declare from owned local, both read after",
		`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = own.copy()
	Console.write("owns=\\{owns}\\n")
	Console.write("own=\\{own}\\n")
}
`,
		"nullable_string_alias_decl",
		"owns=heap!\nown=heap!\n",
		{ raw: true },
	);

	batch.test(
		"plain string assign from folded-concat local, reused after",
		`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string s2 = "x"
	s2 = own.copy()
	Console.write("s2=\\{s2}\\n")
	Console.write("own=\\{own}\\n")
}
`,
		"nullable_string_alias_plain",
		"s2=heap!\nown=heap!\n",
		{ raw: true },
	);

	batch.test(
		"reassign the nullable local afterwards",
		`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string own2 = "second" + "!"
	var string? owns = null
	owns = own.copy()
	owns = own2.copy()
	Console.write("owns=\\{owns}\\n")
	Console.write("own=\\{own}\\n")
	Console.write("own2=\\{own2}\\n")
}
`,
		"nullable_string_alias_reassign",
		"owns=second!\nown=heap!\nown2=second!\n",
		{ raw: true },
	);

	// The NOTE above is stale: the direct mv spellings are leak-free on both
	// backends now. The C backend's declare path deferred the moved-donor
	// splice to the string branch, which transfers only when the donor owns
	// heap (a folded-concat local does NOT trip the transfer predicate — it
	// dups and the donor keeps its own scope-exit free).
	batch.test(
		"declare from owned local as a true mv",
		`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = mv own
	Console.write("owns=\\{owns}\\n")
}
`,
		"nullable_string_alias_mv_decl",
		"owns=heap!\n",
		{ raw: true },
	);

	batch.test(
		"assign from owned local as a true mv",
		`
import System

pub func main = (Init init) {
	var string own = "heap" + "!"
	var string? owns = null
	owns = mv own
	Console.write("owns=\\{owns}\\n")
}
`,
		"nullable_string_alias_mv_assign",
		"owns=heap!\n",
		{ raw: true },
	);
});
