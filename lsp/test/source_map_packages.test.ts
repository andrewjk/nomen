import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import parse from "../../src/parse.ts";
import { analyze } from "../src/analysis.ts";
import { build_source_map, map_offset } from "../src/source_map.ts";

// Package dependencies in the editor: `build_source_map` resolves
// `import <Dependency>` against the installed checkout (found through the
// project's package.lock.jsonc, as the compiler's joiner does) and marks each
// dependency file so it gets its own namespace. The checkout is written by
// hand here — fetching is the CLI's job.

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function project(files: Record<string, string>): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-srcmap-pkg-"));
	const pkg = path.join(".nomen", "packages", `Greet-${COMMIT.slice(0, 12)}`);
	const all: Record<string, string> = {
		"package.jsonc": JSON.stringify({
			name: "App",
			entry: "src/main.nm",
			dependencies: { Greet: "https://github.com/someone/greet" },
		}),
		"package.lock.jsonc": JSON.stringify({
			version: 1,
			packages: {
				Greet: { url: "https://github.com/someone/greet", ref: "default", commit: COMMIT },
			},
		}),
		[`${pkg}/package.jsonc`]: `{ "name": "Greet", "entry": "src/main.nm" }`,
		[`${pkg}/src/main.nm`]: "pub func main = () {\n    var int x = 1\n}\n",
		[`${pkg}/src/greet.nm`]:
			"import util\n\npub func greet = (out int) {\n    return twice(21)\n}\n",
		[`${pkg}/src/util/twice.nm`]: "pub func twice = (int x, out int) {\n    return x * 2\n}\n",
		...files,
	};
	for (const [rel, text] of Object.entries(all)) {
		const full = path.join(root, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, text);
	}
	return root;
}

function analyze_file(file_path: string) {
	const text = fs.readFileSync(file_path, "utf8");
	const map = build_source_map(file_path, text, undefined);
	const parsed = parse(map.source.slice(0, map.user_end), undefined, file_path);
	return { map, errors: parsed.errors, analysis: analyze(parsed.root, map.source) };
}

describe("source_map package dependencies", () => {
	test("an imported dependency's declarations resolve, mapped to their files", () => {
		const root = project({
			"src/main.nm": "import Greet\n\npub func run = (out int) {\n    return greet()\n}\n",
		});
		const { map, errors, analysis } = analyze_file(path.join(root, "src", "main.nm"));
		expect(errors).toEqual([]);
		const def = analysis.defs.find((d) => d.name === "greet" && d.kind === "func");
		expect(def).toBeDefined();
		const where = map_offset(map, def!.start, def!.name.length);
		expect(where?.path.endsWith(path.join("src", "greet.nm"))).toBe(true);
		expect(where?.path.includes(".nomen")).toBe(true);
		// The package's own `import util` resolved inside the package.
		expect(map.segments.some((s) => s.path.endsWith(path.join("util", "twice.nm")))).toBe(true);
		// Its `main` is stripped, so it doesn't collide with the program's.
		expect(map.source).not.toMatch(/pub func main = \(\) \{\n {4}var int x = 1/);
	});

	test("without the import, the dependency is not pulled in", () => {
		const root = project({
			"src/main.nm": "pub func run = (out int) {\n    return greet()\n}\n",
		});
		const { errors } = analyze_file(path.join(root, "src", "main.nm"));
		expect(errors.length).toBeGreaterThan(0);
	});

	test("dependency namespaces gate access like the compiler", () => {
		// `twice` lives in `Greet::util`: `import Greet` alone doesn't grant it.
		const root = project({
			"src/main.nm": "import Greet\n\npub func run = (out int) {\n    return twice(2)\n}\n",
		});
		const { errors } = analyze_file(path.join(root, "src", "main.nm"));
		expect(errors.map((e) => e.message).join("\n")).toMatch(/Greet::util/);
	});
});
