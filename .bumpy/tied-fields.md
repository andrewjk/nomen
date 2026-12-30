---
nomen-lang: minor
nomen: minor
---

Fix: writing a field checks the constraints of the fields that name it (`hi: hi >= lo`)
BREAKING: `r.lo = n` needs a guard; keep each write valid, or replace the value: `r = Range(a, b)`
BREAKING: a trait must declare the same constraint to expose a `var` field that it names
