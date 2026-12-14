import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { build_library, enable_library_scan_cache, type Library } from "../src/lib";

afterEach(() => enable_library_scan_cache(undefined));

/** Everything resolve_linked_types and the parser read from a library. */
function dump(lib: Library): string {
	return JSON.stringify({
		types: [...lib.types].map(([k, v]) => [k, v.path, v.deps, v.namespace, v.is_owning, v.source]),
		functions: [...lib.functions].map(([k, v]) => [k, v.name, v.path, v.deps]),
		private: [...lib.private_functions].map(([k, v]) => [k, v.name, v.path, v.deps]),
		namespaces: [...lib.namespaces].map(([k, v]) => [k, [...v]]),
		source: lib.source,
	});
}

/** Remove a test library and the scan cache file kept for its path. */
function remove(dir: string): void {
	const key = createHash("sha1").update(path.resolve(dir)).digest("hex");
	fs.rmSync(path.join(os.tmpdir(), "nomen-cache", `lib-${key}.json`), { force: true });
	fs.rmSync(dir, { recursive: true, force: true });
}

/** A private copy of core/ (the cache file is keyed on the library's path). */
function copy_core(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-scan-cache-"));
	fs.cpSync("core", dir, { recursive: true });
	return dir;
}

test("cached library scans give the same library", () => {
	const dir = copy_core();
	try {
		const plain = dump(build_library(dir));
		enable_library_scan_cache(`test-${process.pid}-${Math.random()}`);
		expect(dump(build_library(dir))).toBe(plain); // cold: scans and writes
		expect(dump(build_library(dir))).toBe(plain); // warm: reads them back
	} finally {
		remove(dir);
	}
});

test("an edited library file is scanned again", () => {
	const dir = copy_core();
	try {
		enable_library_scan_cache(`test-${process.pid}-${Math.random()}`);
		build_library(dir);
		const file = path.join(dir, "System", "Console.nm");
		fs.appendFileSync(file, '\npub mv struct ScanCacheProbe {\n\tmv name = ""\n}\n');
		const lib = build_library(dir);
		expect(lib.types.get("ScanCacheProbe")?.is_owning).toBe(true);
		enable_library_scan_cache(undefined);
		expect(dump(lib)).toBe(dump(build_library(dir)));
	} finally {
		remove(dir);
	}
});
