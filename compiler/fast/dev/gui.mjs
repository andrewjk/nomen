// gui.mjs [--c] [--release] [--audit] [filter]: the tests of the controls that need C of their own, to click and to type: each
// folder in gui/ has a program, that C, and what is printed. They run without showing in the Dock or taking the keyboard
// (gui/quiet.m). The C goes into a library that is loaded with the program. The other tests of the controls are in test/gui_*.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const here = path.dirname(import.meta.dirname);
const out = path.join(here, "build/gui");
const args = process.argv.slice(2);
const flags = args.filter((it) => it.startsWith("--"));
const only = args.find((it) => !it.startsWith("--")) ?? "";
const head = `#import <Cocoa/Cocoa.h>
#include <objc/message.h>
#include <objc/runtime.h>
typedef struct { char *ptr; long long len; } nomen_string;
#include "${path.join(here, "gui/quiet.m")}"
`;

fs.rmSync(out, { recursive: true, force: true });
const names = fs
	.readdirSync(path.join(here, "gui"), { withFileTypes: true })
	.filter((it) => it.isDirectory() && it.name.includes(only))
	.map((it) => it.name);
const count = { ok: 0, wrong: 0, refused: 0 };

async function test(name) {
	const from = path.join(here, "gui", name);
	const at = path.join(out, name);
	fs.mkdirSync(at, { recursive: true });
	const own = path.join(from, "main.m");
	fs.writeFileSync(`${at}/own.m`, head + (fs.existsSync(own) ? `#include "${own}"\n` : ""));
	const library = `${at}/own.dylib`;
	const options = ["-dynamiclib", "-w", `${at}/own.m`, "-framework", "Cocoa"];
	await run("clang", [...options, "-o", library, "-install_name", library]);
	const tell = (kind, more) => {
		count[kind]++;
		if (kind !== "ok") console.log(`${kind} ${name}\n${more}`);
	};
	try {
		await run("./nomenf", ["target", `${from}/main.nm`, "-o", `${at}/main`, ...flags], {
			cwd: path.join(here, "build"),
			// (Through C it is linked, which needs the library.)
			env: { ...process.env, CCC_OVERRIDE_OPTIONS: `#+${library}` },
		});
	} catch (error) {
		return tell("refused", `${error.stdout}${error.stderr}`.slice(0, 1500));
	}
	const ran = await run(`${at}/main`, [], {
		timeout: 30000,
		env: { ...process.env, DYLD_INSERT_LIBRARIES: library },
	}).catch((error) => error);
	const wanted = fs.readFileSync(`${from}/printed.txt`, "utf8").trim();
	const got = (ran.stdout ?? "").trim();
	if (got === wanted && !ran.code && !ran.signal) return tell("ok");
	tell("wrong", `exit ${ran.code ?? ran.signal}\n${got}\n-- expected\n${wanted}\n${ran.stderr}`);
}

await Promise.all(
	Array.from({ length: 4 }, async () => {
		for (let name; (name = names.shift());) await test(name);
	}),
);
console.log(count);
process.exitCode = count.wrong + count.refused ? 1 : 0;
