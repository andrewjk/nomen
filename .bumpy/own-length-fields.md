---
nomen-lang: minor
nomen: minor
---

Feat: a field's constraint is known wherever it is read, so `var int pos: pos >= 0` proves an index
BREAKING: your own `length`, `count`, `cap` or `size` may be negative: declare it with `>= 0`
