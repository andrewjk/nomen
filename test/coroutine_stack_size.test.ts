import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Coroutine stacks are 1 MB by default (committed lazily, so the size costs
// address space, not memory), and Coroutine.set_stack_size changes it before
// the first coroutine starts. Finished coroutines' stacks are cached and
// reused, with their deep pages handed back (madvise) first.

const DEPTH = `func depth = (int n, out int) {
	if n == 0 {
		return 0
	}
	return depth(n - 1) + 1
}
`;

describe("coroutine stack size", () => {
	test("the default stack holds recursion that 64 KB could not", async () => {
		const input = `import System

${DEPTH}
pub func main = () {
	async {
		var t = Coroutine(depth(5000)).start()
		Console.write_line("depth \\{t.result()}")
	}
}
`;
		await build_and_check_output(input, "coroutine_stack_default", "depth 5000\n", true);
	});

	test("set_stack_size raises the size, and is refused once a coroutine ran", async () => {
		const input = `import System

${DEPTH}
pub func main = () {
	const set = Coroutine.set_stack_size(32768)
	async {
		var t = Coroutine(depth(200000)).start()
		Console.write_line("set \\{set}, depth \\{t.result()}")
	}
	Console.write_line("later \\{Coroutine.set_stack_size(64)}, bad \\{Coroutine.set_stack_size(0)}")
}
`;
		await build_and_check_output(
			input,
			"coroutine_stack_set",
			"set 1, depth 200000\nlater 0, bad 0\n",
			true,
		);
	});

	test("a smaller stack overflows with an explanation", async () => {
		const input = `import System

${DEPTH}
pub func main = () {
	Coroutine.set_stack_size(64)
	async {
		var t = Coroutine(depth(5000)).start()
		Console.write_line("depth \\{t.result()}")
	}
}
`;
		for (const arch of ["aarch64", "c"] as const) {
			let failed = false;
			try {
				await build_and_check_output(input, "coroutine_stack_small", "", true, {
					audit: false,
					arches: [arch],
				});
			} catch (e) {
				failed = true;
				const err = e as { stderr?: string; message?: string };
				const text = (err.stderr ?? "") + (err.message ?? "");
				expect(text).toContain("coroutine stack overflow");
			}
			expect(failed).toBe(true);
		}
	});

	test("reused stacks recurse deeply and keep their guard", async () => {
		const input = `import System

${DEPTH}
pub func main = () {
	var total = 0
	for round of 0..20 {
		async {
			for i of 0..10 {
				var t = Coroutine(depth(5000 + i)).start()
				total += t.result()
			}
		}
	}
	Console.write_line("total \\{total}")
}
`;
		await build_and_check_output(input, "coroutine_stack_reuse", "total 1000900\n", true);
	});

	test("a reused stack still overflows with an explanation", async () => {
		const input = `import System

${DEPTH}
pub func main = () {
	Coroutine.set_stack_size(128)
	var total = 0
	async {
		for i of 0..50 {
			var t = Coroutine(depth(100)).start()
			total += t.result()
		}
	}
	Console.write_line("warm \\{total}")
	async {
		var t = Coroutine(depth(50000)).start()
		Console.write_line("depth \\{t.result()}")
	}
}
`;
		for (const arch of ["aarch64", "c"] as const) {
			let failed = false;
			try {
				await build_and_check_output(input, "coroutine_stack_reuse_small", "", true, {
					audit: false,
					arches: [arch],
				});
			} catch (e) {
				failed = true;
				const err = e as { stderr?: string; message?: string };
				const text = (err.stderr ?? "") + (err.message ?? "");
				expect(text).toContain("coroutine stack overflow");
			}
			expect(failed).toBe(true);
		}
	});
});
