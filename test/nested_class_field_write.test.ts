import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("nested_class_field_write");

// Regression: a nested field write through a CLASS-typed field (`a.x.s = …`)
// must dereference the intermediate pointer, not target the pointer slot.
// aarch64 computed the base as `&a->x` (the slot) and stored past the field;
// C stored a rodata literal into the always-heap class string field and then
// `<Class>_destroy` freed it (invalid free).
describe("nested write through a class-typed field", () => {
	batch.test(
		"string literal assigned into a mv-class field",
		`
mv struct Inner { mv s = "" }
mv struct A { mv x = Inner() }

var a = A()
a.x.s = "value one"
Console.write_line(a.x.s)
`,
		"nested_class_field_string_literal",
		"value one\n",
	);

	// Landed with the B1 backend cutover: the nested-hop store strdups and
	// the scope-exit destroy frees it.
	batch.test(
		"heap string assigned into a mv-class field",
		`
mv struct Inner { mv s = "" }
mv struct A { mv x = Inner() }

var a = A()
a.x.s = 42.to_string()
Console.write_line(a.x.s)
`,
		"nested_class_field_string_heap",
		"42\n",
	);

	batch.test(
		"int field through a mv-class field",
		`
mv struct Inner { var n = 0 }
mv struct A { mv x = Inner() }

var a = A()
a.x.n = 42
Console.write_line(a.x.n.to_string())
`,
		"nested_class_field_int",
		"42\n",
	);

	batch.test(
		"string field two class hops deep",
		`
mv struct Deep { mv s = "" }
mv struct Mid { mv d = Deep() }
mv struct A { mv m = Mid() }

var a = A()
a.m.d.s = "hi"
Console.write_line(a.m.d.s)
`,
		"nested_class_field_two_hops",
		"hi\n",
	);

	batch.test(
		"value struct nested inside a class field",
		`
struct Point { var x = 0 }
mv struct Holder { var p = Point() }

var h = Holder()
h.p.x = 7
Console.write_line(h.p.x.to_string())
`,
		"nested_class_field_value_struct",
		"7\n",
	);
});
