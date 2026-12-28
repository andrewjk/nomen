import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { parse_program } from "./parse_with_imports";

// A coroutine may resume on another worker thread after it waits, but clang
// works out a thread-local's address once per function and reuses it. So a
// runtime function that a coroutine can call has to be `noinline` if it uses
// one: inlined into the coroutine, it would read the old worker's.

/** These run on a worker's own stack, or before the coroutine first waits. */
const NEVER_RESUMED = [
	"__nomen_altstack_ensure",
	"__nomen_detached_run",
	"__nomen_fiber_body",
	"__nomen_fiber_drain_all",
	"__nomen_fiber_help",
	"__nomen_fiber_run_here",
	"__nomen_pool_worker",
	"__nomen_runq_steal",
	"__nomen_stack_fault",
	"nomen_fiber_run_body",
];

const PROGRAM = `
import System

func child = (int n, Channel<int> done) {
	let done.send(n)
}
pub func main = () {
	var done = Channel<int>()
	async {
		Coroutine(child(1, done)).start()
	}
	Console.write("\\{done.receive() !! 0}")
}
`;

test.each<["c" | "aarch64", boolean]>([
	["c", false],
	["c", true],
	["aarch64", false],
	["aarch64", true],
])("coroutines never reuse a thread-local's address (%s, trace %s)", (arch, trace) => {
	const parsed = parse_program(PROGRAM, { arch, platform: "macos" });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch, platform: "macos", trace });
	const code = [built.headers, arch === "c" ? built.code : built.companion].join("\n");
	const names = [...code.matchAll(/__thread [^;=]*?(\w+)( = [^;]*)?;/g)].map((m) => m[1]);
	expect(names).toContain("__nomen_current_cancel_flag");
	const uses = new RegExp(`\\b(${names.join("|")})\\b`);
	const inlinable: string[] = [];
	for (const [, head, body] of code.matchAll(/^(\w[^\n;]*\)) \{\n([^]*?)^\}/gm)) {
		if (!uses.test(body) || head.includes("noinline")) continue;
		const name = head.replace(/__attribute__\(\(.*?\)\)/g, "").match(/(\w+)\(/)?.[1];
		if (name && !NEVER_RESUMED.includes(name)) inlinable.push(name);
	}
	expect(inlinable).toEqual([]);
});
