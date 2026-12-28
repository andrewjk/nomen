---
nomen-lang: minor
nomen: minor
---

Fix: constraints on variables, fields and `ref` parameters are proved at every write
BREAKING: guard unknown values, match constraints across `ref`; no `%`, calls or `null` in them
BREAKING: a trait has to declare the constraints its types put on its `var` fields
BREAKING: a method can't be called on a field if it may break the field's constraint: use a copy
