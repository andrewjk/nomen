# Fable Bug Review

Review date: 2026-12-06, against `044f2410` (`Fix: reject h?.p copy of an owning field`).

## Method

Small Nomen programs were compiled and run on all three backends (`--arch aarch64`,
`--arch c`, `--arch js`) from the repo source (`tsx cli/src/index.ts run`), with
`--audit` on the native backends, and the outputs compared. Every finding below was
re-run against the commit above and reproduces. This was black-box differential
testing plus a read of `core/System/String.nm`, `core/System/Text/Json.nm` and
`cli/src/index.ts`; the compiler passes themselves were not audited line by line, so
root causes are given only where the source was read.

Not counted as bugs: features the JS backend reports as unsupported (`array.to_string`,
default trait methods), JS never running `#destroy` (documented in `docs/JS.md`), JS
strings being UTF-16 (in `FOLLOWUP.md`), and JSON's six fixed decimals on encode (in
`FOLLOWUP.md`).

All repros assume these helpers, which stop the compiler folding constants:

```
import System

func id = (int x, out int) => x
func ids = (string x, out string) => x.copy()
```

Severity: **High** is memory unsafety, a silent wrong result, or a hang. **Medium**
is a crash or a build failure on valid code. **Low** is a wrong rejection, a
diagnostic problem, or a doc mismatch.

## Summary

| #   | Severity | Backends       | Finding                                                                    |
| --- | -------- | -------------- | -------------------------------------------------------------------------- |

## High

## Medium

## Low

