---
nomen-lang: minor
nomen: minor
---

Feat: binary search, loops that count down and `px.at(y * w + x)` now prove their indexes
Feat: an index stored in a loop (`found = i`) keeps its bounds after the loop
BREAKING: `lo + (hi - lo) / 2` is only known to be below `hi` if `lo >= 0`; guard that too
