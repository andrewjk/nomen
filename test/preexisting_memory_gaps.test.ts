import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("preexisting_memory_gaps");

// Regression tests for the old pre-existing memory gaps (NOT nullable-specific).
// These used to leak and were documented as known gaps: class temporaries
// (constructor results not bound to a variable) passed to non-mv parameters
// were never anchored, so nobody freed them. The struct/move refactor closed
// the family (mv temporaries are transferred/reclaimed); these tests pin the
// fixes — any regression here fails with `LEAK:` from the audit runtime.
describe("pre-existing memory gaps", () => {
	batch.test(
		"class temporary passed to non-mv param leaks",
		`
mv struct Box {
	var int v
}
func take = (Box x) {
	Console.write_line("\\{x.v}")
}
take(Box(5))
`,
		"gap_temp_nonmov_param",
		"5\n",
	);

	batch.test(
		"class temporary passed to nullable non-mv param leaks",
		`
mv struct Box {
	var int v
}
func take = (Box? x) {
	if x != null {
		Console.write_line("\\{x.v}")
	}
}
take(Box(5))
`,
		"gap_temp_nullable_param",
		"5\n",
	);

	batch.test(
		"forwarding a non-mv param to another non-mv param leaks the temporary",
		`
mv struct Box {
	var int v
}
func inner = (Box x) {
	Console.write_line("\\{x.v}")
}
func outer = (Box y) {
	inner(y)
}
outer(Box(5))
`,
		"gap_forwarded_param",
		"5\n",
	);

	batch.test(
		"class temporary in a loop compounds leak",
		`
mv struct Box {
	var int v
}
func take = (Box x) {
}
func test = () {
	var int i = 0
	while i < 5 {
		take(Box(i))
		i = i + 1
	}
}
test()
Console.write("done")
`,
		"gap_temp_loop",
		"done",
	);

	batch.test(
		"?? eagerly evaluates fallback, leaking it when unused",
		`
mv struct Box {
	var int v
}
func make = (Box? x, out Box) {
	return x ?? Box(99)
}
func test = () {
	var Box a = make(Box(5))
	Console.write_line("\\{a.v}")
}
test()
`,
		"gap_coalesce_eager",
		"5\n",
	);

	batch.test(
		"class temporary field access leaks the instance",
		`
mv struct Box {
	var int v
}
func getV = (Box b, out int) {
	return b.v
}
Console.write_line("\\{getV(Box(5))}")
`,
		"gap_temp_field_access",
		"5\n",
	);

	batch.test(
		"multiple class temporaries in one call all leak",
		`
mv struct Box {
	var int v
}
func take2 = (Box a, Box b) {
	Console.write_line("\\{a.v + b.v}")
}
func test = () {
	take2(Box(1), Box(2))
}
test()
Console.write("done")
`,
		"gap_multi_temp",
		"3\ndone",
	);

	batch.test(
		"class temporary stored via field then owner leaks old",
		`
mv struct Box {
	var int v
	func #destroy = (ref self) {
		Console.write_line("d\\{self.v}")
	}
}
mv struct Holder {
	mv Box c
}
func make = (int n, out Box) {
	return Box(n)
}
func test = () {
	var Holder h = Holder(mv Box(0))
	h.c = make(1)
	h.c = make(2)
}
test()
Console.write("done")
`,
		"gap_field_factory_reassign",
		"d0\nd1\nd2\ndone",
	);
});
