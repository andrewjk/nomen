---
nomen-lang: patch
nomen: patch
---

Fix: a call that declares an effect on one field no longer keeps facts about the others
BREAKING: guard again after such a call, declare the other effect, or make the field `readonly`
