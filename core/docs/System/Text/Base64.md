# Base64

## `struct Base64`

Base64 encoding of bytes (RFC 4648) — standard (`encode`/`decode`) and URL-safe (`encode_url`/`decode_url`) alphabets

    Console.write(Base64.encode("foobar"))       // "Zm9vYmFy"
    Console.write(Base64.encode_url("\xFB\xFF"))  // "-_8" (no padding)
    match Base64.decode("Zm9vYg==") {
    	case .ok(bytes) -> Console.write(bytes)    // "foob"
    	case .fail(e) -> Console.write("bad base64")
    }

`encode` always pads to a multiple of four characters with `=`;
`decode` requires that padding. `encode_url` omits padding (the usual
form in URLs, JWTs and cookies); `decode_url` accepts input with or
without it.

**Members:**

- `func encode = (view string data, mv out string)`
- `func encode_url = (view string data, mv out string)`
- `func decode = (view string text, out string ! Base64Error)`
- `func decode_url = (view string text, out string ! Base64Error)`
