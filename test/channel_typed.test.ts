import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

// Typed Channel<T>: the element type is checked at every send/receive, and
// the payload rides one queue whatever T is (a string is copied in and
// moved out). Runs on both native backends and the JS backend.

describe("Channel<T>", () => {
	test("int channel across a thread", async () => {
		const input = `
func producer = (Channel<int> ch) {
	ch.send(1)
	ch.send(-2)
	ch.send(3)
}

var ch = Channel<int>()
async {
	var t = Thread(producer(ch)).start()
	t.wait()
}
var total = 0
for i of 0..3 {
	total += ch.receive()
}
Console.write_line("total: \\{total}")
`;
		await build_and_check_output(input, "channel_typed_int", "total: 2\n", false, { js: true });
	});

	test("string channel copies in and moves out", async () => {
		const input = `
var ch = Channel<string>()
var greeting = "hel" + "lo"
ch.send(greeting)
ch.send("world")
ch.send("never received")
Console.write_line(greeting)
const a = ch.receive()
const b = ch.receive()
Console.write_line("\\{a} \\{b}")
`;
		await build_and_check_output(input, "channel_typed_string", "hello\nhello world\n", false, {
			js: true,
		});
	});

	test("channels of two element types in one program", async () => {
		const input = `
var counts = Channel<uint64>()
var names = Channel<string>()
var flags = Channel<bool>()
counts.send(41)
names.send("ada")
flags.send(true)
const n = counts.receive() + 1
const s = names.receive()
if flags.receive() {
	Console.write_line("\\{s} \\{n}")
}
`;
		await build_and_check_output(input, "channel_typed_mixed", "ada 42\n", false, { js: true });
	});

	test("an unsupported element type is an error at the use site", () => {
		const errors = compile_module(`
pub func main = () {
	var ch = Channel<float>()
	ch.send(1.5)
}
`);
		const error = errors.find((e) => e.message.startsWith("Channel<float> is not supported"));
		expect(error?.line).toBe(4);
	});
});
