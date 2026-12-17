import { describe, expect, test } from "vite-plus/test";

import { error_catalog } from "../site/scripts/error-catalog.ts";
import { ERROR_CODES, error_code_url } from "../src/error_codes.ts";
import parse from "../src/parse.ts";

// Every diagnostic carries a stable code from src/error_codes.ts (the type
// system checks each one exists); the errors page on the site is generated
// from the same catalog.
describe("error codes", () => {
	const catalog = error_catalog();

	test("every registered code is reported somewhere", () => {
		const unused = catalog.filter(
			(e) => e.sites.length === 0 && e.code !== "internal_backend_error",
		);
		expect(unused.map((e) => e.code)).toEqual([]);
	});

	test("codes are snake_case names", () => {
		for (const code of Object.keys(ERROR_CODES))
			expect(code).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
	});

	test("the link names the code", () => {
		expect(error_code_url("unknown_variable")).toBe(
			"https://nomenlang.dev/errors#unknown_variable",
		);
	});

	test("an error reports its code", () => {
		const parsed = parse("func main = () {\n\tx := 1\n}\n");
		expect(parsed.errors.map((e) => e.code)).toContain("colon_equals_is_not_nomen");
	});
});
