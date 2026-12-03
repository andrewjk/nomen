import path from "node:path";

import { expect, test } from "vitest";

import { error_location } from "../cli/src/format_errors.ts";

test("error_location names the joined file and its own line", () => {
	const file = path.join(process.cwd(), "test", "x.test.nm");
	const source = `// file://${path.join(process.cwd(), "lib.nm")}\na\nb\n// file://${file}\nc\nd\n`;
	const e = { message: "bad", start: 0, line: 6, column: 3 };
	expect(error_location(source, e)).toBe(`${path.join("test", "x.test.nm")}:2:3`);
});

test("error_location falls back to the joined line without a marker", () => {
	const e = { message: "bad", start: 0, line: 2, column: 1 };
	expect(error_location("a\nb\n", e)).toBe("2:1");
});
