import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Float comparisons as `switch` case conditions. A case condition is built
// as a value (a float `<` materializes as `cset x0, mi`) and tested with
// `cmp x0, #0; beq`. The aarch64 peephole fused that triple into `b.ne`,
// because its inverse-condition table had no `mi`, so every `x < y` case
// took the wrong arm. The method variant covers the same pass on struct
// method bodies.

const program = `import System

func classify = (float x, out int) {
	switch {
		case x < 0.5 {
			return 1
		}
		case x <= 1.5 {
			return 2
		}
		case x > 4.5 {
			return 4
		}
		case x >= 2.5 {
			return 3
		}
		case _ {
			return 0
		}
	}
}

struct Bands {
	var float low

	func band = (self, float x, out int) {
		switch {
			case x < self.low {
				return 1
			}
			case x != 2.0 {
				return 2
			}
			case _ {
				return 3
			}
		}
	}
}

pub func main = () {
	Console.write("\\{classify(0.25)} \\{classify(0.5)} \\{classify(1.5)} \\{classify(2.0)}")
	Console.write(" \\{classify(2.5)} \\{classify(4.5)} \\{classify(5.0)}")
	const b = Bands(0.5)
	Console.write_line(" \\{b.band(0.25)} \\{b.band(0.5)} \\{b.band(2.0)}")
}
`;

test("float comparisons in switch cases", async () => {
	await build_and_check_output(program, "float_switch_case", "1 2 2 0 3 3 4 1 2 3\n", true, {
		js: true,
		audit: true,
	});
});
