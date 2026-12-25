# Uuid

## `struct Uuid: Equatable, Hashable, Stringable`

A UUID (RFC 9562): a 128-bit identifier that needs nobody to hand it out.

```
const id = Uuid.v4()                         // random
const row = Uuid.v7()                        // random too, but sorts by when it was made
Console.write_line("\{id}")                  // 0b8f3c2e-5a1d-4e0b-9c77-3f2d1a6b8e90
const same = Uuid.parse_or_null("\{id}") == id
```

The random bits come from `Crypto::SecureRandom`, so nobody can guess the next one. A `v7`
shows when it was made to anyone who sees it. Two compare as their text does.

**Members:**

- `func #init = (ref self)` — The nil UUID, all zeros.
- `func v4 = (out Uuid)` — A new random UUID (version 4).
- `func v7 = (out Uuid)` — A new UUID that starts with the time (version 7), so ones made later sort later. That suits database keys. Two made in the same tick of the clock (a microsecond on macOS, a millisecond in JavaScript) are in no particular order.
- `func parse_or_null = (string text, out Uuid?)` — Read a UUID written as 32 hex digits in groups of 8, 4, 4, 4 and 12 with `-` between them, in capitals or not. Null for anything else. Any version is accepted.
- `func from_bytes_or_null = (string bytes, out Uuid?)` — The UUID with these 16 bytes, or null when there aren't 16.
- `func to_bytes = (self, mv out string)` — Its 16 bytes.
- `func to_string = (self, mv out string)` — It in the usual form, in lower case: `0b8f3c2e-5a1d-4e0b-9c77-3f2d1a6b8e90`.
- `func version = (self, out int)` — How it was made: 4 for random, 7 for time and random. 0 for the nil UUID.
- `func is_nil = (self, out bool)` — Whether it is the nil UUID, all zeros.
- `func #op_cmp = (self, Uuid other, out int)` — Negative when it comes before `other`, 0 when they are equal, positive when after.
