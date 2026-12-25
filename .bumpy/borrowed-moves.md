---
nomen-lang: patch
nomen: patch
---

Fix: reject moving a borrowed value into an `mv` parameter; C no longer leaks a swapped-out field

BREAKING: such a move no longer compiles; declare the source parameter `mv`, or pass `x.copy()`.
