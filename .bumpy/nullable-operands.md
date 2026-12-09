---
nomen-lang: minor
nomen: minor
---

!Fix: operators need a value: a nullable call or `?.` chain must be coalesced first

BREAKING: `find(k) + 1`, `a?.n > 1`, `-a?.n` and `!a?.ok` are errors: write `(find(k) ?? 0) + 1`; `==`/`!=` still work
