import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("mv_conditional_move_leak");

/*
 * A conditionally-moved owning `mv` value struct used to leak its
 * `#init`-strdup'd string-field default on the not-moved path: the
 * build-time `moved` set suppressed the scope-exit destroy unconditionally.
 * The local now carries a runtime "moved" flag; the destroy is guarded on
 * it so the not-moved path still frees the struct's fields.
 */

const STRUCT = `
pub mv struct D {
	pub mv markup = ""
}

func take = (mv D d, out bool) {
	return d.markup.length == 0
}
`;

describe("conditional move of an mv struct with a string-field default", () => {
	batch.test(
		"returning branch: not-moved path frees the default",
		`${STRUCT}
func probe = (bool b, out bool) {
	var d = D()
	if b {
		return take(mv d)
	}
	return false
}

const bool b = (Time.now_ms() % 2) == 3
var r = probe(b)
Console.write_line("r=\\{r}")
`,
		"mv_cond_move_return",
		"r=false\n",
	);

	batch.test(
		"fall-through branch: not-moved path frees the default",
		`${STRUCT}
func probe = (bool b, out bool) {
	var d = D()
	if b {
		take(mv d)
	}
	return !b
}

const bool b = (Time.now_ms() % 2) == 3
var r = probe(b)
Console.write_line("r=\\{r}")
`,
		"mv_cond_move_fallthrough",
		"r=true\n",
	);

	batch.test(
		"taken branch: no double-free when the move happens",
		`${STRUCT}
func probe = (bool b, out bool) {
	var d = D()
	if b {
		return take(mv d)
	}
	return false
}

const bool b = (Time.now_ms() % 2) != 3
var r = probe(b)
Console.write_line("r=\\{r}")
`,
		"mv_cond_move_taken",
		"r=true\n",
	);

	batch.test(
		"unconditional move still frees exactly once",
		`${STRUCT}
func probe = (out bool) {
	var d = D()
	return take(mv d)
}

var r = probe()
Console.write_line("r=\\{r}")
`,
		"mv_uncond_move",
		"r=true\n",
	);

	batch.test(
		"no move: default freed at scope exit",
		`${STRUCT}
func probe = (out bool) {
	var d = D()
	return d.markup.length == 0
}

var r = probe()
Console.write_line("r=\\{r}")
`,
		"mv_no_move",
		"r=true\n",
	);
});
