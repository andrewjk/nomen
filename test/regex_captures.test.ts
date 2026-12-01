import { describe, test } from "vite-plus/test";

import { run_cached } from "./compile_cached";

// Companion-C allocations aren't tracked by the audit wrappers (which only
// wrap assembly-side malloc/free), so audit would report a counter imbalance.
const opts = { arch: "aarch64", audit: false } as const;

function run(source: string, name: string, expected: string) {
	return async () => {
		await run_cached(name, source, expected, opts);
	};
}

describe("Regex captures", () => {
	test(
		"group count ignores classes and escapes",
		run(
			// Pattern regex: \( [ab] (y) — the escaped '(' and the class are
			// not capture groups. ("\134" is a backslash byte; raw "\("
			// escapes aren't recognized by the aarch64 assembler's .asciz.)
			`
var List<string> groups = List<string>()
if Regex.captures("\\134([ab](y)", "(by", ref groups) {
	if groups.length == 2 {
		Console.write("[\\{groups.at(0)}] [\\{groups.at(1)}]\\n")
	}
}
`,
			"regex_captures_count_ignores_class_escape",
			"[(by] [y]\n",
		),
	);
});
