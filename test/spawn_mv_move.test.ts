import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Two bugs the HTTP server demo (demos/http_server) hit when it moved each
// accepted socket into its own fiber:
//
// 1. `Fiber(work(mv h))` packed a copy of `h` into the task env but left the
//    donor's scope-exit destroy in place, so the handle was destroyed twice —
//    once by the spawning scope (closing the socket before the task read it)
//    and once by the env destructor.
// 2. On aarch64, an INLINED method's `return` inside an `async { }` block
//    was routed through the block's nursery join, so every call to a small
//    inlined method (`conn.is_open()`) waited on, released, and freed the
//    futures spawned so far — a stall, then a use-after-free.

describe("mv arguments into spawned tasks", () => {
	test("a moved mv struct is destroyed exactly once, by the task", async () => {
		const input = `import System

mv struct Handle {
	pub var int id = 0

	pub func #destroy = (self) {
		Console.write_line("destroy \\{self.id}")
	}
}

func work = (mv Handle h) {
	Console.write_line("work \\{h.id}")
}

pub func main = () {
	async {
		var h = Handle()
		h.id = 7
		Fiber(work(mv h)).start()
	}
	Console.write_line("joined")
}
`;
		// One destroy, after the task body and before the join completes.
		await build_and_check_output(
			input,
			"spawn_mv_struct_once",
			"work 7\ndestroy 7\njoined\n",
			true,
		);
	});

	test("an inlined method call inside an async block does not join the nursery", async () => {
		// The spawned fiber parks until main sends; if `h.is_ok()` joined the
		// nursery, main would wait on the fiber before ever sending.
		const input = `import System

mv struct Handle {
	pub var int id = 0

	pub func is_ok = (self, out bool) => self.id >= 0
}

func wait_for = (Channel<int> go) {
	var _ = go.receive()
	Console.write_line("released")
}

pub func main = () {
	var go = Channel<int>()
	async {
		Fiber(wait_for(go)).start()
		var h = Handle()
		if h.is_ok() {
			Console.write_line("checked")
		}
		go.send(1)
	}
	Console.write_line("joined")
}
`;
		await build_and_check_output(
			input,
			"inline_return_in_async_no_join",
			"checked\nreleased\njoined\n",
			true,
		);
	});
});
