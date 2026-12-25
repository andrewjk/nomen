# CryptoError

## `error CryptoError`

Why a System::Crypto operation failed.

`invalid_key` — the key isn't a key of the kind the call needs (or its PEM,
DER, length or curve is wrong).
`unsupported` — this target has no platform crypto to call (the browser
JS target, or Linux without OpenSSL's libcrypto).
`failed` — the platform crypto library refused the operation.
`invalid_argument` — another input is malformed: a nonce of the wrong
length, or key-derivation parameters out of range.
`not_authentic` — a sealed message failed its check: the key, nonce or
associated data is wrong, or the message was changed.

**Members:**

- `case invalid_key`
- `case unsupported`
- `case failed`
- `case invalid_argument`
- `case not_authentic`
