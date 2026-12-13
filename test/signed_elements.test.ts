import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// Signed sub-word elements (int8/int16/int32) read back from containers keep
// their sign on aarch64: the generic raw loads are width-matched
// (ldrb/ldrh/ldr w, which zero-extend), so they sign-extend when T_SIGNED is
// set. Before, `List<int8>` holding -1 compared as 255 and a negative
// `Map<int8, ...>` key never matched its stored copy.

test("signed sub-word container elements keep their sign", async () => {
	await build_and_check_output(
		`
import System

pub func main = () {
	var l = List<int8>()
	var i = 0
	while i < 300; i += 1 {
		l.push(-1)
	}
	var total = 0
	for x of l {
		total += x
	}
	var m = Map<int8, int>()
	m.set(-5, 42)
	var m2 = Map<int16, int>()
	m2.set(-1000, 9)
	var h = List<int16>()
	h.push(-300)
	var w = List<int32>()
	w.push(-70000)
	var u = List<uint8>()
	u.push(200)
	var s = StableList<int8>()
	s.push(-7)
	Console.write_line("\\{l.at_or(0, 0) < 0} \\{total} \\{m.get_or(-5, 0)} \\{m2.get_or(-1000, 0)}")
	Console.write_line("\\{h.at_or(0, 0)} \\{w.at_or(0, 0)} \\{u.at_or(0, 0)} \\{s.at_or(0, 0)}")
}
`,
		"signed_elements",
		"true -300 42 9\n-300 -70000 200 -7\n",
		true,
	);
});
