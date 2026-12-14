import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("handle_hook");

// Prototype: the `#handle` construction hook. Declaring `#handle` on a
// struct synthesizes `<Name>Handle` — a NON-mv twin (copies never destroy,
// so the capture-MOVES rule never fires) with mirrors of every public
// bare-self method and a `Handle(owner)` minter. Expected semantics:
//   - the mint is a snapshot (later owner writes don't show in the copy)
//   - captures are copies: the owner stays usable after wiring
describe("#handle construction hook", () => {
	{
		const input = `
import System

pub mv struct Counter {
	var uint64 handle = 0

	pub func #init = (ref self) {
		self.handle = 42
	}

	pub func value = (self, out uint64) {
		return self.handle
	}

	pub func #handle = () {}
}

pub struct Holder {
	var CounterHandle counter
}

pub func main = (Init init) {
	var Counter c = Counter()

	// Mint a view of the owner: a copy that owns nothing.
	var CounterHandle ch = CounterHandle(c)

	// Capture the view into a closure — a copy again; the owner stays
	// fully usable.
	var func (out uint64) get = () => ch.value()

	// Mutating the owner after the mint does not affect the snapshot.
	c.handle = 99

	var Holder h = Holder(CounterHandle(c))
	Console.write_line("\\{h.counter.value()}")
	Console.write_line("\\{get()}")
	Console.write_line("\\{c.value()}")
}
`;
		batch.test("mint, capture, snapshot", input, "handle_proto", "99\n42\n99", {
			raw: true,
			audit: false,
			timeout: 300000,
		});
		test("mint, capture, snapshot (checks)", () => {
			const parsed = parse_raw(input);
			expect(parsed.errors).toEqual([]);
		});
	}
});
