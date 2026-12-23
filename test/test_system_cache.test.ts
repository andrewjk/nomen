import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { cached_system_object, ensure_system_object } from "../cli/src/system_cache.ts";
import { compile_test_file } from "../cli/src/test_compile.ts";
import { get_library } from "../src/lib.ts";

/** A minimal System library (one struct with one method) and a project dir
 *  beside it, so the canonical System build is cheap — enough to exercise
 *  the split cache without building the whole real library in this test. */
function make_mini_library(): { root: string; lib: string; entry: string } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-mini-lib-"));
	const lib = path.join(root, "lib");
	fs.mkdirSync(path.join(lib, "System"), { recursive: true });
	fs.writeFileSync(
		path.join(lib, "package.jsonc"),
		JSON.stringify({ name: "System", exports: ["./System/*"] }),
	);
	fs.writeFileSync(
		path.join(lib, "System", "Mini.nm"),
		`pub struct Mini {
	var int x
	pub func get = (self, out int) {
		return self.x
	}
}

pub func twice = (int n, out int) {
	return n * 2
}

pub struct Holder<T> {
	var T item
	pub func size = (self, out int) {
		return labs(-4)
	}
}

foreign func labs = (int n, out int)
`,
	);
	const proj = path.join(root, "proj");
	fs.mkdirSync(proj, { recursive: true });
	const entry = path.join(proj, "a.test.nm");
	fs.writeFileSync(entry, `import System\n`);
	return { root, lib, entry };
}

describe("system library cache (nomen test split build)", () => {
	test("builds, caches and reuses a System object per arch", async () => {
		const { root, lib } = make_mini_library();
		try {
			const library = get_library(lib);
			for (const arch of ["c", "aarch64"] as const) {
				const opts = { library, arch, audit: false, release: false };
				expect(cached_system_object(opts)).toBeUndefined();
				const first = await ensure_system_object(opts);
				expect(first).toBeDefined();
				expect(fs.existsSync(first!.obj)).toBe(true);
				if (arch === "c") expect(first!.struct_names).toContain("Mini");
				if (arch === "aarch64") expect(first!.fn_names).toContain("Mini_get");
				// Second call finds the cached object (same dir, no rebuild).
				const second = await ensure_system_object(opts);
				expect(second?.dir).toBe(first!.dir);
				expect(cached_system_object(opts)?.dir).toBe(first!.dir);
			}
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test("compile_test_file splits against the System object and falls back when shadowing", async () => {
		const { root, lib, entry } = make_mini_library();
		try {
			const library = get_library(lib);
			const arch = "c" as const;
			const system = await ensure_system_object({ library, arch, audit: false, release: false });
			expect(system).toBeDefined();
			const harness = `\n// file://${entry}\nimport System\npub func main = () {\n\tvar m = Mini(3)\n\tvar v = m.get()\n}\n`;
			const base = {
				entry_path: entry,
				lib_path: lib,
				arch,
				audit: false,
				release: false,
				harness,
			};
			const split = compile_test_file({ ...base, system });
			expect(split.ok).toBe(true);
			if (!split.ok) return;
			expect(split.split).toBe(true);
			expect(split.headers).toContain('#include "system.h"');
			expect(split.code).toContain("Mini_get");
			expect(split.code).not.toContain("long long Mini_get(struct Mini *self)");
			// Single-TU build compiles the library into the same TU.
			const single = compile_test_file(base);
			expect(single.ok).toBe(true);
			if (!single.ok) return;
			expect(single.split).toBe(false);
			expect(single.code).toContain("long long Mini_get(struct Mini *self)");

			// A program shadowing a System type cannot link the system object.
			const shadow = path.join(path.dirname(entry), "b.test.nm");
			fs.writeFileSync(shadow, `import System\nstruct Mini {\n\tvar int y\n}\n`);
			const shadowed = compile_test_file({
				...base,
				entry_path: shadow,
				harness: `\n// file://${shadow}\nimport System\npub func main = () {\n\tvar m = Mini(1)\n}\n`,
				system,
			});
			expect(shadowed.ok).toBe(true);
			if (!shadowed.ok) return;
			expect(shadowed.split).toBe(false);

			// aarch64: the user TU's calls into the System object are rewritten
			// to its exported `_name` aliases by the split postprocess.
			const a64 = await ensure_system_object({
				library,
				arch: "aarch64",
				audit: false,
				release: false,
			});
			expect(a64).toBeDefined();
			const a64_split = compile_test_file({
				...base,
				arch: "aarch64",
				system: a64,
			});
			expect(a64_split.ok).toBe(true);
			if (!a64_split.ok) return;
			expect(a64_split.split).toBe(true);
			expect(a64_split.code).toContain("bl _Mini_init");
			expect(a64_split.code).not.toContain("\nMini_init:\n");
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	/** Compile `body` as a split test program for each arch. */
	async function split_code(body: string): Promise<Record<"c" | "aarch64", string>> {
		const { root, lib, entry } = make_mini_library();
		try {
			const library = get_library(lib);
			const codes = { c: "", aarch64: "" };
			for (const arch of ["c", "aarch64"] as const) {
				const system = await ensure_system_object({ library, arch, audit: false, release: false });
				expect(system).toBeDefined();
				fs.writeFileSync(entry, `import System\n${body}`);
				const built = compile_test_file({
					entry_path: entry,
					lib_path: lib,
					arch,
					audit: false,
					release: false,
					harness: `\n// file://${entry}\nimport System\npub func main = () {\n\trun()\n}\n`,
					system,
				});
				if (!built.ok) throw new Error(built.crashed);
				expect(built.split).toBe(true);
				codes[arch] = built.code;
			}
			return codes;
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	}

	test("a library generic the System object doesn't hold is the test's own", async () => {
		const codes = await split_code(`func run = () {
	var h = Holder<Mini>(Mini(3))
	var n = h.size()
}
`);
		expect(codes.aarch64).toContain("\nHolder_Mini_init:\n");
		expect(codes.c).toMatch(/Holder_Mini_size\([^;]*\{/);
	});

	test("a foreign func System also declares keeps System's own label", async () => {
		const codes = await split_code(`foreign func labs = (int n, out int)

func run = () {
	var h = Holder<Mini>(Mini(3))
	var n = h.size() + labs(-2)
}
`);
		// The library's call goes to the label the System object exports.
		expect(codes.aarch64).toContain("bl _foreign_labs\n");
		expect(codes.aarch64).not.toContain("System__foreign_labs");
		expect(codes.c).toMatch(/[^_]foreign_labs\(/);
		expect(codes.c).not.toContain("System__foreign_labs");
	});
});
