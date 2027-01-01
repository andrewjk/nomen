/**
 * Writes the site's agent-facing text files into `src/public/` (served as is):
 *
 * - `llms.txt`: the index, in the llms.txt format (a title, a summary, then
 *   sections of links): the agent guide, the README, the SPEC and the System
 *   library reference.
 * - `llms-full.txt`: the agent guide followed by the whole SPEC, for an agent
 *   that wants everything in one fetch.
 * - `agents.md`, `readme.md`, `spec.md`: the Markdown sources the index links
 *   to, so an agent reads Markdown rather than rendered HTML.
 *
 * Run via `pnpm llms`; `dev` and `build` regenerate it, after `render-api.ts`
 * (whose generated nav lists the library's namespaces and types).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import api_nav from "../src/lib/docs/api-nav.generated.ts";
import { docs_folder } from "./fast.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const public_dir = path.join(repo, "site/src/public");
const SITE = "https://nomenlang.dev";

const read = (file: string): string => fs.readFileSync(path.join(docs_folder, file), "utf8");

/** README.md without the parts marked for GitHub only (`<!-- site:hide -->`). */
function site_readme(): string {
	return read("README.md").replace(/<!-- site:hide -->[\s\S]*?<!-- \/site:hide -->\n?/g, "");
}

/** The README's opening paragraph: the one-line summary under the title. */
function summary(readme: string): string {
	const paragraphs = readme.split(/\n\s*\n/).map((p) => p.trim());
	const first = paragraphs.find((p) => p !== "" && !p.startsWith("#"));
	return (first ?? "").replace(/\s+/g, " ");
}

const readme = site_readme();
const agents = read("NOMEN_AGENTS.md");
const spec = read("SPEC.md");

const lines: string[] = [
	"# Nomen",
	"",
	`> ${summary(readme)}`,
	"",
	"Code examples use Nomen, not Rust, Go or Swift: check the guide before",
	"assuming another language's syntax (there is no `else if`, and loops,",
	"lambdas and errors are spelled differently).",
	"",
	"## Docs",
	"",
	`- [Agent guide](${SITE}/agents.md): commands, language directives and a compressed spec, written for coding agents. Start here.`,
	`- [Language specification](${SITE}/spec.md): every feature, with examples and the errors each rule produces`,
	`- [README](${SITE}/readme.md): an overview of the language, installation and the CLI`,
	"",
	"## System library",
	"",
];
for (const ns of api_nav) {
	const types = ns.types.map((t) => t.name).join(", ");
	lines.push(`- [${ns.name}](${SITE}${ns.href}): ${types}`);
}
lines.push(
	"",
	"## Optional",
	"",
	`- [Everything in one file](${SITE}/llms-full.txt): the agent guide followed by the whole specification`,
	`- [Playground](${SITE}/playground): compile and run Nomen in the browser`,
	"",
);

fs.mkdirSync(public_dir, { recursive: true });
fs.writeFileSync(path.join(public_dir, "llms.txt"), lines.join("\n"));
fs.writeFileSync(path.join(public_dir, "llms-full.txt"), `${agents.trimEnd()}\n\n---\n\n${spec}`);
fs.writeFileSync(path.join(public_dir, "agents.md"), agents);
fs.writeFileSync(path.join(public_dir, "readme.md"), readme);
fs.writeFileSync(path.join(public_dir, "spec.md"), spec);

console.log(
	`render-llms: wrote llms.txt (${api_nav.length} namespaces), llms-full.txt and 3 .md files`,
);
