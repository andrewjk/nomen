import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// C lowers a match on an int, bool or plain enum to a C `switch`, so a
// `break` in an arm (directly, or nested in an `if` inside the arm) only
// left the switch and the loop carried on. It now jumps past the loop.
test("break in a match arm leaves the loop", async () => {
	const input = `import System

enum Color {
	case red
	case green
	case blue
}

func direct = (out int) {
	var count = 0
	for b of 0 .. 5 {
		const v = match b {
			case 2 {
				break
			}
			case _ -> b
		}
		count += v
	}
	return count
}

func stmt_match = (out int) {
	var count = 0
	for b of 0 .. 5 {
		match b {
			case 2 {
				if count > 0 {
					break
				}
			}
			case _ {
				count += b
			}
		}
	}
	return count
}

func nested = (out int) {
	var count = 0
	for a of 0 .. 3 {
		for b of 0 .. 5 {
			const v = match b {
				case 2 {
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

func colors = (Color[] cs, out string) {
	var seen = ""
	var i = 0
	while i < cs.length {
		match cs.at(i) {
			case .red {
				seen = seen + "r"
			}
			case .green {
				break
			}
			case .blue {
				seen = seen + "b"
			}
		}
		i += 1
	}
	return seen
}

func flag_loop = (out int) {
	var n = 0
	while true {
		match n > 3 {
			case true {
				break
			}
			case false {
				n += 1
			}
		}
	}
	return n
}

func inner_loop_in_arm = (out int) {
	var total = 0
	for a of 0 .. 3 {
		match a {
			case 1 {
				for b of 0 .. 10 {
					if b == 2 {
						break
					}
					total += 10
				}
			}
			case _ {
				total += 1
			}
		}
	}
	return total
}

func owned_in_arm = (out string) {
	var acc = ""
	for b of 0 .. 5 {
		match b {
			case 3 {
				const note = "stop at \\{b}"
				acc = acc + note
				break
			}
			case _ {
				acc = acc + "\\{b},"
			}
		}
	}
	return acc
}

pub func main = () {
	Console.write_line("\\{direct()} \\{stmt_match()} \\{nested()} \\{colors([Color.red, Color.blue, Color.green, Color.red])} \\{flag_loop()} \\{inner_loop_in_arm()} \\{owned_in_arm()}")
}
`;
	await build_and_check_output(
		input,
		"break_in_match_arm",
		"1 1 217 rb 4 22 0,1,2,stop at 3\n",
		true,
		{ js: true },
	);
});
