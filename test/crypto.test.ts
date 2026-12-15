import crypto from "node:crypto";

import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

describe("base64", () => {
	const batch = output_batch("base64");

	// System::Text::Base64 and Hex against RFC 4648 (sections 4, 5, 8 and the
	// section 10 test vectors), run on aarch64, C and JS.

	const HELPERS = `
func show = (view string text) {
	match Base64.decode(text) {
		case .ok(b) -> Console.write_line("ok \\{b}")
		case .fail(e) {
			match e {
				case .invalid_length -> Console.write_line("invalid_length")
				case .invalid_character(p) -> Console.write_line("invalid_character \\{p}")
				case .invalid_padding -> Console.write_line("invalid_padding")
			}
		}
	}
}

func show_url = (view string text) {
	match Base64.decode_url(text) {
		case .ok(b) -> Console.write_line("ok \\{Hex.encode(b)}")
		case .fail(e) {
			match e {
				case .invalid_length -> Console.write_line("invalid_length")
				case .invalid_character(p) -> Console.write_line("invalid_character \\{p}")
				case .invalid_padding -> Console.write_line("invalid_padding")
			}
		}
	}
}

func show_hex = (view string text) {
	match Hex.decode(text) {
		case .ok(b) -> Console.write_line("ok \\{b}")
		case .fail(e) {
			match e {
				case .invalid_length -> Console.write_line("invalid_length")
				case .invalid_character(p) -> Console.write_line("invalid_character \\{p}")
			}
		}
	}
}
`;

	function run(title: string, name: string, body: string, expected: string): void {
		const input = `
import System
import System::Text
${HELPERS}
pub func main = () {
${body}
}
`;
		batch.test(title, input, name, expected, { raw: true, js: true });
	}

	const RFC_INPUTS = ["", "f", "fo", "foo", "foob", "fooba", "foobar"];
	const RFC_BASE64 = ["", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "Zm9vYmE=", "Zm9vYmFy"];

	describe("Base64 encode", () => {
		run(
			"RFC 4648 section 10 vectors, padded",
			"base64_encode_rfc",
			RFC_INPUTS.map((s) => `Console.write_line("[" + Base64.encode("${s}") + "]")`).join("\n"),
			RFC_BASE64.map((s) => `[${s}]\n`).join(""),
		);

		run(
			"URL-safe alphabet omits padding",
			"base64_encode_url",
			`
${RFC_INPUTS.map((s) => `Console.write_line("[" + Base64.encode_url("${s}") + "]")`).join("\n")}
Console.write_line(Base64.encode("\\xFB\\xFF") + " " + Base64.encode_url("\\xFB\\xFF"))
Console.write_line(Base64.encode("\\xFB\\xEF\\xBE") + " " + Base64.encode_url("\\xFB\\xEF\\xBE"))
`,
			RFC_BASE64.map((s) => `[${s.replace(/=/g, "")}]\n`).join("") + "+/8= -_8\n++++ ----\n",
		);

		// Bytes 0-255: decoded results hold NUL bytes, which must survive the
		// copy into the Result on every backend.
		{
			const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
			run(
				"every byte value round-trips through both alphabets",
				"base64_all_bytes",
				`
var sb = StringBuilder()
for i of 0 .. 256 {
	sb.append_char(i as char)
}
const data = sb.to_string()
Console.write_line(Base64.encode("\\x00\\x00\\x00\\x00"))
show_url("AAEC")
const std = Base64.encode(data)
const url = Base64.encode_url(data)
Console.write_line(std)
Console.write_line(url)
match Base64.decode(std) {
	case .ok(b) -> Console.write_line("\\{b == data}")
	case .fail(e) -> Console.write_line("fail")
}
match Base64.decode_url(url) {
	case .ok(b) -> Console.write_line("\\{b == data}")
	case .fail(e) -> Console.write_line("fail")
}
`,
				`AAAAAA==\nok 000102\n${bytes.toString("base64")}\n${bytes.toString("base64url")}\ntrue\ntrue\n`,
			);
		}
	});

	describe("Base64 decode", () => {
		run(
			"RFC 4648 section 10 vectors",
			"base64_decode_rfc",
			RFC_BASE64.map((s) => `show("${s}")`).join("\n"),
			RFC_INPUTS.map((s) => `ok ${s}\n`).join(""),
		);

		run(
			"URL-safe decode accepts padded and unpadded input",
			"base64_decode_url",
			`
show_url("Zg")
show_url("Zg==")
show_url("Zm8")
show_url("Zm8=")
show_url("-_8")
show_url("-_8=")
show_url("----")
`,
			"ok 66\nok 66\nok 666f\nok 666f\nok fbff\nok fbff\nok fbefbe\n",
		);

		run(
			"invalid input reports the error",
			"base64_decode_errors",
			`
show("Zg")
show("Zg=")
show("Zm9vY")
show("Zm9v!A==")
show("Zm9v\\nYmE")
show("-_8=")
show("Zg=a")
show("Z===")
show("====")
show("Zh==")
show("Zm9=")
show_url("Z")
show_url("Zg=")
show_url("+/8")
show_url("Zh")
`,
			"invalid_length\n" +
				"invalid_length\n" +
				"invalid_length\n" +
				"invalid_character 4\n" +
				"invalid_character 4\n" +
				"invalid_character 0\n" +
				"invalid_padding\n" +
				"invalid_padding\n" +
				"invalid_padding\n" +
				"invalid_padding\n" +
				"invalid_padding\n" +
				"invalid_length\n" +
				"invalid_padding\n" +
				"invalid_character 0\n" +
				"invalid_padding\n",
		);
	});

	describe("Hex", () => {
		run(
			"RFC 4648 base16 vectors, lowercase out, either case in",
			"hex_rfc",
			`
${RFC_INPUTS.map((s) => `Console.write_line("[" + Hex.encode("${s}") + "]")`).join("\n")}
Console.write_line(Hex.encode("\\x00\\x7F\\x80\\xFF"))
show_hex("666F6F626172")
match Hex.decode("00ff0001") {
	case .ok(b) -> Console.write_line("\\{b.length} \\{Hex.encode(b)}")
	case .fail(e) -> Console.write_line("fail")
}
show_hex("666f6F626172")
show_hex("")
show_hex("666")
show_hex("6g")
show_hex("x6")
`,
			"[]\n[66]\n[666f]\n[666f6f]\n[666f6f62]\n[666f6f6261]\n[666f6f626172]\n" +
				"007f80ff\n" +
				"ok foobar\n4 00ff0001\nok foobar\nok \ninvalid_length\ninvalid_character 1\ninvalid_character 0\n",
		);
	});
});

