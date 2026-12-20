---
nomen-lang: patch
nomen: patch
---

Fix: `x + f(ref x)` and `g(x, f(ref x))` read `x` before the call, as left to right requires
