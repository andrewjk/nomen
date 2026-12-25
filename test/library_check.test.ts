import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { canonical_program } from "./system_lib";

// The other tests skip the library bodies their programs never name
// (skips_dead_library in parse_with_imports.ts), so this is the one place that
// checks every System type and method, for each backend.
const system = get_library(path.resolve(import.meta.dirname, "../core"));

for (const arch of ["c", "aarch64", "js"]) {
	test(`the whole System library checks for ${arch}`, { timeout: 240_000 }, () => {
		// `true` adds the Controls (GUI) library.
		const parsed = parse(canonical_program(true), system, undefined, { arch });
		expect(parsed.errors.map((e) => e.message)).toEqual([]);
		const skipped = (parsed.root.statements as { functions?: { body_skipped?: boolean }[] }[])
			.flatMap((s) => s.functions ?? [])
			.filter((f) => f.body_skipped);
		// Only generic instances' methods that nothing calls may be skipped.
		expect(skipped.every((f) => (f as { checked_on_demand?: boolean }).checked_on_demand)).toBe(
			true,
		);
	});
}