describe("chacha20poly1305", () => {
	const batch = output_batch("chacha20poly1305");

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

	function run(title: string, name: string, body: string, expected: string): void {
		batch.test(title, program(body), name, expected, { raw: true, js: true });
	}

	const RFC_KEY = "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f";
	const RFC_AAD = "50515253c0c1c2c3c4c5c6c7";
	const SUNSCREEN =
		"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";

	describe("ChaCha20Poly1305", () => {
		run(
			"RFC 8439 2.8.2 seal, open, and rejected changes",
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

		run(
			"errors name the bad input",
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

		{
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
			run(
				"block-boundary lengths match Node's chacha20-poly1305",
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
		}
	});

	describe("XChaCha20Poly1305", () => {
		run(
			"draft-irtf-cfrg-xchacha A.3.1 seal and open",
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

describe("crypto", () => {
	// Cryptography and randomness: signatures, hashes, secure and seeded random.

	const batch = output_batch("crypto");

	describe("ecdsa", () => {
		// EcdsaP256 signs and verifies ES256 through the platform's crypto
		// (Security.framework, OpenSSL's libcrypto, node:crypto). The keys are a
		// throwaway pair from `openssl ecparam -genkey -name prime256v1`; the
		// reference signature is OpenSSL's, over "header.payload".
		describe("EcdsaP256", () => {
			batch.test(
				"sign and verify with -----BEGIN EC PRIVATE KEY-----\\nMHcCAQEEIKKbTFnZmondyo+ZyHkyqv5V9DyCC38UGm7WSnRnVU8woAoGCCqGSM49\\nAwEHoUQDQgAE7uC8Vk9AhzVi/QVI0GueOwxtDzqBF2rN54lb+gHVKliGkqGNJGlp\\nh9eSjQ6vfkWvAOCM4HasOSar28bCvf7Zgw==\\n-----END EC PRIVATE KEY-----\\n, PKCS#8 and SPKI PEM keys",
				`import System
import System::Crypto
import System::Text

pub func main = () {
	const sec1 = "-----BEGIN EC PRIVATE KEY-----\\nMHcCAQEEIKKbTFnZmondyo+ZyHkyqv5V9DyCC38UGm7WSnRnVU8woAoGCCqGSM49\\nAwEHoUQDQgAE7uC8Vk9AhzVi/QVI0GueOwxtDzqBF2rN54lb+gHVKliGkqGNJGlp\\nh9eSjQ6vfkWvAOCM4HasOSar28bCvf7Zgw==\\n-----END EC PRIVATE KEY-----\\n"
	const pkcs8 = "-----BEGIN PRIVATE KEY-----\\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgoptMWdmaid3Kj5nI\\neTKq/lX0PIILfxQabtZKdGdVTzChRANCAATu4LxWT0CHNWL9BUjQa547DG0POoEX\\nas3niVv6AdUqWIaSoY0kaWmH15KNDq9+Ra8A4Izgdqw5JqvbxsK9/tmD\\n-----END PRIVATE KEY-----\\n"
	const public_pem = "-----BEGIN PUBLIC KEY-----\\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE7uC8Vk9AhzVi/QVI0GueOwxtDzqB\\nF2rN54lb+gHVKliGkqGNJGlph9eSjQ6vfkWvAOCM4HasOSar28bCvf7Zgw==\\n-----END PUBLIC KEY-----\\n"
	Console.write_line("supported \\{EcdsaP256.is_supported()}")
	match EcdsaP256.sign(sec1, "header.payload") {
		case .ok(sig) -> Console.write_line("sec1 \\{sig.length} \\{EcdsaP256.verify(public_pem, "header.payload", sig)} \\{EcdsaP256.verify(public_pem, "header.payloaX", sig)} \\{EcdsaP256.verify(sec1, "header.payload", sig)}")
		case .fail(e) -> Console.write_line("sec1 failed")
	}
	match EcdsaP256.sign(pkcs8, "header.payload") {
		case .ok(sig) -> Console.write_line("pkcs8 \\{sig.length} \\{EcdsaP256.verify(public_pem, "header.payload", sig)} \\{EcdsaP256.verify(pkcs8, "header.payload", sig)}")
		case .fail(e) -> Console.write_line("pkcs8 failed")
	}
	const reference = Hex.decode("7618e95fbff45b51ca094eaea8a72df380d383758ecbf4fc1ba402b90a7a22f532e096a6f131fda3ef1465c99f5482ed8f0bc3521b09572326b625642c26e8df") !! return
	Console.write_line("openssl \\{EcdsaP256.verify(public_pem, "header.payload", reference)} \\{EcdsaP256.verify(public_pem, "header.payload!", reference)}")
	match EcdsaP256.sign(public_pem, "x") {
		case .ok(sig) -> Console.write_line("signed with a public key")
		case .fail(e) -> Console.write_line("public key \\{e == CryptoError.invalid_key}")
	}
	Console.write_line("malformed \\{EcdsaP256.verify("nope", "x", reference)} \\{EcdsaP256.verify(public_pem, "x", "short")}")
}
`,
				"ecdsa_p256",
				"supported true\nsec1 64 true false true\npkcs8 64 true true\nopenssl true false\npublic key true\nmalformed false false\n",
				{ raw: true, js: true },
			);
		});
	});

	describe("ed25519", () => {
		// System::Crypto::Ed25519 against RFC 8032's test vectors and Node's own
		// Ed25519, on aarch64, C and JS.

		// A Nomen string literal holding these bytes.
		const lit = (hex: string): string => '"' + hex.replace(/../g, (b) => "\\x" + b) + '"';

		function program(helpers: string, body: string): string {
			return `
import System
import System::Crypto
import System::Text

${helpers}

pub func main = () {
${body}
}
`;
		}

		const SHOW = `func show = (string ! CryptoError r) {
	match r {
		case .ok(bytes) -> Console.write_line(Hex.encode(bytes))
		case .fail(e) -> Console.write_line("error")
	}
}`;

		// RFC 8032 7.1 tests 1 and 2, and a 32-byte seed 0..31 over a longer message.
		const SEED1 = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
		const PUB1 = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
		const SIG1 =
			"e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b";
		const SEED2 = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb";
		const PUB2 = "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c";
		const SIG2 =
			"92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00";

		// Node signs the same messages, as a second opinion.
		function node_sign(seed_hex: string, message: Buffer): { pub: string; sig: string } {
			const der = Buffer.concat([
				Buffer.from("302e020100300506032b657004220420", "hex"),
				Buffer.from(seed_hex, "hex"),
			]);
			const key = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
			const spki = crypto.createPublicKey(key).export({ format: "der", type: "spki" }) as Buffer;
			return {
				pub: spki.subarray(12).toString("hex"),
				sig: crypto.sign(null, message, key).toString("hex"),
			};
		}

		describe("Ed25519", () => {
			{
				const seed3 = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex");
				const msg3 = "The quick brown fox jumps over the lazy dog".repeat(3);
				const n3 = node_sign(seed3, Buffer.from(msg3));
				const body = `
show(Ed25519.public_key(${lit(SEED1)}))
show(Ed25519.sign(${lit(SEED1)}, ""))
show(Ed25519.public_key(${lit(SEED2)}))
show(Ed25519.sign(${lit(SEED2)}, "\\x72"))
show(Ed25519.public_key(${lit(seed3)}))
show(Ed25519.sign(${lit(seed3)}, "${msg3}"))
`;
				const expected = `${PUB1}\n${SIG1}\n${PUB2}\n${SIG2}\n` + `${n3.pub}\n${n3.sig}\n`;
				batch.test(
					"RFC 8032 vectors, public keys, and Node's signatures",
					program(SHOW, body),
					"ed25519_vectors",
					expected,
					{ raw: true, js: true, audit: true },
				);
			}

			{
				// S + L: the same signature with S pushed past the group order.
				const L = (1n << 252n) + 27742317777372353535851937790883648493n;
				const s1 = BigInt("0x" + Buffer.from(SIG1.slice(64), "hex").reverse().toString("hex"));
				const big_s = Buffer.from((s1 + L).toString(16).padStart(64, "0"), "hex")
					.reverse()
					.toString("hex");
				const body = `
const pk = ${lit(PUB1)}
const sig = ${lit(SIG1)}
Console.write_line("\\{Ed25519.verify(pk, "", sig)} \\{Ed25519.verify(pk, "x", sig)}")
Console.write_line("\\{Ed25519.verify(${lit(PUB2)}, "", sig)} \\{Ed25519.verify(pk, "", ${lit(SIG1.slice(0, 126) + "0a")})}")
Console.write_line("\\{Ed25519.verify(pk, "", ${lit(SIG1.slice(0, 64) + big_s)})} \\{Ed25519.verify(pk, "", "short")}")
Console.write_line("\\{Ed25519.verify(${lit(PUB2)}, "\\x72", ${lit(SIG2)})} \\{Ed25519.verify("bad key", "", sig)}")
`;
				batch.test(
					"verify accepts good signatures and rejects tampering",
					program("", body),
					"ed25519_verify",
					"true false\nfalse false\nfalse false\ntrue false\n",
					{ raw: true, js: true, audit: true },
				);
			}

			{
				const priv_pem =
					"-----BEGIN PRIVATE KEY-----\\nMC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g\\n-----END PRIVATE KEY-----\\n";
				const pub_pem =
					"-----BEGIN PUBLIC KEY-----\\nMCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\\n-----END PUBLIC KEY-----\\n";
				const body = `
show(Ed25519.sign(${lit(SEED1 + PUB1)}, ""))
show(Ed25519.sign(${lit(SEED1 + PUB2)}, ""))
show(Ed25519.sign("${priv_pem}", ""))
show(Ed25519.public_key("${priv_pem}"))
Console.write_line("\\{Ed25519.verify("${pub_pem}", "", ${lit(SIG1)})} \\{Ed25519.verify("${pub_pem}", "y", ${lit(SIG1)})}")
show(Ed25519.sign("${pub_pem}", ""))
show(Ed25519.sign("short", ""))
`;
				batch.test(
					"64-byte seed-and-public keys and PEM keys",
					program(SHOW, body),
					"ed25519_keys",
					`${SIG1}\nerror\n${SIG1}\n${PUB1}\ntrue false\nerror\nerror\n`,
					{ raw: true, js: true, audit: true },
				);
			}
		});
	});

	describe("sha512", () => {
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
			{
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
				batch.test(
					"FIPS 180-4 vectors and boundary lengths",
					program(body),
					"sha512_vectors",
					expected,
					{ raw: true, js: true },
				);
			}

			{
				const msg = "The quick brown fox jumps over the lazy dog. ".repeat(7);
				batch.test(
					"chunked updates match the one-shot digest, and finish resets",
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
					{ raw: true, js: true, audit: true },
				);
			}
		});
	});

	describe("secure_random", () => {
		// System::Crypto::SecureRandom on aarch64, C and JS. The bytes differ on
		// every run, so the program prints only facts about them.

		describe("SecureRandom.bytes", () => {
			batch.test(
				"returns n bytes that differ between calls",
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
				{ raw: true, js: true },
			);
		});
	});

	describe("random", () => {
		// Random — the splitmix64 generator in core/System/Random.nm. The raw
		// sequence is fully determined by the seed, so the expected values are
		// computed here (BigInt splitmix64) and asserted exactly, on both backends.

		const M64 = (1n << 64n) - 1n;
		const GOLDEN = 0x9e3779b97f4a7c15n;
		const C1 = 0xbf58476d1ce4e5b9n;
		const C2 = 0x94d049bb133111ebn;

		/** One splitmix64 step: returns the new state and the emitted value. */
		function next(state: bigint): [bigint, bigint] {
			const s = (state + GOLDEN) & M64;
			let z = s;
			z = ((z ^ (z >> 30n)) * C1) & M64;
			z = ((z ^ (z >> 27n)) * C2) & M64;
			return [s, (z ^ (z >> 31n)) & M64];
		}

		function seq(seed: bigint, count: number): bigint[] {
			const out: bigint[] = [];
			let s = seed;
			for (let i = 0; i < count; i++) {
				const [ns, v] = next(s);
				s = ns;
				out.push(v);
			}
			return out;
		}

		describe("Random (splitmix64)", () => {
			{
				const expected = seq(42n, 4);
				const input = `
var Random rng = Random(42)
Console.write("\\{rng.next()}")
Console.write(",")
Console.write("\\{rng.next()}")
Console.write(",")
Console.write("\\{rng.next()}")
Console.write(",")
Console.write("\\{rng.next()}")
`;
				const expected_text = expected.join(",");
				batch.test(
					"next() matches the splitmix64 reference sequence",
					input,
					"random_next",
					expected_text,
				);
			}

			{
				const values = seq(7n, 8);
				const bound = 100n;
				const expected = values.map((v) => (v % bound).toString()).join(",");
				const input = `
var Random rng = Random(7)
var uint64 i = 0
while i < 8 {
	if i > 0 {
		Console.write(",")
	}
	Console.write("\\{rng.below(100)}")
	i += 1
}
`;
				batch.test(
					"below() stays in [0, bound) and matches next() % bound",
					input,
					"random_below",
					expected,
				);
			}

			{
				const values = seq(9n, 6);
				const lo = 1000n;
				const hi = 10000n;
				const expected = values.map((v) => (lo + (v % (hi - lo + 1n))).toString()).join(",");
				const input = `
var Random rng = Random(9)
var uint64 i = 0
while i < 6 {
	if i > 0 {
		Console.write(",")
	}
	Console.write("\\{rng.range(1000, 10000)}")
	i += 1
}
`;
				batch.test("range() stays in [lo, hi] inclusive", input, "random_range", expected);
			}
		});
	});
});

describe("scrypt", () => {
	const batch = output_batch("scrypt");

	// System::Crypto::Scrypt and Pbkdf2HmacSha256 against the RFC 7914 vectors,
	// run on aarch64, C and JS (the 16 MiB vector natively only: JS integers
	// are bigints, too slow for it). Other parameters are cross-checked
	// against Node's own scrypt and pbkdf2.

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

	function run(title: string, name: string, body: string, expected: string, js = true): void {
		batch.test(title, program(body), name, expected, { raw: true, js });
	}

	describe("Pbkdf2HmacSha256", () => {
		run(
			"RFC 7914 section 11 vectors",
			"pbkdf2_sha256_rfc7914",
			`
Console.write_line(Hex.encode(Pbkdf2HmacSha256.derive("passwd", "salt", 1, 64) !! ""))
Console.write_line(Hex.encode(Pbkdf2HmacSha256.derive("Password", "NaCl", 80000, 64) !! ""))
`,
			"55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783\n" +
				"4ddcd8f60b98be21830cee5ef22701f9641a4418d04c0414aeff08876b34ab56a1d425a1225833549adb841b51c9b3176a272bdebba1d078478f62b397f33c8d\n",
			false,
		);

		{
			const lengths = [1, 31, 32, 33, 100];
			const expected = lengths
				.map((n) => crypto.pbkdf2Sync("pw", "NaCl", 3, n, "sha256").toString("hex"))
				.join("\n");
			run(
				"lengths across blocks match Node's pbkdf2",
				"pbkdf2_sha256_lengths",
				`
for n of [${lengths.join(", ")}] {
	Console.write_line(Hex.encode(Pbkdf2HmacSha256.derive("pw", "NaCl", 3, n) !! ""))
}
Console.write_line(Pbkdf2HmacSha256.derive("pw", "NaCl", 0, 32) !! "rejected")
Console.write_line(Pbkdf2HmacSha256.derive("pw", "NaCl", 1, 0) !! "rejected")
`,
				expected + "\nrejected\nrejected\n",
			);
		}
	});

	describe("Scrypt", () => {
		run(
			"RFC 7914 section 12 vectors 1 and 2",
			"scrypt_rfc7914_small",
			`
Console.write_line(Hex.encode(Scrypt.derive("", "", 16, 1, 1, 64) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("password", "NaCl", 1024, 8, 16, 64) !! ""))
`,
			"77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906\n" +
				"fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640\n",
			false,
		);

		run(
			"RFC 7914 section 12 vector 3 (16 MiB)",
			"scrypt_rfc7914_16mib",
			`
Console.write_line(Hex.encode(Scrypt.derive("pleaseletmein", "SodiumChloride", 16384, 8, 1, 64) !! ""))
`,
			"7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2d5432955613f0fcf62d49705242a9af9e61e85dc0d651e40dfcf017b45575887\n",
			false,
		);

		{
			const cases: [number, number, number, number][] = [
				[2, 1, 1, 16],
				[16, 1, 1, 64],
				[32, 2, 3, 33],
				[64, 3, 2, 100],
			];
			const expected = cases
				.map(([n, r, p, len]) =>
					crypto.scryptSync("secret", "pepper", len, { N: n, r, p }).toString("hex"),
				)
				.join("\n");
			run(
				"small parameters match Node's scrypt on every backend",
				"scrypt_small_params",
				`
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 2, 1, 1, 16) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 16, 1, 1, 64) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 32, 2, 3, 33) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 64, 3, 2, 100) !! ""))
`,
				expected + "\n",
			);
		}

		run(
			"out-of-range parameters fail with invalid_argument",
			"scrypt_bad_params",
			`
func bad = (string ! CryptoError r, out string) {
	return match r {
		case .ok(s) -> "ok"
		case .fail(e) -> match e {
			case .invalid_argument -> "invalid_argument"
			case _ -> "other"
		}
	}
}
Console.write_line(bad(Scrypt.derive("pw", "s", 1, 1, 1, 32)))
Console.write_line(bad(Scrypt.derive("pw", "s", 24, 1, 1, 32)))
Console.write_line(bad(Scrypt.derive("pw", "s", 16, 0, 1, 32)))
Console.write_line(bad(Scrypt.derive("pw", "s", 16, 1, 0, 32)))
Console.write_line(bad(Scrypt.derive("pw", "s", 16, 1, 1, 0)))
Console.write_line(bad(Scrypt.derive("pw", "s", 0x100000000, 8, 1, 32)))
`,
			"invalid_argument\n".repeat(6),
		);
	});
});

describe("sha256", () => {
	const batch = output_batch("sha256");

	// System::Crypto::Sha256 and HmacSha256 against published vectors (FIPS 180-4 /
	// NIST CSRC examples, RFC 4231), run on aarch64, C and JS. Boundary
	// lengths are cross-checked against Node's own SHA-256.

	function program(body: string, helpers = ""): string {
		return `
import System
import System::Crypto
import System::Text
${helpers}
pub func main = () {
${body}
}
`;
	}

	function run(title: string, name: string, body: string, expected: string, helpers = ""): void {
		batch.test(title, program(body, helpers), name, expected, { raw: true, js: true });
	}

	const sha = (data: string | Buffer): string =>
		crypto.createHash("sha256").update(data).digest("hex");

	describe("Sha256 published vectors", () => {
		run(
			"empty, one-block and two-block messages (FIPS 180-4)",
			"sha256_fips_vectors",
			`
Console.write_line(Hex.encode(Sha256.hash("")))
Console.write_line(Hex.encode(Sha256.hash("abc")))
Console.write_line(Hex.encode(Sha256.hash("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")))
Console.write_line(Hex.encode(Sha256.hash("abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu")))
`,
			"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n" +
				"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n" +
				"248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1\n" +
				"cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1\n",
		);

		run(
			"one million 'a' (FIPS 180-4 long message)",
			"sha256_million_a",
			`
const data = "a" * 1000000
Console.write_line(Hex.encode(Sha256.hash(data)))
`,
			"cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0\n",
		);
	});

	describe("Sha256 incremental", () => {
		{
			const msg =
				"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
			run(
				"chunked updates match the one-shot digest, and finish resets",
				"sha256_incremental",
				`
const msg = "${msg}"
const expected = Hex.encode(Sha256.hash(msg))
var sizes = [1, 3, 7, 63, 64, 65, 200]
var hasher = Sha256()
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
hasher.update("ab")
hasher.update("")
hasher.update("c")
Console.write_line(Hex.encode(hasher.finish()))
`,
				"true true true true true true true ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\n",
			);
		}

		{
			const lengths = [55, 56, 57, 63, 64, 65, 119, 120, 128];
			const expected = lengths.map((n) => sha("a".repeat(n))).join("\n") + "\n";
			run(
				"padding boundary lengths match Node's SHA-256",
				"sha256_boundaries",
				`
const lengths = [${lengths.join(", ")}]
for n of lengths {
	Console.write_line(Hex.encode(Sha256.hash("a" * n)))
}
`,
				expected,
			);
		}

		{
			const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
			run(
				"every byte value hashes as binary data",
				"sha256_all_bytes",
				`
var sb = StringBuilder()
for i of 0 .. 256 {
	sb.append_char(i as char)
}
const data = sb.to_string()
Console.write_line(Hex.encode(Sha256.hash(data)))
`,
				sha(bytes) + "\n",
			);
		}
	});

	// RFC 4231 section 4 test cases. Keys and data are built with string
	// repetition or byte loops, so the same bytes reach every backend.

	describe("HmacSha256 (RFC 4231)", () => {
		run(
			"test cases 1-4",
			"hmac_rfc4231_basic",
			`
Console.write_line(Hex.encode(HmacSha256.sign("\\x0b" * 20, "Hi There")))
Console.write_line(Hex.encode(HmacSha256.sign("Jefe", "what do ya want for nothing?")))
Console.write_line(Hex.encode(HmacSha256.sign("\\xaa" * 20, "\\xdd" * 50)))
var kb = StringBuilder()
for i of 1 .. 26 {
	kb.append_char(i as char)
}
const key4 = kb.to_string()
Console.write_line(Hex.encode(HmacSha256.sign(key4, "\\xcd" * 50)))
`,
			"b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7\n" +
				"5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843\n" +
				"773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe\n" +
				"82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b\n",
		);

		run(
			"test case 5 (truncated to 128 bits)",
			"hmac_rfc4231_truncated",
			`
const tag = Hex.encode(HmacSha256.sign("\\x0c" * 20, "Test With Truncation"))
Console.write_line(tag.substring(0, 32))
`,
			"a3b6167473100ee06e0c796c2955552b\n",
		);

		run(
			"test cases 6-7 (key longer than the block)",
			"hmac_rfc4231_long_key",
			`
const key = "\\xaa" * 131
Console.write_line(Hex.encode(HmacSha256.sign(key, "Test Using Larger Than Block-Size Key - Hash Key First")))
Console.write_line(Hex.encode(HmacSha256.sign(key, "This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.")))
`,
			"60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54\n" +
				"9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2\n",
		);

		{
			const hmac = (key: Buffer | string, msg: string): Buffer =>
				crypto.createHmac("sha256", key).update(msg).digest();
			let key: Buffer = hmac("AWS4wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830");
			for (const part of ["us-east-1", "iam", "aws4_request"]) key = hmac(key, part);
			const nul_key = hmac(Buffer.from([0, 0, 0, 107]), "msg").toString("hex");
			run(
				"raw digests chain as keys (SigV4 signing-key derivation)",
				"hmac_chained_keys",
				`
const k_date = HmacSha256.sign("AWS4wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830")
const k_region = HmacSha256.sign(k_date, "us-east-1")
const k_service = HmacSha256.sign(k_region, "iam")
const k_signing = HmacSha256.sign(k_service, "aws4_request")
Console.write_line(Hex.encode(k_signing))
Console.write_line(Hex.encode(HmacSha256.sign("\\x00\\x00\\x00k", "msg")))
`,
				`${key.toString("hex")}\n${nul_key}\n`,
			);
		}

		run(
			"incremental updates match, and finish re-arms the same key",
			"hmac_incremental",
			`
var mac = HmacSha256("Jefe")
mac.update("what do ya ")
mac.update("want for nothing?")
Console.write_line(Hex.encode(mac.finish()))
mac.update("what do ya want for nothing?")
Console.write_line(Hex.encode(mac.finish()))
`,
			"5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843\n" +
				"5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843\n",
		);

		run(
			"verify accepts the tag and rejects any change to it",
			"hmac_verify",
			`
const tag = HmacSha256.sign("Jefe", "what do ya want for nothing?")
Console.write_line("\\{HmacSha256.verify("Jefe", "what do ya want for nothing?", tag)}")
Console.write_line("\\{HmacSha256.verify("Jefe", "what do ya want for nothing!", tag)}")
Console.write_line("\\{HmacSha256.verify("Jeff", "what do ya want for nothing?", tag)}")
var last = StringBuilder()
var short = StringBuilder()
for i of 0 .. 32 {
	const code = tag.char_code_at_or(i, 0)
	if i == 31 {
		last.append_char((code ^ 1) as char)
	}
	if i < 31 {
		last.append_char(code as char)
	}
	if i < 16 {
		short.append_char(code as char)
	}
}
Console.write_line("\\{HmacSha256.verify("Jefe", "what do ya want for nothing?", last.to_string())}")
Console.write_line("\\{HmacSha256.verify("Jefe", "what do ya want for nothing?", short.to_string())}")
Console.write_line("\\{HmacSha256.verify("Jefe", "what do ya want for nothing?", "")}")
var mac = HmacSha256("Jefe")
mac.update("what do ya ")
mac.update("want for nothing?")
Console.write_line("\\{mac.finish_verify(tag)}")
mac.update("what do ya want for nothing?")
Console.write_line("\\{mac.finish_verify(tag)}")
`,
			"true\nfalse\nfalse\nfalse\nfalse\nfalse\ntrue\ntrue\n",
		);
	});
});
