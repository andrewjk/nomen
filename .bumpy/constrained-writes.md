---
nomen-lang: minor
nomen: minor
---

Fix: check constrained fields in generic constructors, `#init` and `json_decode_into`
Feat: add `field.accepts(obj, value)`, `.is_constrained` and `.copy(obj)` to `#for` over fields
BREAKING: `#init` has to assign a field with no default on every path, before it is read
