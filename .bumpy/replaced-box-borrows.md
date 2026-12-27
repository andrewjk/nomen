---
nomen-lang: minor
nomen: minor
---

Fix: reject reading a borrow of a box after it is replaced, or of a field after `mv … swap`
BREAKING: read the borrow before the change, or borrow again after it
