---
nomen-lang: minor
nomen: minor
---

Feat: declare length effects in `out` contracts (`out: self.length += 1`) to keep callers' bounds

BREAKING: a function that changes a readonly field of `ref self` or a `ref` parameter must declare it (`out: self.count += 1`)
