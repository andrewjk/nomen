import crypto from "node:crypto";

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// System::Crypto::Sha512 against the FIPS 180-4 examples, on aarch64, C and JS.
// Boundary lengths and chunked updates are cross-checked against Node's SHA-512.

function program(body: string): string {
	return `
import System
import System::Crypto
import System::Text

pub func main = () {
${body}
}
`;
}

const sha = (data: string): string => crypto.createHash("sha512").update(data).digest("hex");

describe("Sha512", () => {
	test("FIPS 180-4 vectors and boundary lengths", async () => {
		const long =
			"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
		const lengths = [111, 112, 113, 127, 128, 129, 255, 256, 1000];
		const body =
			`Console.write_line(Hex.encode(Sha512.hash("")))
Console.write_line(Hex.encode(Sha512.hash("abc")))
Console.write_line(Hex.encode(Sha512.hash("${long}")))
` + lengths.map((n) => `Console.write_line(Hex.encode(Sha512.hash("a" * ${n})))`).join("\n");
		const expected =
			"cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e\n" +
			"ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f\n" +
			"8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909\n" +
			lengths.map((n) => sha("a".repeat(n)) + "\n").join("");
		await build_and_check_output(program(body), "sha512_vectors", expected, true, { js: true });
	});

	test("chunked updates match the one-shot digest, and finish resets", async () => {
		const msg = "The quick brown fox jumps over the lazy dog. ".repeat(7);
		await build_and_check_output(
			program(`
const msg = "${msg}"
const expected = Hex.encode(Sha512.hash(msg))
var sizes = [1, 5, 127, 128, 129, 300]
var hasher = Sha512()
for size of sizes {
	var i = 0
	while i < msg.length; i += size {
		var end = i + size
		if end > msg.length {
			end = msg.length
		}
		hasher.update(msg.substring(i, end))
	}
	const got = Hex.encode(hasher.finish())
	Console.write("\\{got == expected} ")
}
Console.write_line(expected)
`),
			"sha512_incremental",
			"true true true true true true " + sha(msg) + "\n",
			true,
			{ js: true, audit: true },
		);
	});
});
