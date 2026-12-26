# Format

## `struct Format`

Compile-time-checked rendering helpers behind interpolation format specs
(`\{expr:spec}` — SPEC, String Interpolation). The checker validates each
spec against the argument's type and lowers the argument into one of these
calls, so the interpolation helper keeps receiving an ordinary owned
string. Every function is also usable directly.

Widths are signed: positive right-aligns, negative left-aligns, 0 means
"no padding". `zero` pads with '0' between the sign and the digits (the
printf `0` flag); alignment and zero-padding never combine (`<`/`>` and
`0` are alternative fills in the spec grammar).

**Members:**

- `func float_fixed = (float value, string spec, mv out string)` — `value` formatted by a printf float directive `spec`, such as "%.2f" or "%-10.3f".
- `func append_fixed = (ref StringBuilder sb {}, float value, view string spec)` — Append `value` to `sb`, formatted by a printf float directive, as `float_fixed` does.
- `func append_padded = (ref StringBuilder sb {}, view string text, int width)` — Append `text` to `sb`, padded with spaces to `width` characters, as `pad` does.
- `func append_padded_int = (ref StringBuilder sb {}, int value, int width)` — Append `value` to `sb` in base 10, padded with spaces to `width` characters.
- `func float_grouped = (float value, int places: places >= 0, mv out string)` — `value` with `places` decimal places and a comma between each group of three integer digits ("1,234.50"). Behind the `:n` / `:.2n` interpolation specs.
- `func int_base = (int64 value, int base: base >= 2 && base <= 16, bool upper, int width, bool zero, bool group, mv out string)` — `value` written in `base` (2 to 16), with uppercase letters when `upper` is set. A negative value gets a leading '-' in every base. `width` pads the result (negative left-aligns), `zero` pads with '0' after the sign, and `group` puts a comma every three digits.
- `func uint_base = (uint64 value, int base: base >= 2 && base <= 16, bool upper, int width, bool zero, bool group, mv out string)` — The unsigned version of `int_base`.
- `func pad = (string text, int width, mv out string)` — `text` padded with spaces to `width` characters: a positive width right-aligns, a negative width left-aligns. Text already that long is returned unchanged.
- `func int_pattern = (int64 value, string pattern, mv out string)` — `value` formatted by a pattern such as "#,##0".
- `func uint_pattern = (uint64 value, string pattern, mv out string)` — The unsigned version of `int_pattern`.
- `func float_pattern = (float value, string pattern, mv out string)` — `value` formatted by a fixed-point pattern such as "#,##0.00".
