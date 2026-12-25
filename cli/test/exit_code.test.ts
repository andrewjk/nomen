import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, expect, test } from "vite-plus/test";

// `nomen run/build/check` report failure through the exit status (scripts and
// CI can't read it from the output), with the errors on stderr.

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsx = path.join(cli, "node_modules", ".bin", "tsx");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-exit-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function nomen(args: string[], source?: string) {
	if (source !== undefined) fs.writeFileSync(path.join(dir, "main.nm"), source);
	return spawnSync(tsx, [path.join(cli, "src", "index.ts"), ...args], {
		cwd: dir,
		encoding: "utf8",
	});
}

test("compile errors, crashes and missing paths exit non-zero", { timeout: 60000 }, () => {
	const bad = nomen(["check", "--in", "main.nm"], `pub func main = () {\n\tx = 1\n}\n`);
	expect(bad.status).toBe(1);
	expect(bad.stderr).toContain("Unknown value: x");

	const good = nomen(["check", "--in", "main.nm"], `pub func main = () {\n}\n`);
	expect(good.status).toBe(0);

	const panics = nomen(
		["run", "--arch", "js", "--in", "main.nm"],
		`import System\npub func main = () {\n\tpanic("boom")\n}\n`,
	);
	expect(panics.status).not.toBe(0);

	const missing = nomen(["check", "--in", "nope.nm"]);
	expect(missing.status).toBe(1);
	expect(missing.stderr).toContain("Path not found");
});

test(
	"test --in takes one test file, and fails on a path with no tests",
	{ timeout: 180000 },
	() => {
		const suite = (name: string, passes: boolean) =>
			`import System\nimport System::Test\n\npub func ${name} = (ref Tester t) {\n\tt.expect(${passes}, "")\n}\n`;
		fs.writeFileSync(path.join(dir, "one.test.nm"), suite("test_one", true));
		fs.writeFileSync(path.join(dir, "two.test.nm"), suite("test_two", false));

		const one = nomen(["test", "--arch", "c", "--in", "one.test.nm"]);
		expect(one.stdout).toContain("Found 1 test file(s)");
		expect(one.stdout).toContain("(1 tests)");
		expect(one.status).toBe(0);

		const not_a_test = nomen(["test", "--in", "main.nm"], "pub func main = () {\n}\n");
		expect(not_a_test.status).toBe(1);
		expect(not_a_test.stderr).toContain("Not a test file");

		const missing = nomen(["test", "--in", "nope"]);
		expect(missing.status).toBe(1);
		expect(missing.stderr).toContain("Path not found");
	},
);
