import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// On aarch64 a method parks `self` and its first three struct params in
// callee-saved registers. A further struct param used to get no home at all
// (it resolved as a global symbol and failed to link); it now spills its
// pointer to a stack slot, as a free function's does.
test("a method's fifth struct param spills to the stack", async () => {
	await build_and_check_output(
		`import System

struct P {
	var int v
}

struct Acc {
	var int base

	pub func sum = (self, P a, P b, P c, P d, P e, out int) {
		return self.base + a.v + b.v + c.v + d.v + e.v
	}

	pub func bump = (self, P a, P b, P c, ref P d) {
		d.v = self.base + a.v + b.v + c.v + d.v
	}
}

pub func main = () {
	const acc = Acc(100)
	var d = P(4)
	acc.bump(P(1), P(2), P(3), ref d)
	Console.write_line("\\{acc.sum(P(1), P(2), P(3), P(4), P(5))} \\{d.v}")
}
`,
		"method_struct_param_spill",
		"115 110\n",
		true,
		{ js: true, audit: true },
	);
});
