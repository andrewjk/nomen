# Zlib

## `struct Zlib`

The zlib format (RFC 1950): what PNG, PDF, git and `Content-Encoding: deflate` use.

```
const packed = Zlib.compress(text)
const again = Zlib.decompress(packed) !! ""
```

**Members:**

- `func compress = (string data, mv out string)` — `data` in the zlib format.
- `func decompress = (string data, int limit = 0, out string ! CompressionError)` — What zlib `data` holds. Fails with `.too_large` when more than `limit` bytes come out; 0 is no limit.
