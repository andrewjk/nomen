import { describe, test } from "vite-plus/test";

import { run_cached } from "./compile_cached";

// The shift-and matcher's skip prefilter (Regex.nm rx_sa_prefilter /
// rx_sa_skip): while no match is pending, count and replace_all jump to the
// next byte of each alternative's rarest step. Cases cover a one-byte set
// (memchr) at offset 0 and later, sets whose steps sit at different offsets
// (the resume point clamped to the current position), matches at the start
// and end, overlapping and adjacent candidates, classes, compile_ci, UTF-8
// bytes, and patterns whose sets are too common so the prefilter turns
// itself off. Expected strings are JavaScript RegExp's answers.
const ARCHES = ["c", "aarch64", "js"] as const;

const CASES: [string, string][] = [
	["tHa[Nt]", "tHaNxxtHatyytHaN"],
	["tHa[Nt]", "xxxx"],
	["tHa[Nt]", ""],
	["tHa[Nt]", "tHa"],
	["aQb", "aQbaQb"],
	["aQb", "QaQbaaQ"],
	["QQ", "QQQQQ"],
	["aND|caN|Ha[DS]|WaS", "caNDHaSWaSaND"],
	["aND|caN|Ha[DS]|WaS", "aNcaNHaDxWaSaN"],
	["xxZ|Zyy", "xxZyy xZyy Zyy xxZ"],
	["abZ|Zq", "Zq abZq Zqq"],
	["[XY]q|w[XY]", "aXqbwYcXYqwX"],
	["ABCD|BC", "ABCBCD ABCD"],
	["XAB|A", "XAB XAC A"],
	["a[NSt]|BY", "xaNyBYzat"],
	["ab|cd", "abcdxab"],
	["ZZ|ab", "ZZab xZZ"],
	["é", "café été"],
	["q-|-q", "q--q-qq"],
];

const CI_CASES: [string, string][] = [
	["q9", "Q9 q9 x9 Q8 q9"],
	["tHa[Nt]", "THAN that tHaN"],
	["Xz|zX", "xZzxXZ"],
];

function nomen_str(s: string): string {
	return s.replace(/"/g, '\\"');
}

let source = `
func show = (string pattern, string input) {
	const re = Regex.compile(pattern)
	Console.write("\\{re.count(input)}|" + re.replace_all(input, "#") + "|")
	Console.write("\\{Regex.count(pattern, input)}|" + Regex.replace_all(pattern, input, "#") + ";")
}

func show_ci = (string pattern, string input) {
	const re = Regex.compile_ci(pattern)
	Console.write("\\{re.count(input)}|" + re.replace_all(input, "#") + "|")
	Console.write("\\{Regex.count_ci(pattern, input)}|" + Regex.replace_all_ci(pattern, input, "#") + ";")
}
`;
let expected = "";
for (const [p, input] of CASES) {
	source += `show("${nomen_str(p)}", "${nomen_str(input)}")\n`;
	const n = (input.match(new RegExp(p, "g")) ?? []).length;
	const r = input.replace(new RegExp(p, "g"), "#");
	expected += `${n}|${r}|${n}|${r};`;
}
for (const [p, input] of CI_CASES) {
	source += `show_ci("${nomen_str(p)}", "${nomen_str(input)}")\n`;
	const n = (input.match(new RegExp(p, "gi")) ?? []).length;
	const r = input.replace(new RegExp(p, "gi"), "#");
	expected += `${n}|${r}|${n}|${r};`;
}

describe("regex shift-and skip prefilter", () => {
	for (const arch of ARCHES) {
		test(`every backend agrees with RegExp (${arch})`, async () => {
			await run_cached(`regex_shift_and_skip_${arch}`, source, expected, {
				arch,
				audit: false,
			});
		});
	}
});
