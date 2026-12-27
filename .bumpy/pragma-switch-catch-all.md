---
nomen-lang: minor
nomen: minor
---

Fix: `#switch` takes `case _` as its catch-all, like `switch` and `match`
BREAKING: `#switch { ... } else { ... }` is an error; write the `else` as a last `case _ { ... }`
