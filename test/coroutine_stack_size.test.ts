import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Coroutine stacks are 1 MB by default (committed lazily, so the size costs
// address space, not memory), and Coroutine.set_stack_size changes it before
// the first coroutine starts. Finished coroutines' stacks are cached and
// reused, with their deep pages handed back (madvise) first.
//
// Guard pages come from a budget (Linux: what vm.max_map_count allows, since
// each guarded stack is two mappings); past it, stacks come from unguarded
// slabs whose canary is checked at every switch. NOMEN_GUARDED_STACKS forces
// the budget, which is how these tests reach the slab path on macOS.

/** Run `body` with NOMEN_GUARDED_STACKS set (the binaries inherit the env). */
async function with_guard_budget(n: number, body: () => Promise<void>): Promise<void> {
	const before = process.env.NOMEN_GUARDED_STACKS;
	process.env.NOMEN_GUARDED_STACKS = String(n);
	try {
		await body();
	} finally {
		if (before === undefined) {
			delete process.env.NOMEN_GUARDED_STACKS;
		} else {
			process.env.NOMEN_GUARDED_STACKS = before;
		}
	}
}

// The call result goes through a local so each level keeps a real stack
// frame: the aarch64 accumulator TRE pass would turn the direct
// \`return depth(n - 1) + 1\` form into a loop that never overflows.
const DEPTH = `func depth = (int n, out int) {
	if n == 0 {
		return 0
	}
	const below = depth(n - 1)
	return below + 1
}
`;

describe("coroutine stack size", () => {
	test("the default stack holds recursion that 64 KB could not", async () => {
		const input = `import System

${DEPTH}
pub func main = () {
	async {
		var t = Coroutine(depth(5000)).start()
		Console.write_line("depth \\{t.result() !! 0}")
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
		Console.write_line("set \\{set}, depth \\{t.result() !! 0}")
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
		Console.write_line("depth \\{t.result() !! 0}")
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
				total += t.result() !! 0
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
			total += t.result() !! 0
		}
	}
	Console.write_line("warm \\{total}")
	async {
		var t = Coroutine(depth(50000)).start()
		Console.write_line("depth \\{t.result() !! 0}")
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

	test("past the guard budget, coroutines run on slab stacks", async () => {
		// Four guarded stacks, then 300 live coroutines per wave on slab
		// stacks, freed and reused across three waves.
		const input = `import System

${DEPTH}
var total = Atomic<int>()

func work = (int n) {
	const d = depth(2000 + n % 7)
	Time.sleep_ms(5)
	total.fetch_add(d)
}

pub func main = () {
	for wave of 0..3 {
		async {
			for i of 0..300 {
				Coroutine(work(i)).start()
			}
		}
	}
	Console.write_line("total \\{total.load()}")
}
`;
		await with_guard_budget(4, () =>
			build_and_check_output(input, "coroutine_stack_slab", "total 1802691\n", true),
		);
	});

	test("an overflow on a slab stack is caught at the next switch", async () => {
		// No guards at all: the 16 KB stack overflows into the gap below it,
		// and the canary check reports it when the coroutine switches out.
		// Depths overflow the 16 KB stack by a similar margin on each backend:
		// aarch64's shrink-wrapped depth frame is 16 bytes, C's is larger.
		const levels = { aarch64: 1800, c: 600 };
		const input = (n: number): string => `import System

${DEPTH}
pub func main = () {
	Coroutine.set_stack_size(16)
	async {
		var t = Coroutine(depth(${n})).start()
		Console.write_line("depth \\{t.result() !! 0}")
	}
}
`;
		await with_guard_budget(0, async () => {
			for (const arch of ["aarch64", "c"] as const) {
				let failed = false;
				try {
					await build_and_check_output(
						input(levels[arch]),
						"coroutine_stack_slab_overflow",
						"",
						true,
						{
							audit: false,
							arches: [arch],
						},
					);
				} catch (e) {
					failed = true;
					const err = e as { stderr?: string; message?: string };
					const text = (err.stderr ?? "") + (err.message ?? "");
					expect(text).toContain("coroutine stack overflow (on a stack without a guard page)");
				}
				expect(failed).toBe(true);
			}
		});
	});

	test("a slab stack that stays within its size runs normally", async () => {
		// 200 frames fit 16 KB on both backends; the C backend's makecontext
		// zeroes the region it is given (all of a 16 KB stack), so the canary
		// is written again after it.
		const input = `import System

${DEPTH}
pub func main = () {
	Coroutine.set_stack_size(16)
	async {
		var t = Coroutine(depth(200)).start()
		Console.write_line("depth \\{t.result() !! 0}")
	}
}
`;
		await with_guard_budget(0, () =>
			build_and_check_output(input, "coroutine_stack_slab_fits", "depth 200\n", true),
		);
	});
});
