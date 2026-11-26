import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, test } from "vite-plus/test";

import { install } from "../cli/src/install";
import build from "../src/build";
import join from "../src/join";
import { get_library } from "../src/lib";
import {
	normalize_url,
	package_source_root,
	packages_for,
	parse_dependencies,
	read_lock,
	strip_jsonc_comments,
} from "../src/packages";
import parse from "../src/parse";

// Package dependencies (docs/CLI.md, "Dependencies"). Every fixture is a
// local bare git repository under a temp dir — no network.

const lib_dir = path.resolve("core");
const tmp_root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-packages-"));
afterAll(() => fs.rmSync(tmp_root, { recursive: true, force: true }));

let counter = 0;
function fresh_dir(label: string): string {
	const dir = path.join(tmp_root, `${label}-${counter++}`);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

function git(cwd: string, ...args: string[]): string {
	return execFileSync(
		"git",
		[
			"-c",
			"user.name=test",
			"-c",
			"user.email=test@example.com",
			"-c",
			"init.defaultBranch=main",
			...args,
		],
		{ cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
	).trim();
}

function write_files(dir: string, files: Record<string, string>): void {
	for (const [rel, text] of Object.entries(files)) {
		const full = path.join(dir, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, text);
	}
}

/** A fixture repository: a working copy plus a bare clone the tests fetch from. */
class Repo {
	work: string;
	url: string;
	constructor(label: string, files: Record<string, string>, branch = "main") {
		const dir = fresh_dir(label);
		this.work = path.join(dir, "work");
		this.url = path.join(dir, `${label}.git`);
		fs.mkdirSync(this.work);
		git(this.work, "init", "-q", "-b", branch);
		this.commit(files, "initial");
		git(dir, "init", "-q", "--bare", this.url);
		git(this.work, "remote", "add", "origin", this.url);
		git(this.work, "push", "-q", "origin", branch);
	}
	commit(files: Record<string, string>, message = "change"): string {
		write_files(this.work, files);
		git(this.work, "add", "-A");
		git(this.work, "commit", "-q", "-m", message);
		return git(this.work, "rev-parse", "HEAD");
	}
	push(...refs: string[]): void {
		git(this.work, "push", "-q", "origin", ...refs);
	}
	head(): string {
		return git(this.work, "rev-parse", "HEAD");
	}
}

const quiet = { log: () => {} };

function project(
	dependencies: Record<string, unknown>,
	files: Record<string, string> = {},
): string {
	const dir = fresh_dir("app");
	write_files(dir, {
		"package.jsonc": JSON.stringify(
			{ name: "App", entry: "src/main.nm", dependencies },
			null,
			"\t",
		),
		...files,
	});
	return dir;
}

const GREET_FILES = {
	"package.jsonc": `{ "name": "Greet", "entry": "src/main.nm" }`,
	"src/main.nm": `import System\n\npub func main = (Init init) {\n\tConsole.write(greet("main"))\n}\n`,
	"src/greet.nm": `import System\nimport util\n\npub func greet = (string name, out string) {\n\treturn "\\{prefix()}, \\{name}!\\n"\n}\n`,
	"src/util/prefix.nm": `pub func prefix = (out string) => "Hello"\n`,
};

describe("manifest", () => {
	test("string, shorthand and object forms", () => {
		const specs = parse_dependencies({
			dependencies: {
				A: "https://github.com/someone/a",
				B: "someone/b",
				C: { url: "https://github.com/someone/mono", folder: "./libs/c/", branch: "dev" },
				D: { url: "https://github.com/someone/d", tag: "v1.2.0" },
				E: { url: "https://github.com/someone/e", commit: "0123abcd" },
			},
		});
		expect(specs).toEqual([
			{ name: "A", url: "https://github.com/someone/a" },
			{ name: "B", url: "https://github.com/someone/b" },
			{
				name: "C",
				url: "https://github.com/someone/mono",
				folder: "libs/c",
				branch: "dev",
				tag: undefined,
				commit: undefined,
			},
			{
				name: "D",
				url: "https://github.com/someone/d",
				folder: undefined,
				branch: undefined,
				tag: "v1.2.0",
				commit: undefined,
			},
			{
				name: "E",
				url: "https://github.com/someone/e",
				folder: undefined,
				branch: undefined,
				tag: undefined,
				commit: "0123abcd",
			},
		]);
		expect(parse_dependencies({ name: "NoDeps" })).toEqual([]);
	});

	test("malformed entries are errors", () => {
		const bad = (dependencies: unknown) => () => parse_dependencies({ dependencies });
		expect(bad(["x"])).toThrow(/must be an object/);
		expect(bad({ "my-lib": "a/b" })).toThrow(/must be an identifier/);
		expect(bad({ System: "a/b" })).toThrow(/reserved/);
		expect(bad({ A: { folder: "x" } })).toThrow(/missing "url"/);
		expect(bad({ A: { url: "a/b", branch: "x", tag: "y" } })).toThrow(/at most one/);
		expect(bad({ A: { url: "a/b", commit: "not-a-sha" } })).toThrow(/hex commit/);
		expect(bad({ A: { url: "a/b", flavour: "x" } })).toThrow(/unknown field "flavour"/);
		expect(bad({ A: { url: "a/b", folder: "../up" } })).toThrow(/relative path/);
		expect(bad({ A: 42 })).toThrow(/expected a URL/);
	});

	test("JSONC comments are stripped, but not `//` inside strings", () => {
		const text = `{
	// a comment
	"url": "https://github.com/a/b", /* block */
	"x": "a /* not a comment */ b",
	"list": [1, 2,],
}`;
		expect(JSON.parse(strip_jsonc_comments(text))).toEqual({
			url: "https://github.com/a/b",
			x: "a /* not a comment */ b",
			list: [1, 2],
		});
	});

	test("URL spellings of one GitHub repo normalize together", () => {
		expect(normalize_url("https://GitHub.com/Someone/Repo.git/")).toBe(
			normalize_url("https://github.com/someone/repo"),
		);
	});

	test("package source root follows entry, then src/, then the folder", () => {
		const a = fresh_dir("root");
		write_files(a, { "package.jsonc": `{ "entry": "lib/x.nm" }`, "lib/x.nm": "" });
		expect(package_source_root(a)).toBe(path.join(a, "lib"));
		const b = fresh_dir("root");
		write_files(b, { "src/x.nm": "" });
		expect(package_source_root(b)).toBe(path.join(b, "src"));
		const c = fresh_dir("root");
		write_files(c, { "x.nm": "" });
		expect(package_source_root(c)).toBe(path.resolve(c));
	});
});

describe("branches", () => {
	test("defaults to main", () => {
		const repo = new Repo("main", GREET_FILES);
		const app = project({ Greet: repo.url });
		const { lock } = install(app, quiet);
		expect(lock.packages.Greet).toMatchObject({
			branch: "main",
			ref: "default",
			commit: repo.head(),
		});
	});

	test("falls back to master when there is no main", () => {
		const repo = new Repo("master", GREET_FILES, "master");
		const app = project({ Greet: repo.url });
		const { lock } = install(app, quiet);
		expect(lock.packages.Greet).toMatchObject({ branch: "master", commit: repo.head() });
	});

	test("an explicit branch is used, and must exist", () => {
		const repo = new Repo("branch", GREET_FILES);
		git(repo.work, "checkout", "-q", "-b", "dev");
		const dev = repo.commit({ "src/extra.nm": "pub func extra = (out int) => 1\n" });
		repo.push("dev");
		const app = project({ Greet: { url: repo.url, branch: "dev" } });
		expect(install(app, quiet).lock.packages.Greet).toMatchObject({ branch: "dev", commit: dev });
		const missing = project({ Greet: { url: repo.url, branch: "nope" } });
		expect(() => install(missing, quiet)).toThrow(/branch "nope" not found/);
	});

	test("neither main nor master is an error", () => {
		const repo = new Repo("trunk", GREET_FILES, "trunk");
		const app = project({ Greet: repo.url });
		expect(() => install(app, quiet)).toThrow(/neither a "main" nor a "master" branch/);
	});

	test("tag and commit pins", () => {
		const repo = new Repo("pins", GREET_FILES);
		const first = repo.head();
		git(repo.work, "tag", "-a", "v1", "-m", "v1");
		repo.push("v1");
		repo.commit({ "src/extra.nm": "pub func extra = (out int) => 1\n" });
		repo.push("main");
		const tagged = project({ Greet: { url: repo.url, tag: "v1" } });
		expect(install(tagged, quiet).lock.packages.Greet.commit).toBe(first);
		const pinned = project({ Greet: { url: repo.url, commit: first.slice(0, 10) } });
		expect(install(pinned, quiet).lock.packages.Greet.commit).toBe(first);
	});

	test("an unreachable repository reports a clear error", () => {
		const app = project({ Greet: path.join(tmp_root, "does-not-exist.git") });
		expect(() => install(app, quiet)).toThrow(/cannot access .*does not exist, or it is private/);
	});
});

describe("folder", () => {
	test("a package inside a monorepo folder", () => {
		const files: Record<string, string> = {};
		for (const [rel, text] of Object.entries(GREET_FILES)) files[`libs/greet/${rel}`] = text;
		const repo = new Repo("mono", { "README.md": "monorepo\n", ...files });
		const app = project({ Greet: { url: repo.url, folder: "libs/greet" } });
		install(app, quiet);
		const pkg = packages_for(path.join(app, "src", "main.nm")).installed.get("Greet");
		expect(pkg?.root.endsWith(path.join("libs", "greet", "src"))).toBe(true);
	});

	test("a missing folder is an error", () => {
		const repo = new Repo("nofolder", GREET_FILES);
		const app = project({ Greet: { url: repo.url, folder: "libs/greet" } });
		expect(() => install(app, quiet)).toThrow(/folder "libs\/greet" not found/);
	});
});

describe("lock file", () => {
	test("installs are reproducible until `update`", () => {
		const repo = new Repo("lock", GREET_FILES);
		const first = repo.head();
		const app = project({ Greet: repo.url });
		expect(install(app, quiet).lock_changed).toBe(true);
		expect(read_lock(app)?.packages.Greet.commit).toBe(first);

		const second = repo.commit({ "src/extra.nm": "pub func extra = (out int) => 1\n" });
		repo.push("main");
		// The lock pins the old commit: a re-install neither fetches nor moves.
		const again = install(app, quiet);
		expect(again.fetched).toEqual([]);
		expect(again.lock_changed).toBe(false);
		expect(again.lock.packages.Greet.commit).toBe(first);

		// A deleted checkout is re-fetched at the locked commit.
		fs.rmSync(path.join(app, ".nomen"), { recursive: true, force: true });
		const refetched = install(app, quiet);
		expect(refetched.fetched).toEqual(["Greet"]);
		expect(refetched.lock.packages.Greet.commit).toBe(first);

		const updated = install(app, { ...quiet, update: ["Greet"] });
		expect(updated.lock.packages.Greet.commit).toBe(second);
		expect(read_lock(app)?.packages.Greet.commit).toBe(second);
		// The old checkout is pruned.
		expect(fs.readdirSync(path.join(app, ".nomen", "packages"))).toEqual([
			`Greet-${second.slice(0, 12)}`,
		]);
		expect(() => install(app, { ...quiet, update: ["Nope"] })).toThrow(/no dependency named/);
	});

	test("changing the manifest entry re-resolves it", () => {
		const repo = new Repo("respec", GREET_FILES);
		const first = repo.head();
		git(repo.work, "checkout", "-q", "-b", "dev");
		const dev = repo.commit({ "src/extra.nm": "pub func extra = (out int) => 1\n" });
		repo.push("dev");
		const app = project({ Greet: repo.url });
		expect(install(app, quiet).lock.packages.Greet.commit).toBe(first);
		fs.writeFileSync(
			path.join(app, "package.jsonc"),
			JSON.stringify({ name: "App", dependencies: { Greet: { url: repo.url, branch: "dev" } } }),
		);
		expect(install(app, quiet).lock.packages.Greet.commit).toBe(dev);
		// Removing the dependency drops it from the lock.
		fs.writeFileSync(
			path.join(app, "package.jsonc"),
			JSON.stringify({ name: "App", dependencies: {} }),
		);
		expect(install(app, quiet).lock.packages).toEqual({});
	});
});

describe("transitive resolution", () => {
	test("dependencies of dependencies are locked and importable", () => {
		const prefix = new Repo("prefix", {
			"src/prefix.nm": `pub func prefix = (out string) => "Howdy"\n`,
		});
		const greet = new Repo("tgreet", {
			"package.jsonc": JSON.stringify({ name: "Greet", dependencies: { Prefix: prefix.url } }),
			"src/greet.nm": `import System\nimport Prefix\n\npub func greet = (string name, out string) {\n\treturn "\\{prefix()}, \\{name}!\\n"\n}\n`,
		});
		const app = project({ Greet: greet.url });
		const { lock } = install(app, quiet);
		expect(Object.keys(lock.packages).sort()).toEqual(["Greet", "Prefix"]);
		expect(lock.packages.Prefix.commit).toBe(prefix.head());
	});

	test("cycles are detected", () => {
		const a = new Repo("cycle-a", { "src/a.nm": "" });
		const b = new Repo("cycle-b", {
			"package.jsonc": JSON.stringify({ dependencies: { A: a.url } }),
			"src/b.nm": "",
		});
		a.commit({ "package.jsonc": JSON.stringify({ dependencies: { B: b.url } }) });
		a.push("main");
		const app = project({ A: a.url });
		expect(() => install(app, quiet)).toThrow("dependency cycle: A -> B -> A");
	});

	test("conflicting versions of one package are reported", () => {
		const util = new Repo("util", { "src/util.nm": "" });
		git(util.work, "tag", "v1");
		util.push("v1");
		const lib = new Repo("lib", {
			"package.jsonc": JSON.stringify({ dependencies: { Util: { url: util.url, tag: "v1" } } }),
			"src/lib.nm": "",
		});
		const app = project({ Util: util.url, Lib: lib.url });
		expect(() => install(app, quiet)).toThrow(
			/conflicting versions of .*util\.git: the project requires the default branch, Lib requires tag v1/,
		);
	});

	test("one name bound to two packages is reported", () => {
		const one = new Repo("one", { "src/one.nm": "" });
		const two = new Repo("two", { "src/two.nm": "" });
		const lib = new Repo("lib2", {
			"package.jsonc": JSON.stringify({ dependencies: { Util: two.url } }),
			"src/lib.nm": "",
		});
		const app = project({ Util: one.url, Lib: lib.url });
		expect(() => install(app, quiet)).toThrow(
			/dependency name "Util" refers to two different packages/,
		);
	});
});

describe("compiling against a dependency", () => {
	const library = get_library(lib_dir);

	function compile(app: string, main: string) {
		const entry = path.join(app, "src", "main.nm");
		write_files(app, { "src/main.nm": main });
		const source = join(entry, lib_dir);
		return parse(source, library, entry, { arch: "js" });
	}

	test("end to end: import, namespaces and the package's own imports", () => {
		const repo = new Repo("e2e", GREET_FILES);
		// The program has its own `util` folder too: the package's `import
		// util` must still resolve inside the package.
		const app = project(
			{ Greet: repo.url },
			{ "src/util/local.nm": `pub func local = (out int) => 1\n` },
		);
		install(app, quiet);
		const parsed = compile(
			app,
			`import System\nimport Greet\n\npub func main = (Init init) {\n\tConsole.write(greet("world"))\n}\n`,
		);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "js" });
		expect(result.errors ?? []).toEqual([]);
		const out = path.join(app, "build", "main.mjs");
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, result.code);
		expect(execFileSync(process.execPath, [out], { encoding: "utf8" })).toBe("Hello, world!\n");
	});

	test("dependency names are only visible through an import", () => {
		const repo = new Repo("vis", GREET_FILES);
		const app = project({ Greet: repo.url });
		install(app, quiet);
		const no_import = compile(
			app,
			`import System\n\npub func main = (Init init) {\n\tConsole.write(greet("x"))\n}\n`,
		);
		expect(no_import.errors.length).toBeGreaterThan(0);
		// `Greet::util` is a separate namespace: `import Greet` alone doesn't grant it.
		const sub = compile(
			app,
			`import System\nimport Greet\n\npub func main = (Init init) {\n\tConsole.write(prefix())\n}\n`,
		);
		expect(sub.errors.length).toBeGreaterThan(0);
		const sub_ok = compile(
			app,
			`import System\nimport Greet::util\n\npub func main = (Init init) {\n\tConsole.write(prefix())\n}\n`,
		);
		expect(sub_ok.errors).toEqual([]);
	});

	test("a dependency is a package boundary: it cannot reach the program's names", () => {
		const leaky = new Repo("boundary", {
			"src/leak.nm": `pub func leak = (out int) => app_secret()\n`,
		});
		const app = project({ Leaky: leaky.url });
		install(app, quiet);
		const parsed = compile(
			app,
			`import System\nimport Leaky\n\npub func app_secret = (out int) => 42\n\npub func main = (Init init) {\n\tConsole.write("\\{leak()}")\n}\n`,
		);
		expect(parsed.errors.map((e) => e.message).join("\n")).toMatch(/app_secret/);
	});

	test("a dependency's subfolder still sees its own root namespace", () => {
		const repo = new Repo("subroot", {
			"src/base.nm": `pub func base = (out string) => "Hi"\n`,
			"src/greet.nm": `import util\n\npub func greet = (out string) => shout()\n`,
			"src/util/shout.nm": `pub func shout = (out string) => base()\n`,
		});
		const app = project({ Sub: repo.url });
		install(app, quiet);
		const parsed = compile(
			app,
			`import System\nimport Sub\n\npub func main = (Init init) {\n\tConsole.write(greet())\n}\n`,
		);
		expect(parsed.errors).toEqual([]);
	});

	test("a declared but uninstalled dependency asks for `nomen install`", () => {
		const app = project({ Greet: "someone/greet" });
		const entry = path.join(app, "src", "main.nm");
		write_files(app, { "src/main.nm": `import System\nimport Greet\n` });
		expect(() => join(entry, lib_dir)).toThrow(/dependency 'Greet' is not installed/);
	});
});
