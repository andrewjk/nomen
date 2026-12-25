---
nomen-lang: minor
nomen: minor
---

Fix: constraints on `out` are checked at each return, and `<=` bounds or wrapping sums prove no index
BREAKING: `i + j < n` no longer proves `i + j >= 0`; write `i < n - j`, or guard `const k = i + j`
