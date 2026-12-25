# EcdsaP256

## `struct EcdsaP256`

ECDSA P-256 / SHA-256 signatures (JWS `ES256`) — `sign` with a PEM private key, `verify` with a PEM public key

    const pem = "-----BEGIN EC PRIVATE KEY-----\n…\n-----END EC PRIVATE KEY-----\n"
    const input = "\{header}.\{payload}"
    match EcdsaP256.sign(pem, input) {
    	case .ok(signature) -> Console.write(input + "." + Base64.encode_url(signature))
    	case .fail(e) -> Console.write("can't sign")
    }
    if EcdsaP256.verify(public_pem, input, signature) {
    	Console.write("authentic")
    }

Private keys are PEM, either SEC1 (`BEGIN EC PRIVATE KEY`, what
`openssl ecparam -genkey` and Coinbase's API keys use) or unencrypted
PKCS#8 (`BEGIN PRIVATE KEY`), and must carry their public key (both
tools write it). Public keys are PEM SubjectPublicKeyInfo
(`BEGIN PUBLIC KEY`); `verify` also accepts a private key, checking with
its public half. Messages and signatures are bytes in a `string`.

ECDSA signatures are randomized: signing the same message twice gives
different signatures, each of which verifies.

**Members:**

- `func sign = (view string private_key_pem, view string message, out string ! CryptoError)`
- `func verify = (view string public_key_pem, view string message, view string signature, out bool)`
- `func is_supported = (out bool)`
