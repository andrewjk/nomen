---
nomen-lang: minor
nomen: minor
---

Fix: a struct's own `length`, `count`, `cap` or `size` may be negative, so it needs a guard
BREAKING: guard an index read from such a field with `>= 0`; library containers don't need it
