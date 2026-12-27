---
nomen-lang: minor
nomen: minor
---

Fix: check constrained fields in generic constructors, `#init` and `json_decode_into`
Feat: add `field.accepts(obj, value)` to `#for` over fields
BREAKING: `#init` has to assign a constrained field on every path, before it is read
