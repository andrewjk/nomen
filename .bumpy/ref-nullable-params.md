---
nomen-lang: patch
nomen: patch
---

Fix: `null` stored through a `ref T?` parameter reaches the caller

BREAKING: passing a variable not declared `T?` to one that may be set to null is an error.
