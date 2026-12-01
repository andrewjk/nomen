import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers";

// Rich match patterns (guards, or-patterns, nested/struct and range
// patterns) lower into plain matches and ifs in the checker
// (src/check/utils/match_patterns.ts).

function messages(source: string): string[] {
	return compile_module(source).map((e) => e.message);
}

const SHAPE = `
enum Shape {
    case circle(int radius)
    case rect(int w, int h)
    case dot
}
`;

describe("match guards", () => {
	test("guards run on every backend", async () => {
		const input = `${SHAPE}
func describe = (Shape s, out string) {
    return match s {
        case .rect(w, h) && w == h -> "square \\{w}"
        case .rect(w, h) -> "rect \\{w}x\\{h}"
        case .circle(r) && r > 10 -> "big circle"
        case _ -> "other"
    }
}

func classify = (int n, out int) {
    return match n {
        case 0 -> 0
        case _ && n < 0 -> -1
        case _ -> 1
    }
}

func shout = (Shape s) {
    match s {
        case .circle(r) && r == 0 {
            Console.write_line("empty circle")
        }
        case .circle(r) {
            Console.write_line("circle \\{r}")
        }
        case _ {
            Console.write_line("not a circle")
        }
    }
}

Console.write_line(describe(Shape.rect(2, 2)))
Console.write_line(describe(Shape.rect(2, 3)))
Console.write_line(describe(Shape.circle(20)))
Console.write_line(describe(Shape.circle(2)))
Console.write_line(describe(Shape.dot))
Console.write_line("\\{classify(0)} \\{classify(-4)} \\{classify(4)}")
shout(Shape.circle(0))
shout(Shape.circle(3))
shout(Shape.dot)
`;
		await build_and_check_output(
			input,
			"match_guards",
			"square 2\nrect 2x3\nbig circle\nother\nother\n0 -1 1\nempty circle\ncircle 3\nnot a circle\n",
			false,
			{ js: true },
		);
	});

	test("a guard narrows like an if condition", () => {
		expect(
			messages(`${SHAPE}
func above_zero = (int x: x > 0, out int) {
    return x
}

func area = (Shape s, out int) {
    return match s {
        case .circle(r) && r > 0 -> above_zero(r)
        case _ -> 0
    }
}
`),
		).toEqual([]);
	});

	test("a guarded arm does not cover its case", () => {
		expect(
			messages(`${SHAPE}
func describe = (Shape s, out string) {
    return match s {
        case .rect(w, h) && w == h -> "square"
        case .circle(r) -> "circle"
        case .dot -> "dot"
    }
}
`),
		).toEqual([
			"Non-exhaustive match: the guarded or refined arms leave values unmatched — add an arm for them (or 'case _')",
		]);
	});

	test("a guard must be a bool", () => {
		const errors = messages(`
func f = (int n, out int) {
    return match n {
        case _ && n -> 1
        case _ -> 0
    }
}
`);
		expect(errors.some((m) => m.includes("must be a bool"))).toBe(true);
	});
});

describe("or-patterns", () => {
	test("alternatives share one arm on every backend", async () => {
		const input = `${SHAPE}
func size = (Shape s, out int) {
    return match s {
        case .circle(n), .rect(n, _) -> n
        case .dot -> 0
    }
}

func flat = (Shape s, out string) {
    return match s {
        case .rect, .dot -> "flat"
        case .circle -> "round"
    }
}

func small = (int n, out string) {
    return match n {
        case 1, 2, 3 -> "small"
        case _ -> "other"
    }
}

func even_side = (Shape s, out bool) {
    return match s {
        case .circle(n), .rect(n, _) && n % 2 == 0 -> true
        case _ -> false
    }
}

Console.write_line("\\{size(Shape.circle(4))} \\{size(Shape.rect(5, 6))} \\{size(Shape.dot)}")
Console.write_line(flat(Shape.rect(1, 1)))
Console.write_line(flat(Shape.dot))
Console.write_line(flat(Shape.circle(1)))
Console.write_line(small(2))
Console.write_line(small(7))
Console.write_line("\\{even_side(Shape.circle(4))} \\{even_side(Shape.rect(3, 4))} \\{even_side(Shape.dot)}")
`;
		await build_and_check_output(
			input,
			"match_or_patterns",
			"4 5 0\nflat\nflat\nround\nsmall\nother\ntrue false false\n",
			false,
			{ js: true },
		);
	});

	test("alternatives must bind the same names", () => {
		expect(
			messages(`${SHAPE}
func f = (Shape s, out int) {
    return match s {
        case .circle(n), .rect(w, h) -> 1
        case .dot -> 0
    }
}
`),
		).toContain("Every alternative of an or-pattern must bind the same names");
	});

	test("an or-pattern counts toward exhaustiveness", () => {
		expect(
			messages(`${SHAPE}
func f = (Shape s, out int) {
    return match s {
        case .circle, .rect -> 1
    }
}
`).length,
		).toBeGreaterThan(0);
	});
});

