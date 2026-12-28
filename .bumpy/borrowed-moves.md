---
nomen-lang: minor
nomen: minor
---

Fix: reject moving a borrowed value into an `mv` parameter; C no longer leaks a swapped-out field

BREAKING: such a move no longer compiles; declare the source parameter `mv`, or pass `x.copy()`.
BREAKING: a string from `xs.at(i)` can't be moved or captured by a closure; use `s.copy()`
BREAKING: a method that changes `self` ends what it borrowed from `self`; read it before
