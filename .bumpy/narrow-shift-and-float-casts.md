---
nomen-lang: minor
nomen: minor
---

!Fix: shift counts wrap at the operand's width; float-to-int casts saturate at the target range

BREAKING: `int32 << 32` is now unchanged (was 0) and `300.7 as uint8` is 255 (was 44); `const int c = 1 << 63` is negative, so `c` no longer converts to `uint64`
