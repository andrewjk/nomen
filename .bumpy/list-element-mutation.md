---
nomen-lang: patch
nomen: patch
---

Fix: changing a List element through at() is rejected; array at(i).method() works on C
BREAKING: `list.at(i).field = x` and `list.at(i).mutate()` on a value-struct element are now errors (they changed a copy); borrow with `ref T item = list.at(i)`.
