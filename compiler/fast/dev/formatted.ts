/// <reference types="node" />
// formatted.ts: lay out every .nm file of the repository, as it is and with its space changed, and every source in the
// formatter's tests, with the current formatter, for formatted.py to compare
import fs from "node:fs";
import path from "node:path";

import { format_source } from "../../../src/format.ts";

const [, , from, to] = process.argv;
for (const name of fs.readdirSync(from)) {
	const source = fs.readFileSync(path.join(from, name), "utf8");
	let made = `SKIPPED\n${source}`;
	try {
		const it = format_source(source, {});
		if (!it.unsafe) made = it.code;
	} catch {
		// (It can't read a file that ends in the middle of something.)
	}
	fs.writeFileSync(path.join(to, name), made);
}
