import crypto from "node:crypto";

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// System::Crypto::ChaCha20Poly1305 and XChaCha20Poly1305 against published
// vectors (RFC 8439 2.8.2, draft-irtf-cfrg-xchacha-03 A.3.1), run on
// aarch64, C and JS. Other lengths are cross-checked against Node's own
// chacha20-poly1305.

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

async function run(name: string, body: string, expected: string): Promise<void> {
	await build_and_check_output(program(body), name, expected, true, { js: true });
}

const RFC_KEY = "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f";
const RFC_AAD = "50515253c0c1c2c3c4c5c6c7";
const SUNSCREEN =
	"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";

describe("ChaCha20Poly1305", () => {
	test("RFC 8439 2.8.2 seal, open, and rejected changes", async () => {
		await run(
			"chacha20poly1305_rfc8439",
			`
const key = Hex.decode("${RFC_KEY}") !! ""
const nonce = Hex.decode("070000004041424344454647") !! ""
const aad = Hex.decode("${RFC_AAD}") !! ""
const sealed = ChaCha20Poly1305.seal(key, nonce, "${SUNSCREEN}", aad) !! ""
Console.write_line(Hex.encode(sealed))
Console.write_line(ChaCha20Poly1305.open(key, nonce, sealed, aad) !! "rejected")
// Wrong aad, wrong nonce, wrong key, a flipped bit, a cut tag.
Console.write_line(ChaCha20Poly1305.open(key, nonce, sealed, "x") !! "rejected")
const nonce2 = Hex.decode("070000004041424344454648") !! ""
Console.write_line(ChaCha20Poly1305.open(key, nonce2, sealed, aad) !! "rejected")
const key2 = Hex.decode("908182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f") !! ""
Console.write_line(ChaCha20Poly1305.open(key2, nonce, sealed, aad) !! "rejected")
const flipped = sealed.substring(0, 5) + "\\x00" + sealed.substring(6, sealed.length)
Console.write_line(ChaCha20Poly1305.open(key, nonce, flipped, aad) !! "rejected")
Console.write_line(ChaCha20Poly1305.open(key, nonce, sealed.substring(0, 20), aad) !! "rejected")
`,
			"d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b61161ae10b594f09e26a7e902ecbd0600691\n" +
				SUNSCREEN +
				"\n" +
				"rejected\nrejected\nrejected\nrejected\nrejected\n",
		);
	});

	test("errors name the bad input", async () => {
		await run(
			"chacha20poly1305_errors",
			`
func describe = (string ! CryptoError r, out string) {
	return match r {
		case .ok(s) -> "ok \\{s.length}"
		case .fail(e) -> match e {
			case .invalid_key -> "invalid_key"
			case .invalid_argument -> "invalid_argument"
			case .not_authentic -> "not_authentic"
			case .unsupported -> "unsupported"
			case .failed -> "failed"
		}
	}
}
const key = "k" * 32
Console.write_line(describe(ChaCha20Poly1305.seal("short", "n" * 12, "hi")))
Console.write_line(describe(ChaCha20Poly1305.seal(key, "n" * 11, "hi")))
Console.write_line(describe(ChaCha20Poly1305.seal(key, "n" * 12, "")))
Console.write_line(describe(ChaCha20Poly1305.open(key, "n" * 12, "")))
Console.write_line(describe(XChaCha20Poly1305.seal(key, "n" * 12, "hi")))
Console.write_line(describe(XChaCha20Poly1305.open(key, "n" * 24, "x" * 40)))
`,
			"invalid_key\ninvalid_argument\nok 16\nnot_authentic\ninvalid_argument\nnot_authentic\n",
		);
	});

	test("block-boundary lengths match Node's chacha20-poly1305", async () => {
		const lengths = [0, 1, 15, 16, 17, 63, 64, 65, 127, 128, 129, 300];
		const key = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff));
		const nonce = Buffer.from(Array.from({ length: 12 }, (_, i) => (i * 13 + 1) & 0xff));
		const expected = lengths
			.map((n) => {
				const plain = Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + 5) & 0xff));
				const aad = Buffer.from(Array.from({ length: n % 23 }, (_, i) => i & 0xff));
				const cipher = crypto.createCipheriv("chacha20-poly1305", key, nonce, {
					authTagLength: 16,
				});
				cipher.setAAD(aad, { plaintextLength: n });
				const out = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
				return out.toString("hex") + " true";
			})
			.join("\n");
		await run(
			"chacha20poly1305_lengths",
			`
func bytes = (int n, int mul, int add, out string) {
	var sb = StringBuilder()
	for i of 0 .. n {
		sb.append_char(((i * mul + add) & 0xFF) as char)
	}
	return sb.to_string()
}
const key = bytes(32, 7, 3)
const nonce = bytes(12, 13, 1)
const lengths = [${lengths.join(", ")}]
for n of lengths {
	const plain = bytes(n, 31, 5)
	const aad = bytes(n % 23, 1, 0)
	const sealed = ChaCha20Poly1305.seal(key, nonce, plain, aad) !! ""
	const opened = ChaCha20Poly1305.open(key, nonce, sealed, aad) !! "rejected"
	Console.write_line("\\{Hex.encode(sealed)} \\{opened == plain}")
}
`,
			expected + "\n",
		);
	});
});

describe("XChaCha20Poly1305", () => {
	test("draft-irtf-cfrg-xchacha A.3.1 seal and open", async () => {
		await run(
			"xchacha20poly1305_vector",
			`
const key = Hex.decode("${RFC_KEY}") !! ""
const nonce = Hex.decode("404142434445464748494a4b4c4d4e4f5051525354555657") !! ""
const aad = Hex.decode("${RFC_AAD}") !! ""
const sealed = XChaCha20Poly1305.seal(key, nonce, "${SUNSCREEN}", aad) !! ""
Console.write_line(Hex.encode(sealed))
Console.write_line(XChaCha20Poly1305.open(key, nonce, sealed, aad) !! "rejected")
Console.write_line(XChaCha20Poly1305.open(key, nonce, sealed) !! "rejected")
`,
			"bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b4522f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff921f9664c97637da9768812f615c68b13b52ec0875924c1c7987947deafd8780acf49\n" +
				SUNSCREEN +
				"\nrejected\n",
		);
	});
});
