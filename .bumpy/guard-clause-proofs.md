---
nomen-lang: patch
nomen: patch
---

Fix: `if xs.length < 3 { return }` and `i == 0 || xs.at(i - 1)` now prove the index is in range
Fix: `if start < i` also proves `i > start`, so `text.slice(start, i)` needs no second check
