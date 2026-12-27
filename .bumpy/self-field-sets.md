---
nomen-lang: minor
nomen: minor
---

Feat: only `ref self` can declare the fields it may replace, and `nomen format` removes other sets
BREAKING: a `ref` parameter can't have a field set; make the function a method to keep borrows alive
