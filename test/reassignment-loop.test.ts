import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("reassignment_loop");

// Regression coverage for class/string reassignment inside a loop across the
// different codegen paths. The constructor path was fixed (anchor in the
// variable's declaration frame); these exercise the other paths. Each must keep
// the live value across iterations with a balanced audit count.

describe("reassignment paths inside a loop", () => {
	batch.test(
		"heap-returning factory function",
		`
mv struct Box { var int v }
mv struct Holder { mv Box c }
func mk = (int n, out Holder) {
    return Holder(mv Box(n))
}
var Holder h = Holder(mv Box(0))
var int i = 1
while i <= 5 {
    h = mk(i)
    i = i + 1
}
Console.write("\\{h.c.v}\\n")
`,
		"loop_reassign_factory",
		"5\n",
	);

	batch.test(
		"ref param reassigned by a function called in a loop",
		`
mv struct Box { var int v }
mv struct Holder { mv Box c }
func replace = (ref Holder h, int n) {
    h = Holder(mv Box(n))
}
var Holder h = Holder(mv Box(0))
var int i = 1
while i <= 5 {
    replace(ref h, i)
    i = i + 1
}
Console.write("\\{h.c.v}\\n")
`,
		"loop_reassign_refparam",
		"5\n",
	);

	batch.test(
		"ref param reassignment outside a loop reclaims the old instance",
		`
mv struct Box { var int v }
mv struct Holder { mv Box c }
func replace = (ref Holder h, int n) {
    h = Holder(mv Box(n))
}
var Holder h = Holder(mv Box(0))
replace(ref h, 7)
Console.write("\\{h.c.v}\\n")
`,
		"refparam_reassign_nonloop",
		"7\n",
	);

	batch.test(
		"string reassignment in a loop",
		`
var string s = "start"
var int i = 1
while i <= 3 {
    s = "iter\\{i}"
    i = i + 1
}
Console.write("\\{s}\\n")
`,
		"loop_reassign_string",
		"iter3\n",
	);

	batch.test(
		"constructor reassignment in a nested if inside a loop",
		`
mv struct Box { var int v }
mv struct Holder { mv Box c }
var Holder h = Holder(mv Box(0))
var int i = 1
while i <= 5 {
    if i > 2 {
        h = Holder(mv Box(i))
    }
    i = i + 1
}
Console.write("\\{h.c.v}\\n")
`,
		"loop_reassign_nested_if",
		"5\n",
	);
});
