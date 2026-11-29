import fs from "node:fs";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { get_library } from "../src/lib";
import parse from "../src/parse";

// NOMEN_AGENTS.md is the reference `nomen init` copies into every new
// project as AGENTS.md: its complete examples must compile. (Blocks with
// `...` placeholders are skipped; add a key here when adding a block.)

const system = get_library(path.resolve("core"));
const doc = fs.readFileSync("NOMEN_AGENTS.md", "utf8");
const blocks = [...doc.matchAll(/```nomen\n([\s\S]*?)```/g)].map((m) => m[1]);
const wanted = ["func describe", "func doubled", "pub func map<U>", "Channel<int>()"];

for (const key of wanted) {
	test(key, () => {
		const block = blocks.find((b) => b.includes(key));
		expect(block).toBeDefined();
		const top = key.startsWith("Channel")
			? `import System\n\npub func main = () {\n${block}\n}\n`
			: `import System\n\n${block}\npub func main = () {\n}\n`;
		const errors = parse(top, system).errors.map((e) => `${e.line}: ${e.message}`);
		expect(errors).toEqual([]);
	});
}
