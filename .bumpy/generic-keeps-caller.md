---
nomen-lang: patch
nomen: patch
---

Fix: a generic can't empty its caller's variable by passing on a plain `T`
BREAKING: such a generic used with an `mv struct` is an error; declare it `mv T x` and pass `mv x`
