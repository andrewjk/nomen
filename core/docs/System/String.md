# String

## `mv struct string: Stringable, Hashable, Equatable`

A UTF-8 text string: a heap-owned, length-tracked sequence of bytes. `length` and indexes
count bytes, not characters.

A string owns its bytes, so assigning one to another binding moves it unless you ask for
a `.copy()`. Pass `view string` to borrow one cheaply for reading. Methods that return a
new string (`substring`, `trim`, `replace_all`, …) always return a fresh copy and leave the
receiver unchanged.

**Members:**

- `func hash = (self, out uint)` — A hash of the string's bytes, so strings can be `Map` keys and `Set` elements.
- `func copy = (self, mv out string)` — A fresh, owned copy of the string.
- `func to_string = (self, mv out string)` — A fresh, owned copy of the string (the `Stringable` conversion). The copy can outlive the receiver.
- `func at = (self, int index: index >= 0 && index < self.length, out char)` — The byte at `index`. The index must be provably within `[0, length)`; use `at_or`, `at_or_null` or `at_or_panic` when it can't be proven at compile time.
- `func at_or = (self, int index, char fallback, out char)` — The byte at `index`, or `fallback` when `index` is out of range.
- `func at_or_panic = (self, int index, out char)` — The byte at `index`. Panics when `index` is outside `[0, length)`.
- `func at_or_null = (self, int index, out char?)` — The byte at `index`, or `null` when `index` is out of range.
- `func slice = (self, int start: start >= 0 && start <= self.length, int end: end >= start && end <= self.length, out view string)` — A borrowed view of the bytes in `[start, end)`, without copying. The view may not outlive the string and is invalidated if the string is reassigned; call `.to_string()` on it for an owned copy. Use `substring` when the bounds might be out of range.
- `func set = (ref self, int index: index >= 0 && index < self.length, char value)` — Overwrite the byte at `index` with `value`. The index must be provably within `[0, length)`.
- `func #op_eq = (self, string other, out bool)` — `a == b`: whether the two strings hold exactly the same bytes.
- `func #op_cmp = (self, string other, out int)` — `a < b` (and `<=`, `>`, `>=`): byte-wise lexicographic order — negative, zero or positive. A string that is a prefix of the other sorts first.
- `func #op_add = (self, string other, out string)` — `a + b`: a new string holding `a` followed by `b`.
- `func #op_mul = (self, int count, out string)` — `s * count`: a new string holding `count` copies of `s` back to back. A count below 1 gives `""`, like `repeat`.
- `func replace_first = (self, view string needle, view string replacement, out string)` — A copy with the first occurrence of `needle` replaced by `replacement`. Returns an unchanged copy when `needle` is empty or not found.
- `func replace_all = (self, view string needle, view string replacement, out string)` — A copy with every non-overlapping occurrence of `needle` replaced by `replacement`, scanning left to right. Returns an unchanged copy when `needle` is empty or not found.
- `func split = (self, view string separator, out TextSplit)` — The pieces of the string between occurrences of `separator`, in order, for a loop to read one at a time: `"a,b,,c".split(",")` gives "a", "b", "" and "c". Each is a view of the string, so nothing is copied; `.to_list()` makes a `List<string>` of them.
- `func lines = (self, out TextLines)` — The lines of the string, for a loop to read one at a time. Each is a view of the string, without the `\n` or `\r\n` that ends it; one at the very end of the string doesn't start another line. `.to_list()` makes a `List<string>` of them.
- `func repeat = (self, int count, out string)` — The string written `count` times in a row: `"ab".repeat(3)` is `"ababab"`, and a `count` of 0 or less gives `""`.
- `func index_of = (self, view string needle, out int)` — The byte index of the first occurrence of `needle`, or -1 when it is absent. An empty `needle` matches at 0.
- `func index_of_from = (self, view string needle, int from, out int)` — The byte index of the first occurrence of `needle` at or after `from`, or -1 when there is none. `from` is clamped into `[0, length]`, and an empty `needle` matches at the clamped `from`.
- `func last_index_of = (self, view string needle, out int)` — The byte index of the last occurrence of `needle`, or -1 when there is none. An empty `needle` matches at `length`.
- `func last_index_of_from = (self, view string needle, int from, out int)` — The byte index of the last occurrence of `needle` that starts at or before `from`, or -1 when there is none. `from` is clamped into `[0, length]`, and an empty `needle` matches at the clamped `from`.
- `func contains = (self, view string needle, out bool)` — Whether `needle` occurs anywhere in the string.
- `func starts_with = (self, view string prefix, out bool)` — Whether the string begins with `prefix`.
- `func ends_with = (self, view string suffix, out bool)` — Whether the string ends with `suffix`.
- `func char_code_at = (self, int index: index >= 0 && index < self.length, out int)` — The numeric code of the byte at `index`. The index must be provably within `[0, length)` (a literal, or a dynamic index guarded by a loop condition or `if`); use `char_code_at_or` or `char_code_at_or_panic` otherwise.
- `func char_code_at_or = (self, int index, int fallback, out int)` — The numeric code of the byte at `index`, or `fallback` when `index` is out of range.
- `func char_code_at_or_panic = (self, int index, out int)` — The numeric code of the byte at `index`. Panics when `index` is outside `[0, length)`.
- `func substring = (self, int start, int end, out string)` — A copy of the bytes in `[start, end)`. Never panics: both bounds are clamped into `[0, length]`, and a reversed pair (`end` before `start`) gives `""`.
- `func trim = (self, out string)` — A copy with leading and trailing ASCII whitespace (space, tab, CR, LF, VT, FF) removed. An all-whitespace string gives "".
- `func trim_end = (self, out string)` — A copy with trailing ASCII whitespace removed.
- `func trim_start = (self, out string)` — A copy with leading ASCII whitespace removed.
- `func to_lowercase = (self, out string)` — A copy with ASCII letters A–Z lowercased. Other bytes, including UTF-8 sequences, are unchanged.
- `func to_uppercase = (self, out string)` — A copy with ASCII letters a–z uppercased. Other bytes, including UTF-8 sequences, are unchanged.
