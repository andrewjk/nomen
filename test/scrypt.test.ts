import crypto from "node:crypto";

import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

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

async function run(name: string, body: string, expected: string, js = true): Promise<void> {
	await build_and_check_output(program(body), name, expected, true, { js });
}

describe("Pbkdf2HmacSha256", () => {
	test("RFC 7914 section 11 vectors", async () => {
		await run(
			"pbkdf2_sha256_rfc7914",
			`
Console.write_line(Hex.encode(Pbkdf2HmacSha256.derive("passwd", "salt", 1, 64) !! ""))
Console.write_line(Hex.encode(Pbkdf2HmacSha256.derive("Password", "NaCl", 80000, 64) !! ""))
`,
			"55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783\n" +
				"4ddcd8f60b98be21830cee5ef22701f9641a4418d04c0414aeff08876b34ab56a1d425a1225833549adb841b51c9b3176a272bdebba1d078478f62b397f33c8d\n",
			false,
		);
	});

	test("lengths across blocks match Node's pbkdf2", async () => {
		const lengths = [1, 31, 32, 33, 100];
		const expected = lengths
			.map((n) => crypto.pbkdf2Sync("pw", "NaCl", 3, n, "sha256").toString("hex"))
			.join("\n");
		await run(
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
	});
});

describe("Scrypt", () => {
	test("RFC 7914 section 12 vectors 1 and 2", async () => {
		await run(
			"scrypt_rfc7914_small",
			`
Console.write_line(Hex.encode(Scrypt.derive("", "", 16, 1, 1, 64) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("password", "NaCl", 1024, 8, 16, 64) !! ""))
`,
			"77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906\n" +
				"fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640\n",
			false,
		);
	});

	test("RFC 7914 section 12 vector 3 (16 MiB)", async () => {
		await run(
			"scrypt_rfc7914_16mib",
			`
Console.write_line(Hex.encode(Scrypt.derive("pleaseletmein", "SodiumChloride", 16384, 8, 1, 64) !! ""))
`,
			"7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2d5432955613f0fcf62d49705242a9af9e61e85dc0d651e40dfcf017b45575887\n",
			false,
		);
	});

	test("small parameters match Node's scrypt on every backend", async () => {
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
		await run(
			"scrypt_small_params",
			`
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 2, 1, 1, 16) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 16, 1, 1, 64) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 32, 2, 3, 33) !! ""))
Console.write_line(Hex.encode(Scrypt.derive("secret", "pepper", 64, 3, 2, 100) !! ""))
`,
			expected + "\n",
		);
	});

	test("out-of-range parameters fail with invalid_argument", async () => {
		await run(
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
