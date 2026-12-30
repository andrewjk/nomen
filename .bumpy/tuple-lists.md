---
nomen-lang: minor
nomen: minor
---

Fix: tuples holding a copied string were misread or freed twice
BREAKING: destructuring an owning tuple read from a list or map is an error; use `xs.at(i).copy()` or `ref e = xs.at(i)`
