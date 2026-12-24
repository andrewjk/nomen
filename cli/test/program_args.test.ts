import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, test } from "vite-plus/test";

// `Init.argv` holds every argument. `Init.args` holds the first 16, and its
// unused slots are "".

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsx = path.join(cli, "node_modules", ".bin", "tsx");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-args-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const SOURCE = `import System

pub func main = (Init init) {
	var total = 0
	for arg of init.argv {
		total += parse_int(arg)
	}
	Console.write_line("\\{init.argc} \\{init.argv.length} \\{total}")
	Console.write_line("[\\{init.args.at(1)}] [\\{init.args.at(15)}] [\\{init.argv.at_or(17, "none")}]")
	const kept = init.argv.copy()
	if kept.length > 2 {
		Console.write_line("[\\{kept.at(2)}]")
	}
}
`;

const targets = process.arch === "arm64" && process.platform === "darwin" ? ["aarch64"] : [];

describe.each([...targets, "c", "js"])("%s", (arch) => {
	test("argv holds every argument", { timeout: 60000 }, () => {
		const folder = path.join(dir, arch);
		fs.mkdirSync(folder);
		fs.writeFileSync(path.join(folder, "main.nm"), SOURCE);
		const out = path.join(folder, "app");
		const flags = ["--in", "main.nm", "--arch", arch, ...(arch === "js" ? [] : ["--out", out])];
		const built = spawnSync(tsx, [path.join(cli, "src", "index.ts"), "build", ...flags], {
			cwd: folder,
			encoding: "utf8",
		});
		expect(built.status, built.stderr).toBe(0);
		const command =
			arch === "js" ? [process.execPath, path.join(folder, "build", "main.mjs")] : [out];
		const run = (count: number) => {
			const args = Array.from({ length: count }, (_, i) => `${i + 1}`);
			const r = spawnSync(command[0], [...command.slice(1), ...args], { encoding: "utf8" });
			expect(r.status, r.stderr).toBe(0);
			return r.stdout;
		};
		expect(run(0)).toBe("1 1 0\n[] [] [none]\n");
		expect(run(2)).toBe("3 3 3\n[1] [] [none]\n[2]\n");
		expect(run(15)).toBe("16 16 120\n[1] [15] [none]\n[2]\n");
		expect(run(16)).toBe("17 17 136\n[1] [15] [none]\n[2]\n");
		expect(run(200)).toBe("201 201 20100\n[1] [15] [17]\n[2]\n");
	});
});
