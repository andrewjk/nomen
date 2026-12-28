---
nomen-lang: patch
nomen: patch
---

Fix: `var ref x = r.pos` on a number is an error, not a silent copy
BREAKING: write to the field itself (`r.pos = 1`), or drop the `ref` to keep a copy
