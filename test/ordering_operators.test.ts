import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

// Ordering overloading: `#op_cmp` (a three-way compare) gives a struct `<`,
// `<=`, `>` and `>=` — `a < b` is rewritten to `a.cmp(b) < 0`
// (check_operation_node's rewrite_ordering_operator).

function messages(source: string): string[] {
	return compile_module(source).map((e) => e.message);
}

const VERSION = `
struct Version {
    var int major
    var int minor

    func #op_cmp = (self, Version other, out int) {
        if self.major != other.major {
            return self.major - other.major
        }
        return self.minor - other.minor
    }
}
`;

describe("ordering operators", () => {
	test("#op_cmp orders structs on every backend", async () => {
		const input = `${VERSION}
const a = Version(1, 2)
const b = Version(1, 10)
const c = Version(2, 0)
Console.write_line("\\{a < b} \\{a <= b} \\{a > b} \\{a >= b}")
Console.write_line("\\{c > b} \\{a < a} \\{a <= a} \\{b >= c}")

const list = [c, a, b]
var best = c
for v of list {
    if v < best {
        best = v
    }
}
Console.write_line("\\{best.major}.\\{best.minor}")
`;
		await build_and_check_output(
			input,
			"ordering_operators",
			"true true false false\ntrue false true false\n1.2\n",
			false,
			{ js: true },
		);
	});

	// Native only: the JS backend nests a program's structs inside main, so a
	// generic specialization can't reach their methods (FOLLOWUP.md).
	test("a generic function orders through #op_cmp", async () => {
		const input = `${VERSION}
func larger<T> = (T a, T b, out T) {
    if a > b {
        return a
    }
    return b
}

const top = larger(Version(1, 2), Version(2, 0))
Console.write_line("\\{top.major}.\\{top.minor}")
const n = larger(3, 9)
Console.write_line("\\{n}")
`;
		await build_and_check_output(input, "ordering_operators_generic", "2.0\n9\n", false, {
			js: true,
		});
	});

	test("a struct without #op_cmp has no ordering", () => {
		expect(
			messages(`
struct Point {
    var int x
}

const lt = Point(1) < Point(2)
`),
		).toContain(
			"No operator < defined for type Point — declare '#op_cmp' (a negative, zero or positive int) to order it",
		);
	});

	test("#op_cmp must return int", () => {
		expect(
			messages(`
struct Flag {
    var bool on

    func #op_cmp = (self, Flag other, out bool) {
        return self.on
    }
}

const lt = Flag(true) < Flag(false)
`).some((m) => m.startsWith("'#op_cmp' must return int")),
		).toBe(true);
	});
});

describe("ordering in generic struct bodies", () => {
	test("a mono body orders a struct T through #op_cmp", async () => {
		const input = `${VERSION}
struct Pair<T> {
    var T first
    var T second

    pub func larger = (self, out T) {
        if self.first > self.second {
            return self.first
        }
        return self.second
    }
}

const vs = Pair<Version>(Version(1, 9), Version(2, 0))
const top = vs.larger()
Console.write_line("\\{top.major}.\\{top.minor}")
const ns = Pair<int>(7, 3)
const n = ns.larger()
Console.write_line("\\{n}")
`;
		// Native only — the JS mono can't reach main-local methods (FOLLOWUP.md).
		await build_and_check_output(input, "ordering_operators_mono", "2.0\n7\n");
	});
});
