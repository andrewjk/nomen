import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// int.to_string, StringBuilder.append(int) and interpolation all render two
// digits per step now. The edges: every digit-count boundary (9/10, 99/100,
// …), single digits, zero, negatives and both int extremes.
test("int to_string digit boundaries", async () => {
	const input = `import System

pub func main = () {
	var p = 1
	var k = 0
	while k < 19 {
		const lo = p - 1
		const hi = 0 - p
		var sb = StringBuilder()
		sb.append(lo)
		Console.write_line("\\{lo.to_string()} \\{p} \\{p + 1} \\{hi} \\{sb.to_string()}")
		p = p * 10
		k += 1
	}
	const big = 9223372036854775807
	const small = 0 - big - 1
	var sb = StringBuilder()
	sb.append(small)
	Console.write_line("\\{big} \\{small} \\{small.to_string()} \\{sb.to_string()} \\{0 - 7} \\{0 - 42}")
}
`;
	let expected = "";
	let p = 1n;
	for (let k = 0; k < 19; k++) {
		expected += `${p - 1n} ${p} ${p + 1n} ${-p} ${p - 1n}\n`;
		p *= 10n;
	}
	expected +=
		"9223372036854775807 -9223372036854775808 -9223372036854775808 -9223372036854775808 -7 -42\n";
	await build_and_check_output(input, "int_to_string_boundaries", expected, true, {
		audit: true,
	});
});
