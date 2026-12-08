import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// JS compiles a value if/match/switch to an IIFE, so a `break` or `continue`
// in one of its arms couldn't reach the loop: as the arm's last statement it
// was skipped ("skipping unavailable feature: expression break"), elsewhere it
// was a syntax error. It now throws a sentinel the loop body catches.
test("break and continue leave a loop from inside a value branch", async () => {
	const input = `import System

func first_neg = (int[] xs, out int) {
	var found = -1
	for x of xs {
		const v = if x < 0 {
			found = x
			break
		} else {
			let x * 2
		}
		Console.write("\\{v} ")
	}
	return found
}

func skip_odd = (out int) {
	var total = 0
	for i of 0 .. 10 {
		const v = match i % 2 {
			case 1 {
				continue
			}
			case _ -> i
		}
		total += v
	}
	return total
}

func while_update = (out int) {
	var i = 0
	var hits = 0
	while i < 10; i += 1 {
		const v = switch {
			case i == 3 {
				continue
			}
			case i == 7 {
				break
			}
			case _ -> i
		}
		hits += v
	}
	return hits
}

func nested = (out int) {
	var count = 0
	for a of 0 .. 3 {
		for b of 0 .. 5 {
			const v = switch {
				case b == 2 {
					const w = if a == 1 {
						break
					} else {
						let 100
					}
					let w
				}
				case _ -> b
			}
			count += v
		}
	}
	return count
}

pub func main = () {
	Console.write_line("| \\{first_neg([3, 4, -5, 6])}")
	Console.write_line("\\{skip_odd()} \\{while_update()} \\{nested()}")
}
`;
	await build_and_check_output(input, "loop_exit_in_value_branch", "6 8 | -5\n20 18 217\n", true, {
		js: true,
	});
});
