import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, test } from "vite-plus/test";

// Loading AppKit doubles a small program's launch time, so only a program that
// uses the Apple frameworks may be linked to them.

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsx = path.join(cli, "node_modules", ".bin", "tsx");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-link-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Build `source` and list the libraries the executable loads. */
function libraries(name: string, arch: string, source: string): string {
	const folder = path.join(dir, `${name}_${arch}`);
	fs.mkdirSync(folder);
	fs.writeFileSync(path.join(folder, "main.nm"), source);
	const out = path.join(folder, "app");
	const built = spawnSync(
		tsx,
		[path.join(cli, "src", "index.ts"), "build", "--in", "main.nm", "--arch", arch, "--out", out],
		{ cwd: folder, encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	return execFileSync("otool", ["-L", out], { encoding: "utf8" });
}

describe.runIf(process.platform === "darwin").each(["aarch64", "c"])("%s", (arch) => {
	test("a console program loads no frameworks", { timeout: 60000 }, () => {
		const loaded = libraries(
			"console",
			arch,
			`import System\npub func main = () {\n\tConsole.write_line("hi")\n}\n`,
		);
		expect(loaded).toContain("libSystem");
		expect(loaded).not.toContain(".framework");
		expect(loaded).not.toContain("libobjc");
	});

	// (The C backend can't call a function no header it includes declares.)
	test.runIf(arch === "aarch64")(
		"a foreign func keeps the framework it is in",
		{ timeout: 60000 },
		() => {
			const loaded = libraries(
				"foreign",
				arch,
				`import System\nforeign func CGMainDisplayID = (out uint32)\npub func main = () {\n\tConsole.write_line("\\{CGMainDisplayID()}")\n}\n`,
			);
			expect(loaded).toContain("CoreGraphics.framework");
			expect(loaded).not.toContain("AppKit.framework");
		},
	);

	test("a program with a window loads AppKit", { timeout: 60000 }, () => {
		const loaded = libraries(
			"window",
			arch,
			`import System\nimport System::Controls\npub func main = () {\n\tconst win = Window("w", 200, 100)\n\twin.show()\n}\n`,
		);
		expect(loaded).toContain("AppKit.framework");
	});
});
