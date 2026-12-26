---
nomen-lang: patch
nomen: patch
---

Fix: `xs.at(5 - i)` is no longer accepted because `i` is in range
BREAKING: guard the result itself, such as `const j = 5 - i`, then `if j >= 0 && j < xs.length`
