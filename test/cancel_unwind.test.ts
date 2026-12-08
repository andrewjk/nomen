import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Implicit cancellation unwind (docs/CANCEL_UNWIND.md): a cancelled task
// stops at its next `while` iteration without checking, and every frame up
// to the task's entry returns early, running its #destroy (the leak audit
// checks owned memory is freed on the way out).

const spin_decl = `
func spin = (int n, out int) {
	var i = n
	while i >= 0 {
		i = (i + 1) % 1000
	}
	return i
}
`;

describe("implicit cancellation unwind", () => {
	test("a cancelled while loop unwinds its callers, running #destroy", async () => {
		const input = `
import System

mv struct Guard {
	var int id = 0

	pub func #destroy = (self) {
		Console.write_line("destroyed \\{self.id}")
	}
}
${spin_decl}
func outer = (int n, out int) {
	var g = Guard()
	g.id = 7
	const label = "run " + "\\{n}"
	const v = spin(n)
	Console.write_line("after spin \\{label}")
	return v + 1
}

pub func main = () {
	var t = Thread(outer(1)).start()
	Time.sleep_ms(30)
	t.cancel()
	const r = t.result()
	Console.write_line("result \\{r}")
}
`;
		await build_and_check_output(input, "cancel_unwind_destroy", "destroyed 7\nresult 0\n", true);
	});

	test("a nursery timeout stops a spinning coroutine", async () => {
		const input = `
import System
${spin_decl}
pub func main = () {
	async(timeout = 30) {
		Coroutine(spin(1)).start()
		Thread(spin(2)).start()
	}
	Console.write_line("nursery done")
}
`;
		await build_and_check_output(input, "cancel_unwind_nursery", "nursery done\n", true);
	});

	test("fallible and unit-result functions unwind with a success zero", async () => {
		const input = `
import System

error StepError {
	case bad
}

func count = (int n, out int ! StepError) {
	if n < 0 {
		return .bad
	}
	var i = n
	while i >= 0 {
		i = (i + 1) % 1000
	}
	return i
}

func run = (int n, out ! StepError) {
	const c = count(n)!
	Console.write_line("counted \\{c}")
}

pub func main = () {
	var t = Coroutine(run(1)).start()
	Time.sleep_ms(30)
	t.cancel()
	match t.result() {
		case .ok -> Console.write_line("ok")
		case .fail(e) -> Console.write_line("failed")
	}
}
`;
		await build_and_check_output(input, "cancel_unwind_result", "ok\n", true);
	});

	test("code only main reaches gets no checks", async () => {
		const input = `
import System
${spin_decl}
func sum_to = (int n, out int) {
	var i = 0
	var s = 0
	while i < n {
		s += i
		i += 1
	}
	return s
}

pub func main = () {
	Console.write_line("\\{sum_to(4)}")
	var t = Thread(spin(1)).start()
	t.cancel()
	t.wait()
}
`;
		const built = await build_and_check_output(input, "cancel_unwind_main_only", "6\n", true);
		const code = built.c.code;
		const body = (name: string) => {
			const at = code.indexOf(`// Func ${name}\n`);
			expect(at).toBeGreaterThanOrEqual(0);
			return code.slice(at, code.indexOf("\n}\n", at));
		};
		expect(body("sum_to")).not.toContain("current_cancelled");
		expect(body("spin")).toContain("current_cancelled");
	});
});
