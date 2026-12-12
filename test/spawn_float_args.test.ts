import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A float argument to a spawned call. On aarch64 the construction helper and
// the trampoline were declared with C `double` parameters, so they read and
// passed d0 while the Nomen side carries a float's bits in an x register:
// the task got garbage and the program crashed.
test("float arguments to Thread and Coroutine", async () => {
	const input = `import System

func half = (float scale, out int) {
	return (scale * 0.5) as int
}

func mix = (int a, float b, float32 c, out float) {
	return (a as float) + b + (c as float)
}

pub func main = () {
	var total = 0
	var mixed = 0.0
	async {
		var t1 = Coroutine(half(8.0)).start()
		var t2 = Thread(half(20.0)).start()
		var t3 = Coroutine(mix(1, 2.5, 0.25 as float32)).start()
		total += t1.result() !! 0
		total += t2.result() !! 0
		mixed = t3.result() !! 0.0
	}
	Console.write_line("\\{total} \\{mixed}")
}
`;
	await build_and_check_output(input, "spawn_float_args", "14 3.75\n", true);
});
