# Weekday

## `enum Weekday: Stringable`

A day of the week, from `DateTime.weekday`. It prints as its English name, such as
`Friday`.

**Members:**

- `case monday`
- `case tuesday`
- `case wednesday`
- `case thursday`
- `case friday`
- `case saturday`
- `case sunday`
- `func number = (self, out int)` — Its number in ISO 8601: 1 for Monday to 7 for Sunday.
- `func to_string = (self, mv out string)` — Its English name, such as `Friday`.
