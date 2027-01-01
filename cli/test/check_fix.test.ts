import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, expect, test } from "vite-plus/test";

// `nomen check --json` (the diagnostics for tools) and `--fix` (apply the
// fixes that are safe).

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsx = path.join(cli, "node_modules", ".bin", "tsx");
// `NOMEN_CLI=<path>` checks another compiler's command line instead.
const other = process.env.NOMEN_CLI;
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nomen-check-")));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

let count = 0;
function project(files: Record<string, string>): string {
	const dir = path.join(root, `p${count++}`, "app");
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
		fs.writeFileSync(path.join(dir, name), text);
	}
	return dir;
}

function check(dir: string, ...args: string[]) {
	const command = other ? [] : [path.join(cli, "src", "index.ts")];
	const run = spawnSync(other ?? tsx, [...command, "check", ...args], {
		cwd: dir,
		encoding: "utf8",
	});
	return { ...run, read: (name: string) => fs.readFileSync(path.join(dir, name), "utf8") };
}

test("--json reports positions, notes and fixes in the right file", { timeout: 60000 }, () => {
	const dir = project({
		"main.nm": `import System\nimport helper\n\npub func main = () {\n\tConsole.write_line("\\{twice(missing)}")\n}\n`,
		"helper.nm": `pub func twice = (int n, out int) {\n\treturn n * 2\n}\n`,
	});
	const bad = check(dir, "--json", "--in", "main.nm");
	expect(bad.status).toBe(1);
	const report = JSON.parse(bad.stdout);
	expect(report).toMatchObject({ version: 1, ok: false, files_checked: 1, errors: 1, fixed: [] });
	expect(report.diagnostics[0]).toMatchObject({
		severity: "error",
		file: "main.nm",
		line: 5,
		column: 30,
	});
	expect(report.diagnostics[0].url).toContain(report.diagnostics[0].code);

	fs.writeFileSync(
		path.join(dir, "main.nm"),
		`import System\nimport helper\n\npub func main = () {\n\tConsole.write_line("\\{twice(1)}")\n}\n`,
	);
	fs.writeFileSync(
		path.join(dir, "helper.nm"),
		`// é\npub func twice = (int n, out int) {\n\tvar m = n * 2\n\treturn m\n}\n`,
	);
	const warned = check(dir, "--json", "--in", "main.nm");
	expect(warned.status).toBe(0);
	const [warning] = JSON.parse(warned.stdout).diagnostics;
	expect(warning).toMatchObject({ severity: "warning", file: "helper.nm", line: 3 });
	expect(warning.fix).toEqual({
		title: "Use `const`",
		safe: true,
		edits: [{ file: "helper.nm", line: 3, column: 2, end_line: 3, end_column: 5, text: "const" }],
	});
});

test(
	"--fix edits every file, leaves signatures, and reports what's left",
	{ timeout: 60000 },
	() => {
		const dir = project({
			"main.nm": `import System\nimport helper\n\nstruct Counter {\n\tvar int n\n\n\tpub func get = (ref self, out int) {\n\t\treturn self.n\n\t}\n}\n\npub func main = () {\n\tvar int a = 5\n\tvar c = Counter(twice(a))\n\tConsole.write_line("\\{c.get()}")\n}\n`,
			"helper.nm": `pub func twice = (int n, out int) {\n\tvar m = n * 2\n\treturn m\n}\n`,
		});
		const run = check(dir, "--fix", "--json", "--in", "main.nm");
		expect(run.status).toBe(0);
		expect(run.read("main.nm")).toContain("\tconst a = 5\n");
		expect(run.read("main.nm")).toContain("ref self");
		expect(run.read("helper.nm")).toContain("\tconst m = n * 2\n");
		const report = JSON.parse(run.stdout);
		expect(report.fixed.length).toBeGreaterThanOrEqual(3);
		expect(report.diagnostics.map((d: any) => [d.code, d.fix.safe])).toContainEqual([
			"receiver_never_mutated",
			false,
		]);
	},
);

test("--fix undoes a fix that leaves an error nothing can fix", { timeout: 60000 }, () => {
	const store = (after: string) =>
		`import System\n\nmv struct Holder {\n\tmv List<int> items\n}\n\npub func main = () {\n\tvar h = Holder(List<int>())\n\tvar more = List<int>()\n\tmore.push(1)\n\th.items = more\n${after}\tConsole.write_line("\\{h.items.length}")\n}\n`;
	const used_later = project({ "main.nm": store(`\tConsole.write_line("\\{more.length}")\n`) });
	const undone = check(used_later, "--fix", "--in", "main.nm");
	expect(undone.status).toBe(1);
	expect(undone.stdout).toContain("Undid main.nm:11:12");
	expect(undone.read("main.nm")).toContain("h.items = more\n");

	const last_use = project({ "main.nm": store("") });
	const fixed = check(last_use, "--fix", "--in", "main.nm");
	expect(fixed.read("main.nm")).toContain("h.items = mv more\n");
	expect(fixed.status).toBe(0);
});

test("--fix and --json refuse the commands they don't apply to", { timeout: 60000 }, () => {
	const dir = project({ "main.nm": `pub func main = () {\n}\n` });
	const watch = check(dir, "--json", "--watch", "--in", "main.nm");
	expect(watch.status).toBe(1);
	expect(watch.stderr).toContain("--watch can't be combined with --json");
});
