---
nomen-lang: minor
nomen: minor
---

Fix: assigning to a plain loop item is an error for strings and structs too, as it was for ints
BREAKING: `for x of xs { x = … }` no longer replaces a string or struct element; write `for ref x of xs`
