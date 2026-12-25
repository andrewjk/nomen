# Canvas

## `mv struct CanvasEvent`

Something a `Canvas` received: a key press, a mouse press, drag or release, or a scroll

`Canvas.take_event` fills one in. `kind` is one of the `CANVAS_*` codes; which other
fields mean anything depends on it.

**Members:**

- `var kind = 0` — What happened: `CANVAS_KEY`, `CANVAS_MOUSE_DOWN`, `CANVAS_MOUSE_DRAG`, `CANVAS_MOUSE_UP` or `CANVAS_SCROLL`.
- `var x = 0.0` — The pointer's x in the canvas, in points from its left edge (mouse and scroll events).
- `var y = 0.0` — The pointer's y in the canvas, in points from its top edge (mouse and scroll events).
- `var button = 0` — The mouse button: 1 left, 2 right, 3 middle (mouse events).
- `var clicks = 0` — 1 for a single click, 2 for a double click, and so on (mouse down).
- `var modifiers = 0` — The modifier keys held, as `Window.key_modifiers` reports them: Command 0x100000, Option 0x80000, Control 0x40000, Shift 0x20000.
- `var key_code = -1` — The key's hardware key code, as `Window.key_code` reports it (key events).
- `var repeat = false` — Whether the key press is an auto-repeat of a held key (key events).
- `mv text = ""` — The text the key types, with the modifiers applied ("" for keys that type nothing).
- `mv base_text = ""` — The text the key types without Control or Option (Shift still applies): "c" for Control-C.
- `var dx = 0.0` — The horizontal scroll, in points; positive scrolls toward the right (scroll events).
- `var dy = 0.0` — The vertical scroll, in points; positive scrolls up, toward the top (scroll events).

## `const CANVAS_KEY = 1`

`CanvasEvent.kind` for a key press.

## `const CANVAS_MOUSE_DOWN = 2`

`CanvasEvent.kind` for a mouse button press.

## `const CANVAS_MOUSE_DRAG = 3`

`CanvasEvent.kind` for the mouse moving with a button held.

## `const CANVAS_MOUSE_UP = 4`

`CanvasEvent.kind` for a mouse button release.

## `const CANVAS_SCROLL = 5`

`CanvasEvent.kind` for a scroll wheel or trackpad scroll.

## `mv struct Canvas: Control`

A surface to draw on, that receives keys, mouse presses and scrolls

Draw with `clear`, `fill_rect` and `draw_text` at any time — in `App.frame`, in a
handler — and call `invalidate` (or `invalidate_rect`) to show the change: the canvas
keeps what was drawn until it's drawn over, so only what changed needs drawing again.
Coordinates are in points from the top left; colors are 0xRRGGBB.

Clicking the canvas gives it the keyboard (or call `focus`). Its input queues until
`take_event` reads it, one event at a time.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (ref self {}, Window window)` — A canvas in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The size the control wants with no constraints (`Control` conformance): none — a canvas takes the space its container gives it.
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
- `func width = (self, out int)` — The canvas's width, in points.
- `func height = (self, out int)` — The canvas's height, in points.
- `func take_resized = (self, out bool)` — Whether the canvas changed size (or moved to a screen with a different scale) since the last call. What was drawn is kept at the top left; anything newly uncovered is black until drawn on.
- `func clear = (self, int rgb)` — Fill the whole canvas with `rgb` (0xRRGGBB).
- `func fill_rect = (self, float x, float y, float width, float height, int rgb)` — Fill the rectangle at (`x`, `y`), `width` × `height` points, with `rgb` (0xRRGGBB).
- `func draw_text = (self, float x, float y, view string text, Font font, int rgb, bool bold = false, bool italic = false)` — Draw `text` in `font` and `rgb` (0xRRGGBB) with its top left at (`x`, `y`). Every character advances by the font's `cell_width`, so text lines up on a grid. The background isn't painted: fill it first.
- `func invalidate = (self)` — Show everything drawn since the last `invalidate`, on the next frame.
- `func invalidate_rect = (self, float x, float y, float width, float height)` — Show what was drawn in the rectangle at (`x`, `y`), `width` × `height` points, on the next frame.
- `func focus = (self)` — Give the canvas the keyboard.
- `func is_focused = (self, out bool)` — Whether the canvas has the keyboard.
- `func pixel = (self, int x, int y, out int)` — The color of the pixel at (`x`, `y`) points, as 0xRRGGBB (-1 off the canvas).
- `func take_event = (self, ref CanvasEvent event, out bool)` — Read the oldest input the canvas has queued into `event`. False (leaving `event` alone) when there's none.
