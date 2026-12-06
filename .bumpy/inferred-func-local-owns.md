---
nomen-lang: patch
nomen: patch
---

Fix: inferred func locals own their closures like annotated ones; JS no longer crashes copying one
BREAKING: `const k = g` for an inferred closure local `g` now moves it; a later use of `g` is an error.
