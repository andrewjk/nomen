---
nomen-lang: patch
nomen: patch
---

Fix: reject passing a heap array and a fixed-length array to the same raw `T[]` parameter
BREAKING: one raw `T[]` parameter can no longer take both; declare it `Array<T>` instead.
