import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// Reading an element of an `Array<S>` whose struct needs a destroy (here, a
// `Map` field). The array accessor byte-copies the slot, so the read is a
// pure borrow: neither a binding nor the expression-temp receiver may free
// the slot's buffers (that was an AUDIT-STALE-FREE on both backends).

const header = `
mv struct S {
	mv Map<string, int> m
}
`;

async function run(name: string, body: string, expected: string): Promise<void> {
	const program = `import System\n${header}\npub func main = () {\n${body}\n}\n`;
	await build_and_check_output(program, name, expected, true, { js: true, audit: true });
}

describe("Array<S> element reads borrow the slot", () => {
	test("expression reads, bindings and for-of", async () => {
		await run(
			"array_struct_element_reads",
			`	var n = Map<string, int>()
	n.set("a", 1)
	const Array<S> a = [S(mv n)]
	const x = a.at(0).m.length
	const q = a.at(0)
	var total = 0
	for s of a {
		total += s.m.length
	}
	Console.write_line("\\{x} \\{a.at(0).m.length} \\{q.m.get_or("a", 0)} \\{a.first().m.length} \\{total}")`,
			"1 1 1 1 1\n",
		);
	});

	test("copy() gives an independent element", async () => {
		await run(
			"array_struct_element_copy",
			`	var n = Map<string, int>()
	n.set("a", 1)
	const Array<S> a = [S(mv n)]
	var q = a.at(0).copy()
	q.m.set("b", 2)
	Console.write_line("\\{q.m.length} \\{a.at(0).m.length}")`,
			"2 1\n",
		);
	});

	test("mutating through the borrow is rejected", () => {
		const parsed = parse_raw(`import System
${header}
pub func main = () {
	var n = Map<string, int>()
	n.set("a", 1)
	var Array<S> a = [S(mv n)]
	var q = a.at(0)
	q.m.set("b", 2)
	Console.write_line("\\{q.m.length}")
}
`);
		expect(parsed.errors.map((e) => e.message)).toContain(
			"Borrow 'q' was invalidated by a mutation of its owner of 'a'; re-fetch it after the mutation",
		);
	});
});
