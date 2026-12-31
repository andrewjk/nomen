---
nomen-lang: patch
nomen: patch
---

Fix: a written `#init`'s parameter isn't taken for the field of the same name
BREAKING: a check that relied on it is an error; check the field after construction instead
