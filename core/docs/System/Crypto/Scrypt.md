# Scrypt

## `struct Pbkdf2HmacSha256`

PBKDF2 with HMAC-SHA256 (RFC 8018) — derive a key from a password by iterating HMAC

    const key = Pbkdf2HmacSha256.derive(password, salt, 600000, 32) !! ""

Returns `length` raw bytes. More iterations make each guess slower for an
attacker, but PBKDF2 needs no memory, so it is cheap to run on GPUs; for
passwords prefer `Scrypt`. Use PBKDF2 when a format calls for it.

**Members:**

- `func derive = (view string password, view string salt, int iterations, int length, out string ! CryptoError)`

## `struct Scrypt`

The scrypt password-based key derivation function (RFC 7914) — slow and memory-hard, for keys from passwords

    const salt = SecureRandom.bytes(16)
    // 64 MiB (128 * r * n bytes) and about a second on a laptop.
    const key = Scrypt.derive(password, salt, 65536, 8, 1, 32) !! ""

Returns `length` raw bytes. `n` (a power of two, at least 2) sets the
memory and time, `r` the block size (8 is usual), and `p` how many
times the work is repeated. Raise `n` as far as the slowest machine
that must derive the key allows. Store the salt and the parameters
beside whatever the key protects: they needn't be secret, and the same
password, salt and parameters always give the same key.

Fails with `.invalid_argument` for parameters out of range, or when
`128 * r * n` is over 4 GiB.

**Members:**

- `func derive = (view string password, view string salt, int n, int r, int p, int length, out string ! CryptoError)`
