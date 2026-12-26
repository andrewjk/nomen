import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import { parse_skipping as parse } from "./parse_with_imports";

const system = get_library(path.resolve("core"));
const demos = fs
	.readdirSync("demos")
	.filter((name) => fs.existsSync(path.join("demos", name, "src/main.nm")));

// Checked as user code (no access to System internals), as `nomen run` does.
describe("demos check without errors", () => {
	test("the demos are found", () => {
		expect(demos).toContain("async");
	});

	for (const name of demos) {
		for (const arch of ["aarch64", "c", "js"]) {
			test(`${name} (${arch})`, { timeout: 60000 }, () => {
				const file = path.resolve("demos", name, "src/main.nm");
				const { errors } = parse(fs.readFileSync(file, "utf8"), system, file, { arch });
				expect(errors).toEqual([]);
			});
		}
	}
});
