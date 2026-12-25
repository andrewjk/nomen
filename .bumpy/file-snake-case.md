---
nomen-lang: minor
nomen: minor
---

!Fix: File's methods are snake_case, and report failed writes and reads of directories
BREAKING: rename readAll, writeAll, readLine, writeLine, readChunk, writeChunk to read_all, write_all, …
BREAKING: `read_all` on an open File reads on from the current position, not from the start
