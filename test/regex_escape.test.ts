import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import check_output from "./check_output";
import parse_with_imports from "./parse_with_imports";

const opts = { arch: "aarch64", audit: false } as const;

describe("Regex pattern lint", () => {
	test("flags an unsupported escape in a static pattern", () => {
		const input = `
Console.write(Regex.test("val\\\\z", "valz").to_string())
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
		const warnings = parsed.warnings ?? [];
		expect(warnings.length).toEqual(1);
		expect(warnings[0].message).toContain("\\z");
		expect(warnings[0].start).toBeGreaterThan(0);
	});

	test("known escapes are not flagged", () => {
		const input = `
Console.write(Regex.test("\\\\d+\\\\s*x\\\\t?", "99x\\t").to_string())
Console.write(Regex.count("[\\\\w\\\\r\\\\n]", "a\\rb").to_string())
Console.write(Regex.test_ci("\\\\.", "a.b").to_string())
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
		expect(parsed.warnings ?? []).toEqual([]);
	});

	test("a real control byte from a nomen escape is not flagged", async () => {
		// `\r?\n` spelled with NOMEN escapes (real CR/LF bytes in the
		// pattern) — the engine treats raw bytes as literals, nothing to
		// flag. Also covers `\\d` (engine shorthand) next to real bytes.
		const input = `
if Regex.test("\\r?\\n\\\\d", "line1\\n2") {
	Console.write("ok")
}
`;
		const parsed = parse_with_imports(input, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		expect(parsed.warnings ?? []).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("regex_escape_lint_clean", result, "ok", opts);
	});

	test("a dynamic pattern is not linted", () => {
		// The pattern comes from a runtime variable — not checkable. `var`
		// triggers the never-changed lint, so use `const` (and an implicit
		// type — `nomen check` warns on the redundant annotation).
		const input = `
const p = "val\\\\z"
Console.write(Regex.test(p, "valz").to_string())
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
		expect(parsed.warnings ?? []).toEqual([]);
	});

	test("a user struct named Regex with its own test method is not linted", () => {
		const input = `
struct Regex {
	pub func test = (string pattern, string input, out bool) {
		return pattern == input
	}
}
Console.write(Regex.test("val\\\\z", "valz").to_string())
`;
		const parsed = parse_with_imports(input);
		expect(parsed.errors).toEqual([]);
		expect(parsed.warnings ?? []).toEqual([]);
	});
});
