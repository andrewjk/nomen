/// <reference types="node" />
// format_all.mts <folder>: lay out every Nomen file in a folder, as `nomen format` does. That also corrects how
// ownership is spelled, which takes most of its time and which translated code doesn't need.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { format_source } from "../../../src/format.ts";

const folder = process.argv[2];
for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
	if (!name.endsWith(".nm")) continue;
	const file = join(folder, name);
	const { code, unsafe } = format_source(readFileSync(file, "utf8"));
	if (unsafe) {
		console.error(`${name}: ${unsafe}`);
		process.exitCode = 1;
	}
	writeFileSync(file, code);
}
