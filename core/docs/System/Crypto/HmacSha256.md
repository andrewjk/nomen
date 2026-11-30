# HmacSha256

## `struct HmacSha256`

HMAC-SHA256 message authentication — one-shot `sign`/`verify`, or incremental `update`/`finish`

    const tag = HmacSha256.sign("key", "The quick brown fox jumps over the lazy dog")
    Console.write(Hex.encode(tag))   // "f7bc83f4…b9d8"
    if HmacSha256.verify("key", "The quick brown fox jumps over the lazy dog", tag) {
        Console.write("authentic")
    }

    var mac = HmacSha256("key")
    mac.update("The quick brown fox ")
    mac.update("jumps over the lazy dog")
    const same = mac.finish()

Keys and tags are raw bytes in a `string`. Keys longer than the 64-byte
block are hashed first, as the standard requires. `finish` returns the
32-byte tag and re-arms the instance for another message under the same
key.

Check a received tag with `verify` (or `finish_verify`), never `==`:
`==` stops at the first differing byte, so its timing tells an attacker
how much of a forged tag is right. `verify` compares every byte.

**Members:**

- `update(view string data)`
- `finish() -> string`
- `finish_verify(view string tag) -> bool`
- `sign(view string key, view string message) -> string`
- `verify(view string key, view string message, view string tag) -> bool`
