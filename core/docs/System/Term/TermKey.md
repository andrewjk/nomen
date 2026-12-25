# TermKey

## `const MOD_SHIFT = 1`

The Shift key, in `Terminal.encode_key`'s `mods`.

## `const MOD_ALT = 2`

The Alt (Option) key, in `Terminal.encode_key`'s `mods`.

## `const MOD_CTRL = 4`

The Control key, in `Terminal.encode_key`'s `mods`.

## `const MOUSE_PRESS = 0`

A mouse button going down, for `Terminal.encode_mouse` (wheel steps are presses too).

## `const MOUSE_RELEASE = 1`

A mouse button coming up, for `Terminal.encode_mouse`.

## `const MOUSE_DRAG = 2`

The mouse moving with a button held, for `Terminal.encode_mouse`.

## `enum TermKey`

A key `Terminal.encode_key` turns into the bytes a terminal program expects

`text` is an ordinary key that types characters (letters, digits, punctuation, space):
pass the characters in `encode_key`'s `text`. The rest are the keys that send escape
sequences or control codes.

**Members:**

- `case text` — A key that types `text`.
- `case enter` — Return.
- `case tab` — Tab (Shift-Tab sends a back-tab).
- `case backspace` — Backspace (Delete on a Mac keyboard).
- `case escape` — Escape.
- `case up` — The up arrow.
- `case down` — The down arrow.
- `case left` — The left arrow.
- `case right` — The right arrow.
- `case home` — Home.
- `case end` — End.
- `case page_up` — Page Up.
- `case page_down` — Page Down.
- `case insert` — Insert.
- `case delete` — Forward delete (Fn-Delete on a Mac keyboard).
- `case function(int number)` — A function key, F1 to F12.
