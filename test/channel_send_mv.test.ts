import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// `Channel<string>.send` takes an owned string variable with `mv`, like
// `List.push`: the sender gives it up, and nothing is freed twice or leaked
// whether the message is received or left in the queue.

for (const arch of ["c", "aarch64"] as const) {
	test(`send(mv s) moves the string in without a leak or double free (${arch})`, async () => {
		await build_and_check_output(
			`
import System
pub func main = () {
	var ch = Channel<string>()
	var first = "hel" + "lo"
	var second = "wor" + "ld"
	var kept = "ke" + "pt"
	ch.send(mv first)
	ch.send(mv second)
	ch.send(kept.copy())
	ch.send(mv kept)
	const a = ch.receive() !! ""
	Console.write("\\{a} ")
	const b = ch.receive() !! ""
	Console.write("\\{b}")
}
`,
			`channel_send_mv_${arch}`,
			"hello world",
			true,
			{ arches: [arch], audit: true },
		);
	});
}
