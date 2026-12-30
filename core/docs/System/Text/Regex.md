# Regex

## `struct Regex`

Regular-expression helpers. Patterns use POSIX extended syntax plus non-capturing groups
`(?:…)`, lookaround (`(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)`), counted repetition `{n,m}`,
lazy quantifiers and word boundaries (`\b`, `\B`). Each function has a `_ci` twin that ignores ASCII case.

Every function here compiles its pattern on each call. To match one pattern many times,
compile it once with `compile` (or `compile_ci`) and call the same methods on the
`CompiledRegex` it returns.

```
const ok = Regex.test("^[a-z]+$", "hello")
const year = Regex.match("[0-9]{4}", "since 1999")
const tidy = Regex.replace_all(" +", "a   b  c", " ")
const tag = Regex.compile("^<[a-z]+>")
const opens = tag.test("<b>bold</b>")
```

**Members:**

- `func compile = (string pattern, mv out CompiledRegex)` — Compile `pattern` once, for matching many inputs with the `CompiledRegex` methods.
- `func compile_ci = (string pattern, mv out CompiledRegex)` — `compile`, ignoring ASCII case.
- `func test = (string pattern, string input, out bool)` — Whether `pattern` matches anywhere in `input`.
- `func match = (string pattern, string input, mv out string)` — The first substring of `input` that matches `pattern`, or "" when there is none.
- `func captures = (string pattern, string input, ref List<string> dst, out bool)` — Match `pattern` anywhere in `input`. On a match, append the whole match followed by each capture group to `dst` ("" for a group that took no part) and return true. Returns false, leaving `dst` unchanged, when nothing matches. A repeated group reports its last repetition.
- `func find = (string pattern, string input, ref RegexMatch dst)` — Find the first match of `pattern` in `input` and describe it in `dst`: whether it was found, its byte offsets and its text. `dst` is reset first, so it can be reused.
- `func count = (string pattern, string input, out int)` — The number of non-overlapping matches of `pattern` in `input`.
- `func replace_all = (string pattern, string input, string replacement, out string)` — A copy of `input` with every non-overlapping match of `pattern` replaced by `replacement`.
- `func test_ci = (string pattern, string input, out bool)` — `test`, ignoring ASCII case.
- `func match_ci = (string pattern, string input, mv out string)` — `match`, ignoring ASCII case.
- `func find_ci = (string pattern, string input, ref RegexMatch dst)` — `find`, ignoring ASCII case.
- `func captures_ci = (string pattern, string input, ref List<string> dst, out bool)` — `captures`, ignoring ASCII case.
- `func count_ci = (string pattern, string input, out int)` — `count`, ignoring ASCII case.
- `func replace_all_ci = (string pattern, string input, string replacement, out string)` — `replace_all`, ignoring ASCII case.

## `mv struct CompiledRegex`

A pattern compiled once by `Regex.compile` or `Regex.compile_ci`. Its methods match like the
`Regex` functions of the same names without recompiling the pattern, so keep one around
(in a `const`, or a field of a long-lived struct) for a pattern used many times.

```
const digits = Regex.compile("[0-9]+")
const first = digits.match("abc123def456")
const n = digits.count("1 22 333")
```

**Members:**

- `func test = (self, string input, out bool)` — Whether the pattern matches anywhere in `input`.
- `func match = (self, string input, mv out string)` — The first substring of `input` that matches the pattern, or "" when there is none.
- `func captures = (self, string input, ref List<string> dst, out bool)` — Match anywhere in `input`. On a match, append the whole match followed by each capture group to `dst` ("" for a group that took no part) and return true. Returns false, leaving `dst` unchanged, when nothing matches. A repeated group reports its last repetition.
- `func spans = (self, string input, int from, ref List<int> dst, out bool)` — Match at or after byte offset `from`. On a match, `dst` is replaced with byte offsets: the start and end of the whole match, then of each capture group (-1 and -1 for a group that took no part), and true is returned. `^` still means the start of `input`, so a loop can walk every match by passing the last end.
- `func find = (self, string input, ref RegexMatch dst)` — Find the first match in `input` and describe it in `dst`: whether it was found, its byte offsets and its text. `dst` is reset first, so it can be reused.
- `func count = (self, string input, out int)` — The number of non-overlapping matches in `input`.
- `func replace_all = (self, string input, string replacement, out string)` — A copy of `input` with every non-overlapping match replaced by `replacement`.

## `mv struct RegexMatch`

A Regex.find result: whether the pattern matched, where, and what

**Members:**

- `var found = false` — Whether the pattern matched.
- `var start = 0` — The byte offset where the match starts (0 when not found).
- `var end = 0` — The byte offset just past the match (0 when not found).
- `var int length: length >= 0 = 0` — The match's length in bytes.
- `mv text = ""` — The matched text ("" when not found).
