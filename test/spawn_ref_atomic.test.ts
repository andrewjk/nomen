import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// `ldaddal xS, xT, [xN]` (Atomic.fetch_add) writes xT, its SECOND register.
// The copy coalescer read it as a source, renamed it to the register holding
// the Atomic's address, and the atomic's old value overwrote that pointer:
// a looping worker crashed on its second iteration. (A spawned worker with a
// `ref Atomic` was where this showed up first; a direct call does it too.)
const WORKER = `
func worker = (ref Atomic<int> a, int rounds) {
	for i of 0..rounds {
		a.fetch_add(1)
	}
}
`;

test("the coalescer leaves an atomic's destination register alone", () => {
	const parsed = parse_raw(
		`import System
${WORKER}
pub func main = () {
	var a = Atomic<int>()
	worker(ref a, 5)
}
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "aarch64" }).code;
	const start = code.indexOf("\nworker:");
	const body = code.slice(start, code.indexOf("ret", start));
	const atomic = /ldaddal x\d+, (x\d+), \[(x\d+)/.exec(body);
	expect(atomic).not.toBeNull();
	// The base (via `add x8, xA, #8`) and the destination are different.
	const base_add = new RegExp(`add ${atomic![2]}, (x\\d+), #8`).exec(body);
	expect(base_add).not.toBeNull();
	expect(atomic![1]).not.toBe(base_add![1]);
});

test("a looping worker with a ref Atomic runs when spawned", async () => {
	await build_and_check_output(
		`
import System
${WORKER}
pub func main = () {
	var a = Atomic<int>()
	async {
		for c of 0..4 {
			Coroutine(worker(ref a, 5)).start()
		}
		Thread(worker(ref a, 5)).start()
	}
	worker(ref a, 5)
	Console.write("a \\{a.load()}")
}
`,
		"spawn_ref_atomic_loop",
		"a 30",
		true,
	);
});
