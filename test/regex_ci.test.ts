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

describe("Regex case-insensitive", () => {
	test(
		"escaped punctuation is structure, escaped letters fold",
		run(
			// "\134" is a backslash byte: pattern is \(x\) — literal parens —
			// and a\qz — an escaped letter folds to [qQ]. ("\134" dodges the
			// aarch64 assembler's .asciz, which lacks \( and \q escapes.)
			`
Console.write("\\{Regex.test_ci("\\134(x\\134)", "(X)")}\\n")
Console.write("\\{Regex.test_ci("\\134(x\\134)", "(x)")}\\n")
Console.write("\\{Regex.test_ci("a\\134qz", "AQZ")}\\n")
`,
			"regex_ci_escape",
			"true\ntrue\ntrue\n",
		),
	);
});
