# Window

## `mv struct Window: Control`

A top-level window

Create it with a title and size, create controls in it, then hand it an `App` with
`run(mv app)`, which shows the window and runs the app until it closes. Apps that run
their own loop instead call `show` and then `process_events` until `is_visible` turns
false.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, string title, int width, int height)` — A new, hidden window titled `title` with a `width` × `height` content area. Add controls, then `show` it (or hand it to `run`, which shows it for you).
- `func show = (self)` — Bring the window on screen and make it the key window.
- `func set_title = (self, string title)` — Set the control's title.
- `func run = ()` — Hand control to the platform's own event loop. It doesn't return; use `run(app)` or a manual `process_events` loop instead for apps that need a frame loop.
- `func process_events = (out int)` — Handle every pending event without waiting, for apps that run their own loop. Returns 1 if the batch held a left click, 2 if it held a right click, 0 otherwise; read where with `click_x()` and `click_y()`.
- `func is_visible = (self, out bool)` — Whether the window is still on screen. A manual loop ends when this turns false.
- `func click_x = (self, out int)` — The x of the latest mouse-down, in points from the content area's left (-1 before the first click).
- `func click_y = (self, out int)` — The y of the latest mouse-down, in points from the content area's top (-1 before the first click).
- `func mouse_button = (self, out int)` — This frame's mouse button: 1 left, 2 right, 3 middle, 4 and up for extra buttons, or 0 when no button went down.
- `func mouse_click_count = (self, out int)` — This frame's click count: 2 for a double-click, 3 for a triple-click.
- `func mouse_modifiers = (self, out int)` — The modifier keys held at this frame's mouse-down: Command `0x100000`, Option `0x80000`, Control `0x40000`, Shift `0x20000`, Function `0x800000`.
- `func scroll_dx = (self, out int)` — How far the scroll wheel or trackpad scrolled right this frame (negative for left).
- `func scroll_dy = (self, out int)` — How far the scroll wheel or trackpad scrolled up (away from the user) this frame (negative for down).
- `func key_code = (self, out int)` — The hardware key code of this frame's last key-down, or -1 if none. Space is 49, Return 36, Delete 51, Esc 53, the arrows 123–126.
- `func key_modifiers = (self, out int)` — The modifier keys held at this frame's key-down (the same bits as `mouse_modifiers`).
- `func key_repeat = (self, out bool)` — Whether this frame's key-down is an auto-repeat from a held key.
- `func key_up_code = (self, out int)` — The hardware key code of this frame's last key-up, or -1 if none.
- `func mouse_x = (self, out int)` — The pointer's x this frame, if it moved (-1 if it didn't).
- `func mouse_y = (self, out int)` — The pointer's y this frame, if it moved (-1 if it didn't).
- `func dt = (self, out int)` — Milliseconds since the previous frame (0 on the first): the animation clock.
- `func resize_width = (self, out int)` — The content area's new width, on a frame where the window resized.
- `func resize_height = (self, out int)` — The content area's new height, on a frame where the window resized.
- `func close_pending = (self, out bool)` — Whether the user clicked the close button and the window is still open. `run` handles this through `App.close_requested`. A loop of your own that uses `Container.set_resize_callback` checks it each frame and calls `close()` to let the window close.
- `func quit_requested = (self, out bool)` — Whether the app has been asked to quit.
- `func apply_default_icon = ()` — Set the Dock icon to the Nomen logo. `run` does this at startup; call it yourself in a manual-loop app.
- `func quit = (self)` — Quit the app, not just this window: close the window and make `run` and `keep_alive` return. This is what the Dock's Quit does; `close` closes one window only.
- `func keep_alive = ()` — Handle events until the app quits. `run` calls it after the last window closes; a manual-loop app calls it once its loop ends, so Dock Quit and the like keep working.
- `func content_width = (self, out int)` — The width of the window's content area.
- `func content_height = (self, out int)` — The height of the window's content area.
- `func set_size = (self, int width, int height)` — Resize the content area to `width` × `height`, the same as if the user dragged the window edge (layouts update as they would for a drag).
- `func set_content = (ref self {}, ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals })` — Make `grid` the window's layout root for `run`: it is laid out at start and again whenever the window resizes. Call it from `App.start`, with a grid that lives at least as long as the run (an app field).
- `func arm_mouse_moves = (self)` — Start reporting pointer movement (`mouse_x`, `mouse_y`, `on_mouse_move`). `run` does this; a manual-loop app calls it once after creating the window.
- `func set_icon = (string png)` — Set the Dock icon from PNG bytes, usually an `#embed_file` literal. Pass square, full-bleed art; it is fitted to the standard macOS icon shape for you. The icon is app-wide.
- `func close = (self)` — Close the window, as if the user clicked its close button but without asking `App.close_requested`. A `run` loop ends; the app keeps running (see `quit`).
- `func run = (ref self {}, mv App app)` — Run `app` in this window until the window closes. Calls `app.start`, shows the window, then every frame handles events, relays out on resize, runs the app's event handlers and calls `app.frame`. The app is destroyed when `run` returns.
- `func key_text = (self, out string)` — The text the last key pressed this frame types, with the modifiers applied ("" when no key was pressed, or the key types nothing).
- `func key_base_text = (self, out string)` — The text the last key pressed this frame types without Control or Option: "c" for Control-C ("" when no key was pressed).
- `func wait_for_events = (self, int max_ms = -1)` — Run a frame only when something happens — input, data on a watched file descriptor (`watch_fd`), a `Window.wake()` — or after `max_ms` milliseconds at most (-1 for no limit), instead of continuously. Saves the CPU for apps that only react to input.
- `func run_continuously = (self)` — Go back to running frames continuously (the default), undoing `wait_for_events`.
- `func watch_fd = (self, int fd)` — Wake the loop when file descriptor `fd` has data to read, a pipe or pty's end closes, or a socket has a connection to accept (`wait_for_events`). The frame then reads it without blocking. Stop with `unwatch_fd` before closing `fd`.
- `func unwatch_fd = (self, int fd)` — Stop waking the loop for `fd` (see `watch_fd`).
- `func wake = ()` — Wake a loop that's waiting for events (`wait_for_events`) so it runs a frame. Safe to call from any thread.
- `func open_url = (view string url, out bool)` — Open `url` the way the system does: a web page in the browser, a file in its app. False when it isn't a URL or nothing could open it.
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).

## `func nomen_window_focus_poll = (uint64 window)`

Internal plumbing: refresh the focus snapshot for `window` (which control had focus last
frame and which has it now). Called once per frame before the focus and blur checks.

## `func nomen_window_had_right_click = (out bool)`

Internal plumbing: whether this frame's event pump saw a right click. Backs
`Container.take_right_click`.

## `func nomen_control_take_focus = (uint64 handle, out bool)`

Internal plumbing: whether the control `handle` gained focus this frame.

## `func nomen_control_take_blur = (uint64 handle, out bool)`

Internal plumbing: whether the control `handle` lost focus this frame.

## `func nomen_control_take_input = (uint64 handle, out bool)`

Internal plumbing: whether the text of the control `handle` changed since the last call.
Each keystroke counts as one change.

## `func nomen_window_clicks_init = (uint64 handle)`

Internal plumbing: make plain clicks on the view `handle` (one that has no native click
action) reach the click record. Safe to call again for the same view.
