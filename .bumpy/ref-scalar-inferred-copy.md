---
nomen-lang: patch
nomen: patch
---

Fix: `var c = p` over a `ref` param copies instead of aliasing (owning structs need `.copy()`)
