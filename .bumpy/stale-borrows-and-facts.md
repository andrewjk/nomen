---
nomen-lang: minor
nomen: minor
---

Fix: catch borrows a loop invalidates, slices beside a `ref`, and stale facts about globals
BREAKING: guard a `var` global again after a call that may change it, or copy it to a `const`
BREAKING: a string, slice or element can't be passed beside a `ref` to what holds it; pass a copy
BREAKING: moving a view's source, or changing any variable or field it may come from, ends it
BREAKING: a method can't keep a `view` it was passed in `self`; set the field where its source is
BREAKING: a closure can't capture a struct with `view` fields; capture an owned copy of the text
