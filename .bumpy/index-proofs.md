---
nomen-lang: minor
nomen: minor
---

Feat: binary search, loops that count down and `px.at(y * w + x)` now prove their indexes
Feat: an index stored in a loop (`found = i`) keeps its bounds after the loop
Feat: `i = (i + 1) % xs.length`, and a counter used after its loop, now prove as indexes
BREAKING: `lo + (hi - lo) / 2` is only known to be below `hi` if `lo >= 0`; guard that too
