import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Float array literals on aarch64: the elements are stored as their IEEE
// bit patterns (they used to be emitted as raw decimal text, which the
// assembler rejected), a `for` over an inline literal binds it to a hidden
// stack array first, and float interpolations no longer share frame slots.

function program(body: string, prelude = ""): string {
	return `import System

${prelude}

pub func main = () {
	${body}
	Console.write_line("")
}
`;
}

const sum_floats = `func sum = (float[] xs, out float) {
	var s = 0.0
	for v of xs {
		s += v
	}
	return s
}`;

const cases: [string, string, string, string?][] = [
	[
		"var",
		`var a = [1.5, 2.5]
	a.set(0, 9.5)
	Console.write("\\{a.at(0)} \\{a.at(1)}")`,
		"9.500000 2.500000",
	],
	[
		"const",
		`const a = [1.5, 2.5]\n\tConsole.write("\\{a.at(0)} \\{a.at(1)}")`,
		"1.500000 2.500000",
	],
	["float32", `var float32[2] a = [1.5, 2.5]\n\tConsole.write("\\{a.at(1)}")`, "2.500000"],
	[
		"mixed",
		`const x = 0.25
	var a = [x, 2.5, -1.0]
	Console.write("\\{a.at(0)} \\{a.at(2)}")`,
		"0.250000 -1.000000",
	],
	[
		"for",
		`var s = 0.0
	for v of [1.5, 2.5] {
		s += v
	}
	var n = 0
	for v of [1, 2, 3] {
		n += v
	}
	Console.write("\\{s} \\{n}")`,
		"4.000000 6",
	],
	["arg", `Console.write("\\{sum([1.5, 2.5])}")`, "4.000000", sum_floats],
	["interp", `Console.write("\\{1.5} \\{2} \\{2.5} \\{-3}")`, "1.500000 2 2.500000 -3"],
];

for (const [name, body, out, prelude] of cases) {
	test(`float array literal: ${name}`, async () => {
		await build_and_check_output(
			program(body, prelude),
			"float_array_literal_" + name,
			out + "\n",
			true,
			{ js: true, audit: true },
		);
	});
}
