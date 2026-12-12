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

// Two coroutines that keep a float across a channel wait. The aarch64 fiber
// switch saved x19-x30 and sp but not d8-d15, so a coroutine resumed with the
// other one's float registers and the sums came out wrong.
test("coroutines keep float registers across a switch", async () => {
	const input = `import System

func acc = (Channel<int> inbox, Channel<float> res, float scale) {
	var total = 0.0
	var k = scale
	while true {
		const v = inbox.receive() !! break
		total += k * (v as float)
		k += 0.5
	}
	res.send(total)
}

pub func main = () {
	var a = Channel<int>()
	var b = Channel<int>()
	var res = Channel<float>()
	var sum = 0.0
	async {
		Coroutine(acc(a, res, 1.0)).start()
		Coroutine(acc(b, res, 1000.0)).start()
		for i of 0..1000 {
			a.send(i)
			b.send(i)
		}
		a.close()
		b.close()
		sum += res.receive() !! 0.0
		sum += res.receive() !! 0.0
	}
	Console.write_line("\\{sum}")
}
`;
	await build_and_check_output(input, "coroutine_float_registers", "832833000.0\n", true);
});
