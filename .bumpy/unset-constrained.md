---
nomen-lang: minor
nomen: minor
---

Fix: no value is left unset: not a result, a struct made field by field, or a field in `#init`
BREAKING: a function with a result must return on every path
BREAKING: make a struct with its constructor, not `var P p` and then one field at a time
