---
nomen-lang: minor
nomen: minor
---

Feat: pass structs with `view` fields to functions, and return ones that borrow from arguments
BREAKING: a method can't store a `view` it was passed in `self`; set the field at the call site
