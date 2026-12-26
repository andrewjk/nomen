import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";
import { canonical_program } from "./system_lib";

// The other tests skip the library bodies their programs never name
// (skips_dead_library in parse_with_imports.ts), so this is the one place that
// checks every System type and method, for each backend.
const system = get_library(path.resolve(import.meta.dirname, "../core"));

//
// The prebuild (system_lib.ts) checks the same program for each native backend
// before any test starts, and stops the run on an error. It builds the GUI
// library only on macOS, so elsewhere the native checks run here.
const arches = process.platform === "darwin" ? ["js"] : ["c", "aarch64", "js"];

for (const arch of arches) {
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
