# Gzip

## `struct Gzip`

The gzip format (RFC 1952): `.gz` files, and `Content-Encoding: gzip` on the web.

```
const packed = Gzip.compress(text)
var _ = File.write_all("notes.txt.gz", packed)
const again = Gzip.decompress(packed) !! ""
const small = Gzip.decompress(upload, limit = 10000000)   // .too_large past 10 MB
```

A few bytes can hold gigabytes, so give `limit` when the data comes from someone else.

**Members:**

- `func compress = (string data, mv out string)` — `data` in the gzip format.
- `func decompress = (string data, int limit = 0, out string ! CompressionError)` — What gzip `data` holds. Several gzip files one after another are read as one. Fails with `.too_large` when more than `limit` bytes come out; 0 is no limit.
