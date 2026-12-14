// Cryptography and randomness: signatures, hashes, secure and seeded random.

import crypto from "node:crypto";

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";

describe("ecdsa", () => {
	// EcdsaP256 signs and verifies ES256 through the platform's crypto
	// (Security.framework, OpenSSL's libcrypto, node:crypto). The keys are a
	// throwaway pair from `openssl ecparam -genkey -name prime256v1`; the
	// reference signature is OpenSSL's, over "header.payload".
	describe("EcdsaP256", () => {
		test("sign and verify with -----BEGIN EC PRIVATE KEY-----\\nMHcCAQEEIKKbTFnZmondyo+ZyHkyqv5V9DyCC38UGm7WSnRnVU8woAoGCCqGSM49\\nAwEHoUQDQgAE7uC8Vk9AhzVi/QVI0GueOwxtDzqBF2rN54lb+gHVKliGkqGNJGlp\\nh9eSjQ6vfkWvAOCM4HasOSar28bCvf7Zgw==\\n-----END EC PRIVATE KEY-----\\n, PKCS#8 and SPKI PEM keys", async () => {
			const input = `import System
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
`;
			await build_and_check_output(
				input,
				"ecdsa_p256",
				"supported true\nsec1 64 true false true\npkcs8 64 true true\nopenssl true false\npublic key true\nmalformed false false\n",
				true,
				{ audit: true, js: true },
			);
		});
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
		test("RFC 8032 vectors, public keys, and Node's signatures", async () => {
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
			await build_and_check_output(program(SHOW, body), "ed25519_vectors", expected, true, {
				js: true,
				audit: true,
			});
		});

		test("verify accepts good signatures and rejects tampering", async () => {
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
			await build_and_check_output(
				program("", body),
				"ed25519_verify",
				"true false\nfalse false\nfalse false\ntrue false\n",
				true,
				{ js: true, audit: true },
			);
		});

		test("64-byte seed-and-public keys and PEM keys", async () => {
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
			await build_and_check_output(
				program(SHOW, body),
				"ed25519_keys",
				`${SIG1}\nerror\n${SIG1}\n${PUB1}\ntrue false\nerror\nerror\n`,
				true,
				{ js: true, audit: true },
			);
		});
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
});

describe("secure_random", () => {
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
		test("next() matches the splitmix64 reference sequence", async () => {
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
			await build_and_check_output(input, "random_next", expected_text);
		});

		test("below() stays in [0, bound) and matches next() % bound", async () => {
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
			await build_and_check_output(input, "random_below", expected);
		});

		test("range() stays in [lo, hi] inclusive", async () => {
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
			await build_and_check_output(input, "random_range", expected);
		});
	});
});
