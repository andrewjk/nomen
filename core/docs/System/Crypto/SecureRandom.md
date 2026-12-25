# SecureRandom

## `struct SecureRandom`

Cryptographically secure random bytes from the operating system — for keys, salts and nonces

    const key = SecureRandom.bytes(32)
    const nonce = SecureRandom.bytes(24)
    Console.write(Hex.encode(SecureRandom.bytes(16)))

The bytes come from the platform's secure source: `arc4random_buf` on
macOS, `getentropy` (over `getrandom`) on Linux and `crypto.getRandomValues` on JS. Use this,
not `Random`, for anything an attacker must not guess: `Random` is a fast
generator whose output can be predicted from a little of it.

There is no fallback: if the platform source fails (or the target has
none), `bytes` panics rather than return guessable bytes.

**Members:**

- `func bytes = (int n, mv out string)`
