---
nomen-lang: minor
nomen: minor
---

!Fix: signed values no longer convert to unsigned implicitly; shift counts take any integer type

BREAKING: a signed value needs `as` to become unsigned (`total + count as uint64`), comparisons included; literals and all-literal constants that fit still convert
