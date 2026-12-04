import path from "node:path";

import { expect, test } from "vitest";

import { error_location } from "../cli/src/format_errors.ts";
import { matches_filter } from "../cli/src/test.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";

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

test("a parse error in a linked System file points into that file", () => {
	// The CLI rendered errors against the user source alone, so a position in
	// the System library linked onto its end came out as `src/main.nm:16551`
	// with a blank source line.
	const lib = path.resolve("core");
	const input = 'import System\n\npub func main = () {\n\tConsole.write_line("hi")\n}\n';
	const parsed = parse(input, get_library(lib), undefined);
	expect(parsed.source.startsWith(input)).toBe(true);
	expect(parsed.source.length).toBeGreaterThan(input.length);
	const marker = parsed.source.indexOf("// file://", input.length);
	expect(marker).toBeGreaterThan(0);
	const line = parsed.source.slice(0, marker).split("\n").length + 2;
	const e = { message: "bad", start: 0, line, column: 1 };
	const file = parsed.source.slice(marker + 10, parsed.source.indexOf("\n", marker));
	expect(error_location(parsed.source, e)).toBe(`${path.relative(process.cwd(), file)}:2:1`);
});

test("nomen test -f matches the project-relative path", () => {
	// `-f glue` selected every file of a checkout under `build/wt-glue`.
	const root = path.join("/tmp", "build", "wt-glue");
	const file = path.join(root, "test", "client.test.nm");
	expect(matches_filter(root, file, /glue/)).toBe(false);
	expect(matches_filter(root, file, /client/)).toBe(true);
	expect(matches_filter(root, file, /^test\/client/)).toBe(true);
	expect(matches_filter(root, file)).toBe(true);
});
