# CompressionError

## `error CompressionError`

Why compressed data couldn't be read.

`invalid`: it isn't in this format, or it is damaged.
`truncated`: it ends too soon.
`bad_checksum`: it was read to the end, but what came out isn't what went in.
`too_large`: more came out than the `limit` the call gave.

**Members:**

- `case invalid`
- `case truncated`
- `case bad_checksum`
- `case too_large`
