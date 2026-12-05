import crypto from "node:crypto";

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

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
