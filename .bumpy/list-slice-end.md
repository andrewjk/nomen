---
nomen-lang: minor
nomen: minor
---

Fix: `List.slice` can't read past the end of the list
BREAKING: `list.slice(a, b)` is an error unless `b <= list.length` is known; check it first
