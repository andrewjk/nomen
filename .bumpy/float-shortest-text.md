---
nomen-lang: patch
nomen: patch
---

Feat: floats print as their shortest round-trip text (0.1, 3.0, 1e-05), not six fixed decimals
BREAKING: float.to_string and float interpolation are no longer %f; use \{x:.6} for six decimals
