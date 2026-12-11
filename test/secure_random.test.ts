import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// System::Crypto::SecureRandom on aarch64, C and JS. The bytes differ on
// every run, so the program prints only facts about them.

describe("SecureRandom.bytes", () => {
	test("returns n bytes that differ between calls", async () => {
		await build_and_check_output(
			`
import System
import System::Crypto
pub func main = () {
	const a = SecureRandom.bytes(32)
	const b = SecureRandom.bytes(32)
	const big = SecureRandom.bytes(70000)
	// Every byte value turns up in 70000 random bytes.
	var seen = 0
	var int[256] counts = [${Array(256).fill(0).join(", ")}]
	for i of 0 .. big.length {
		const c = big.char_code_at_or(i, 0)
		if c >= 0 && c < 256 {
			counts.set(c, counts.at(c) + 1)
		}
	}
	for c of counts {
		if c > 0 {
			seen += 1
		}
	}
	Console.write_line("\\{a.length} \\{b.length} \\{a != b} \\{big.length} \\{seen}")
	Console.write_line("\\{SecureRandom.bytes(0).length} \\{SecureRandom.bytes(-1).length}")
}
`,
			"secure_random_bytes",
			"32 32 true 70000 256\n0 0\n",
			true,
			{ js: true },
		);
	});
});
