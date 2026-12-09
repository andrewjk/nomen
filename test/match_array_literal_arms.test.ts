import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A match used as a value whose arms yield arrays. The join used to take the
// first arm's type — a literal's fixed-size stack array — so C assigned
// brace lists (a compile error) and aarch64 read an empty array. An arm's
// literal now yields an owned heap copy and the join is a heap `T[]`.

test("try/catch arms that are array literals", async () => {
	await build_and_check_output(
		`
import System

pub func main = () {
	const ch = Channel<int[]>(2)
	ch.send([4, 5, 6])
	ch.close()
	const a = try ch.receive() catch {
		case .closed -> [0]
		case .cancelled -> [1]
	}
	const b = try ch.receive() catch {
		case .closed -> [7, 8]
		case .cancelled -> [1]
	}
	for x of a {
		Console.write("\\{x} ")
	}
	for x of b {
		Console.write("\\{x} ")
	}
}
`,
		"match_array_literal_arms_try",
		"4 5 6 7 8 ",
		true,
	);
});

test("match arms of different lengths, literals and calls", async () => {
	await build_and_check_output(
		`
import System

enum Pick {
	case one
	case two
	case three
}

func nine = (out int[]) {
	return [9]
}

func pick = (Pick p, out int[]) {
	const a = match p {
		case .one -> [1, 2, 3]
		case .two -> nine()
		case .three -> [5, 6]
	}
	return a
}

func show = (Pick p) {
	const a = match p {
		case .one -> [1, 2, 3]
		case .two -> nine()
		case .three -> [5, 6]
	}
	Console.write("\\{a.length}:")
	for x of a {
		Console.write(" \\{x}")
	}
	Console.write("; ")
}

pub func main = () {
	const p1 = Pick.one
	const p2 = Pick.two
	const p3 = Pick.three
	for x of pick(p1) {
		Console.write("\\{x} ")
	}
	for x of pick(p2) {
		Console.write("\\{x} ")
	}
	show(p1)
	show(p2)
	show(p3)
}
`,
		"match_array_literal_arms_match",
		"1 2 3 9 3: 1 2 3; 1: 9; 2: 5 6; ",
		true,
	);
});
