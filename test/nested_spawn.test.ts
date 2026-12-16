import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("nested_spawn");

// A spawned (Thread/Coroutine) NESTED function: the C trampoline's forward
// declaration copies the callee's declared parameter types. The callee was
// looked up by its bare name, so when two functions each nested a
// same-named helper (`work`) with different signatures, the declaration
// took the first one's parameters (or the argument types) and clashed with
// the real `outer_work` prototype ("conflicting types").

describe("spawning nested functions", () => {
	batch.test(
		"same-named nested helpers with different signatures",
		`import System

func first = () {
	func work = (uint64 arg) {
		Console.write_line("first \\{arg}")
	}
	async {
		var t = Thread(work(1)).start()
		t.wait()
	}
}

func second = () {
	func work = (Channel<uint64> ch, uint64 n) {
		ch.send(n)
	}
	const ch = Channel<uint64>()
	async {
		Thread(work(ch, 3)).start()
		Thread(work(ch, 4)).start()
	}
	const v = ch.receive() !! 0
	const w = ch.receive() !! 0
	Console.write_line("second \\{v + w}")
}

func third = () {
	func work = (string s, out string) {
		return s + "!"
	}
	async {
		var t = Thread(work("hi")).start()
		Console.write_line("third " + (t.result() !! ""))
	}
}

pub func main = () {
	first()
	second()
	third()
}
`,
		"same_named_helpers",
		"first 1\nsecond 7\nthird hi!\n",
		{ raw: true },
	);

	batch.test(
		"nested helper returning a value through a coroutine",
		`
func work = (uint64 n, out uint64) {
	return n * 2
}

async {
	var f = Coroutine(work(21)).start()
	Console.write_line("\\{f.result_uint64()}")
}
`,
		"coroutine_helper",
		"42\n",
	);

	batch.test(
		"nested producer and consumer on a channel",
		`
func produce = (Channel<int> ch) {
	ch.send(40)
	ch.send(2)
	ch.close()
}

func consume = (Channel<int> ch, out int) {
	var total = 0
	var open = true
	while open {
		match ch.receive() {
			case .ok(v) -> total += v
			case .fail(_) -> open = false
		}
	}
	return total
}

var ch = Channel<int>()
async {
	var c = Thread(consume(ch)).start()
	Thread(produce(ch)).start()
	Console.write_line("total: \\{c.result() !! 0}")
}
`,
		"producer_consumer",
		"total: 42\n",
	);
});
