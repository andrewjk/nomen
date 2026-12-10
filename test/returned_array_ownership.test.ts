import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A call that returns `Array<T>` through a plain `out` hands its caller a
// fresh array, elements included — whatever the method is called
// (docs/HARDCODED_NAMES.md §2). A `ref out` array lends the owner's buffer:
// the caller frees neither the buffer nor its elements.

const PRELUDE = `import System

mv struct Rec {
	mv string name
}

func make = (out Array<Rec>) {
	return [Rec("a" + "1"), Rec("b" + "2")]
}

mv struct Holder {
	mv Array<Rec> xs
	func items = (self, out Array<Rec>) {
		return self.xs.copy()
	}
	func items_ref = (self, ref out Array<Rec>) {
		return self.xs
	}
}
`;

const DASH = `Rec("-")`;

const cases: [string, string, string][] = [
	[
		"user_function",
		`var xs = make()
	Console.write_line(xs.at_or(1, ${DASH}).name)`,
		"b2\n",
	],
	[
		"user_method",
		`var h = Holder([Rec("c" + "3")])
	var xs = h.items()
	Console.write_line(xs.at_or(0, ${DASH}).name)`,
		"c3\n",
	],
	[
		"ref_out_borrow",
		`var h = Holder([Rec("d" + "4")])
	const ys = h.items_ref()
	Console.write_line(ys.at_or(0, ${DASH}).name)`,
		"d4\n",
	],
	[
		"list_to_array",
		`var l = List<Rec>()
	l.push(Rec("e" + "5"))
	var zs = l.to_array()
	Console.write_line(zs.at_or(0, ${DASH}).name)`,
		"e5\n",
	],
];

describe("returned array ownership", () => {
	for (const arch of ["c", "aarch64"] as const) {
		for (const [name, body, expected] of cases) {
			test(`${name} (${arch})`, async () => {
				await build_and_check_output(
					`${PRELUDE}
pub func main = () {
	${body}
}
`,
					`returned_array_ownership_${name}_${arch}`,
					expected,
					true,
					{ arches: [arch], audit: true },
				);
			});
		}
	}
});
