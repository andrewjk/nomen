---
nomen-lang: minor
nomen: minor
---

!Fix: owning a List/Map element of a mv struct, or passing a mv enum to a mv param, is spelled
BREAKING: list.at(0) of a mv struct needs .copy() or ref; a named mv enum arg needs mv or .copy()
