---
nomen-lang: minor
nomen: minor
---

Fix: a `mv enum` can't be used after `f(mv p)`
BREAKING: pass `p.copy()` to keep using the enum after the call