describe("nested and struct patterns", () => {
	test("patterns nest through payloads and struct fields", async () => {
		const input = `${SHAPE}
enum Slot {
    case empty
    case full(Shape shape)
}

struct Point {
    var int x
    var int y
}

func slot = (Slot s, out string) {
    return match s {
        case .full(.circle(r)) -> "circle \\{r}"
        case .full(.rect(w, 0)) -> "flat \\{w}"
        case .full(_) -> "other shape"
        case .empty -> "empty"
    }
}

func where = (Point p, out string) {
    return match p {
        case [x = 0, y = 0] -> "origin"
        case [x = 0, y] -> "y axis \\{y}"
        case [x, y = 0] -> "x axis \\{x}"
        case [x, y] && x == y -> "diagonal \\{x}"
        case _ -> "elsewhere"
    }
}

Console.write_line(slot(Slot.full(Shape.circle(3))))
Console.write_line(slot(Slot.full(Shape.rect(4, 0))))
Console.write_line(slot(Slot.full(Shape.rect(4, 1))))
Console.write_line(slot(Slot.full(Shape.dot)))
Console.write_line(slot(Slot.empty))
Console.write_line(where(Point(0, 0)))
Console.write_line(where(Point(0, 5)))
Console.write_line(where(Point(6, 0)))
Console.write_line(where(Point(2, 2)))
Console.write_line(where(Point(2, 3)))
`;
		await build_and_check_output(
			input,
			"match_nested_patterns",
			"circle 3\nflat 4\nother shape\nother shape\nempty\norigin\ny axis 5\nx axis 6\ndiagonal 2\nelsewhere\n",
			false,
			{ js: true },
		);
	});

	test("a nested refinement needs a fallback arm", () => {
		expect(
			messages(`${SHAPE}
enum Slot {
    case empty
    case full(Shape shape)
}

func f = (Slot s, out int) {
    return match s {
        case .full(.circle(r)) -> r
        case .empty -> 0
    }
}
`).some((m) => m.startsWith("Non-exhaustive match")),
		).toBe(true);
	});

	test("an unknown struct field is an error", () => {
		expect(
			messages(`
struct Point {
    var int x
    var int y
}

func f = (Point p, out int) {
    return match p {
        case [z = 0] -> 0
        case _ -> 1
    }
}
`).length,
		).toBeGreaterThan(0);
	});
});

describe("range patterns", () => {
	test("ranges test a half-open or closed interval on every backend", async () => {
		const input = `${SHAPE}
func grade = (int score, out string) {
    return match score {
        case 90..=100 -> "A"
        case 80..90 -> "B"
        case 0..80 -> "C"
        case _ -> "invalid"
    }
}

func size = (Shape s, out string) {
    return match s {
        case .circle(0..=9) -> "small circle"
        case .circle(r) -> "circle \\{r}"
        case .rect(w, h) && w * h >= 100 -> "big rect"
        case _ -> "rect"
    }
}

func letter = (char c, out bool) {
    return match c {
        case 'a'..='z', 'A'..'[' -> true
        case _ -> false
    }
}

Console.write_line("\\{grade(95)} \\{grade(100)} \\{grade(90)} \\{grade(89)} \\{grade(12)} \\{grade(-1)} \\{grade(101)}")
Console.write_line(size(Shape.circle(9)))
Console.write_line(size(Shape.circle(10)))
Console.write_line(size(Shape.rect(10, 10)))
Console.write_line(size(Shape.rect(2, 3)))
Console.write_line("\\{letter('q')} \\{letter('z')} \\{letter('Z')} \\{letter('1')}")
`;
		await build_and_check_output(
			input,
			"match_range_patterns",
			"A A A B C invalid invalid\nsmall circle\ncircle 10\nbig rect\nrect\ntrue true true false\n",
			false,
			{ js: true },
		);
	});

	test("a range over a non-numeric value is an error", () => {
		expect(
			messages(`
func f = (string s, out int) {
    return match s {
        case 1..3 -> 1
        case _ -> 0
    }
}
`).length,
		).toBeGreaterThan(0);
	});
});

describe("match_scrutinee", () => {
	// The scrutinee's hoisted argument temps (an array literal argument to the
	// match value's call) must attach to the enclosing statement, not to a
	// branch binding: the C builder emits the branch binding's declaration
	// inside the arm, while the match value already references the temp. The
	// nested if-expression form hits the same promotion through the if/else
	// arm clones (the C builder also must not prefix `target = ` onto a
	// nested if — its own branches assign the join target).
	describe("match/if scrutinee hoisting", () => {
		test("scrutinee call args and nested if-expressions emit valid C", async () => {
			const input = `
import System

func find = (int[] hay, int needle, out Option<int>) {
	for v of hay {
		if v == needle {
			return Option.some(v)
		}
	}
	return Option.none
}

pub func main = (Init init) {
	const v = match find([1, 2, 3], 2) {
		case .some(x) -> x
		case .none -> 0
	}
	Console.write_line("\\{v}")

	const w = if true -> 1 else -> if false -> 2 else -> 3
	Console.write_line("\\{w}")
}
`;
			await build_and_check_output(input, "match_scrutinee_hoist", "2\n1", true, {
				platform: "macos",
				audit: false,
			});
		});
	});
});
