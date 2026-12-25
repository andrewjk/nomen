# Deflate

## `struct Deflate`

Bare DEFLATE data (RFC 1951), as in a ZIP file: `Gzip` and `Zlib` without the header and
the check that it came through whole.

```
const packed = Deflate.compress(text)
const again = Deflate.decompress(packed) !! ""
```

**Members:**

- `func compress = (string data, mv out string)` — `data` as DEFLATE data.
- `func decompress = (string data, int limit = 0, out string ! CompressionError)` — What DEFLATE `data` holds. Fails with `.too_large` when more than `limit` bytes come out; 0 is no limit.
