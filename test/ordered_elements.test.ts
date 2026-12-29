import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

const batch = output_batch("ordered_elements");

const version = `
struct Version {
	var int major

	func #op_cmp = (self, Version other, out int) {
		return self.major - other.major
	}
}
`;

// `a < b` on a struct becomes `a.cmp(b) < 0` once its operands are checked, and
// the index `i - 1` is a temporary by then: it was proved the first time.
batch.test(
	"elements at computed indexes compare with a struct's own order",
	`import System
${version}
func in_order = (List<Version> xs, out bool) {
	var i = 1
	while i < xs.length; i += 1 {
		if xs.at(i) < xs.at(i - 1) {
			return false
		}
	}
	return true
}

pub func main = () {
	var xs = List<Version>()
	xs.push(Version(1))
	xs.push(Version(4))
	Console.write_line("\\{in_order(xs)}")
	xs.push(Version(2))
	Console.write_line("\\{in_order(xs)}")
}
`,
	"ordered_elements_computed_index",
	"true\nfalse\n",
	{ raw: true },
);

test.each(["xs.at(i) < xs.at(i + 1)", "xs.at(i + 1) > xs.at(i)"])(
	"an index out of range is still reported, once: %s",
	(condition) => {
		const input = `import System
${version}
func in_order = (List<Version> xs, out bool) {
	var i = 0
	while i < xs.length; i += 1 {
		if ${condition} {
			return false
		}
	}
	return true
}
pub func main = () {}
`;
		expect(parse_program(input).errors.map((e) => e.code)).toEqual([
			"parameter_constraint_not_verified",
		]);
	},
);
