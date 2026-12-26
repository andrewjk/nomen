---
nomen-lang: minor
nomen: minor
---

Feat: loop over your own `Iterable` types; `split` and the new `lines` give views without copying
BREAKING: `split` returns a `TextSplit` of views, not a list; add `.to_list()` to index or keep it
