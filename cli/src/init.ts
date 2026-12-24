import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A name must be a portable folder name: letters, digits, underscore and
// hyphen only. Anything else (slashes, spaces, dots) would either break the
// filesystem layout or produce an invalid package name.
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

const GITIGNORE = `build/
.nomen/
`;

function package_jsonc(name: string): string {
	return `{
	"name": "${name}",
	"entry": "src/main.nm"
	// The System library is resolved automatically from your nomen-lang
	// install. To pin a local checkout instead, uncomment:
	// "imports": { "System": "~/Source/nomen/core" }
}
`;
}

const MAIN_NM = `import System

pub func add = (int a, int b) => a + b

pub func main = (Init init) {
	Console.write("Hello world, 2 + 2 is \\{add(2, 2)}!\\n")
}
`;

const TEST_NM = `import System
import System::Test

pub func test_add = (ref Tester t) {
	t.expect(add(2, 2) == 4, "2 + 2 should equal 4")
}
`;

function readme(name: string): string {
	return `# ${name}

A [Nomen](https://github.com/andrewjk/nomen) project.

## Build

\`\`\`bash
nomen build
\`\`\`

## Run

\`\`\`bash
nomen run
\`\`\`

## Test

\`\`\`bash
nomen test
\`\`\`
`;
}

// Resolve a bundled asset (core/, n/ or NOMEN_AGENTS.md) shipped alongside the
// CLI. In the published package these sit next to dist/; in the dev tree they
// live one level up (the repo root), so check both. In the dev tree the
// REPO's live copy wins — a stale `cli/core` bundle left by an old
// `pnpm build` must not shadow the current `core/` (a silent-wrong-library
// tar pit; see FOLLOWUP.md, "Stale cli/core asset copy"). In a published
// install (running from node_modules) the shipped copy wins, so a consumer
// project's sibling `core/` directory is never picked up.
export function find_bundled(filename: string): string | undefined {
	const here = path.dirname(fileURLToPath(import.meta.url));
	const cli_root = path.dirname(here);
	const repo_root = path.join(cli_root, "..");
	const dev_tree = !cli_root.includes("node_modules");
	const candidates = dev_tree
		? [path.join(repo_root, filename), path.join(cli_root, filename)]
		: [path.join(cli_root, filename), path.join(repo_root, filename)];
	for (const c of candidates) {
		if (fs.existsSync(c)) return path.resolve(c);
	}
	return undefined;
}

// The audit runtime for `--audit` builds: the dev tree's LIVE copy
// (repo_root/src/audit_runtime.c — a stale bundled snapshot must not shadow
// it, same posture as the cli/core rule above), else the copy shipped at the
// package root by `scripts/bundle-assets.mjs` in a published install. Lets
// `nomen test/run --audit` work outside the nomen checkout with no
// --audit-runtime flag.
export function find_bundled_audit_runtime(): string | undefined {
	return find_bundled("src/audit_runtime.c") ?? find_bundled("audit_runtime.c");
}

/** The runtime `--trace` builds link, found the same way. */
export function find_bundled_trace_runtime(): string | undefined {
	return find_bundled("src/trace_runtime.c") ?? find_bundled("trace_runtime.c");
}

/**
 * `nomen init <name>`: scaffold a new project under `./<name>` with a sensible
 * starting layout (package.jsonc, src/main.nm, a starter test, README and an
 * AGENTS.md copied from the bundled NOMEN_AGENTS.md template).
 */
export function run_init(name: string | undefined): void {
	if (!name) {
		console.log("Usage: nomen init <name>");
		process.exit(1);
	}
	if (!NAME_RE.test(name)) {
		console.log(
			`Invalid project name "${name}". Use letters, digits, '-' or '_' (must start with a letter).`,
		);
		process.exit(1);
	}

	const target = path.resolve(process.cwd(), name);
	if (fs.existsSync(target)) {
		console.log(`Already exists: ${target}`);
		process.exit(1);
	}

	const agents_template = find_bundled("NOMEN_AGENTS.md");
	if (!agents_template) {
		console.log("Could not locate NOMEN_AGENTS.md template alongside the CLI.");
		process.exit(1);
	}

	const src = path.join(target, "src");
	const test = path.join(target, "test");
	fs.mkdirSync(src, { recursive: true });
	fs.mkdirSync(test, { recursive: true });

	fs.writeFileSync(path.join(target, ".gitignore"), GITIGNORE);
	fs.writeFileSync(path.join(target, "package.jsonc"), package_jsonc(name));
	fs.writeFileSync(path.join(src, "main.nm"), MAIN_NM);
	fs.writeFileSync(path.join(test, "main.test.nm"), TEST_NM);
	fs.writeFileSync(path.join(target, "README.md"), readme(name));
	fs.writeFileSync(path.join(target, "AGENTS.md"), fs.readFileSync(agents_template));

	console.log(`Created ${name}/`);
	console.log(`  ${name}/.gitignore`);
	console.log(`  ${name}/package.jsonc`);
	console.log(`  ${name}/src/main.nm`);
	console.log(`  ${name}/test/main.test.nm`);
	console.log(`  ${name}/README.md`);
	console.log(`  ${name}/AGENTS.md`);
	console.log(`\nNext: cd ${name} && nomen run`);
}
