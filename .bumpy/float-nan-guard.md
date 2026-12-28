---
nomen-lang: patch
nomen: patch
---

Fix: `x < 0.0` being false no longer proves `x >= 0.0`, since `x` may be NaN
BREAKING: a float guard that exits has to be written `if !(x >= 0.0) { return }`
