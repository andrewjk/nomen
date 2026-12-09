import path from "node:path";

import { expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import { get_library } from "../src/lib.ts";
import parse from "../src/parse.ts";

const system = get_library(path.resolve(import.meta.dirname, "../core"));

// glibc's __errno_location is const, so a release build could reuse errno's
// address across a park and read another thread's errno after the coroutine
// moves workers. The C runtime routes errno through a non-const helper on
// Linux, ahead of the library code (which includes main.h first).
test("C on Linux reads errno through a non-const helper", () => {
	const source = `
		import System
		pub func main = () {
			const ok = Tcp.send_all_until(1, "x", 0)
			Console.write_line("\\{ok}")
		}
	`;
	const tree = parse(source, system, undefined, {
		allow_internal: true,
		arch: "c",
		platform: "linux",
	});
	expect(tree.errors).toEqual([]);
	const built = build(tree.root, { arch: "c", platform: "linux" });
	expect(built.errors ?? []).toEqual([]);
	expect(built.headers).toContain("#define errno (*__nomen_errno_location())");
	expect(built.code).toContain('#include "main.h"');
	expect(built.code.indexOf('#include "main.h"')).toBeLessThan(
		built.code.indexOf("errno == EAGAIN"),
	);
});
