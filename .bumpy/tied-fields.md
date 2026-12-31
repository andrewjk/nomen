---
nomen-lang: patch
nomen: patch
---

Fix: writing a field checks the constraints of the fields that name it (`hi: hi >= lo`)
BREAKING: `r.lo = n` needs a guard; keep each write valid, or replace the value: `r = Range(a, b)`
BREAKING: a trait must declare the same constraint to expose a `var` field that it names
BREAKING: a call that shrinks a list a field is compared with (`self.xs.pop()`) needs a guard
