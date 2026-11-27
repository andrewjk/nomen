import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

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
