import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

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
