# ChaCha20Poly1305

## `struct ChaCha20Poly1305`

ChaCha20-Poly1305 authenticated encryption (RFC 8439) — `seal` encrypts and tags, `open` checks and decrypts

    const key = SecureRandom.bytes(32)
    const nonce = SecureRandom.bytes(12)
    const sealed = ChaCha20Poly1305.seal(key, nonce, "attack at dawn") !! ""
    match ChaCha20Poly1305.open(key, nonce, sealed) {
    	case .ok(plain) -> Console.write(plain)          // "attack at dawn"
    	case .fail(e) -> Console.write("tampered")
    }

The key is 32 bytes and the nonce 12. `seal` returns the ciphertext (as
long as the plaintext) followed by a 16-byte tag. `aad` is extra data
that is authenticated but not encrypted (a header, a file name); `open`
must be given the same `aad`.

`open` fails with `.not_authentic` if the key, nonce or `aad` is wrong or
the sealed message was changed, and then returns no plaintext at all.

Never seal two messages with the same key and nonce: that reveals both.
A 12-byte nonce is too short to pick at random for many messages under
one key; use a counter, or `XChaCha20Poly1305`, whose 24-byte nonces are
safe to pick at random.

**Members:**

- `func seal = (view string key, view string nonce, view string plaintext, view string aad = "", out string ! CryptoError)`
- `func open = (view string key, view string nonce, view string sealed, view string aad = "", out string ! CryptoError)`

## `struct XChaCha20Poly1305`

XChaCha20-Poly1305 authenticated encryption — ChaCha20-Poly1305 with a 24-byte nonce that is safe to pick at random

    const key = SecureRandom.bytes(32)
    const nonce = SecureRandom.bytes(24)
    const sealed = XChaCha20Poly1305.seal(key, nonce, secret) !! ""
    const plain = XChaCha20Poly1305.open(key, nonce, sealed) !! ""

Works as `ChaCha20Poly1305` (32-byte key, 16-byte tag after the
ciphertext, `.not_authentic` from `open` for anything changed), but the
nonce is 24 bytes: random nonces won't repeat in practice however many
messages share a key. Store the nonce beside the sealed message; it
needn't be secret.

**Members:**

- `func seal = (view string key, view string nonce, view string plaintext, view string aad = "", out string ! CryptoError)`
- `func open = (view string key, view string nonce, view string sealed, view string aad = "", out string ! CryptoError)`
