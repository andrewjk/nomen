---
nomen-lang: patch
nomen: patch
---

Fix: `xs.at(i) = v` and `buf.load(i) += v` store through `set`; `ref xs.at(i)` is an error
