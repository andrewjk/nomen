# App

## `trait App`

The object `Window.run` drives: conform a struct to it to write a windowed app

Create the controls and layout, and register event handlers (`btn.on_click(self.clicked)`),
in your struct's constructor, then pass the struct to `win.run(mv app)`. The window then
runs everything: it calls `start` once before showing itself, then every frame handles
events, lays out again on resize, runs your event handlers and calls `frame`.

```
mv struct Hello: App {
	mv Button btn
	mv Container grid

	pub func #init = (ref self, Window window) {
		var btn = Button(window, "Click me")
		btn.on_click(self.clicked)
		var grid = VStack(8)
		grid.add_intrinsic(btn.handle, 1)
		self.btn = mv btn
		self.grid = mv grid
	}

	pub func start = (ref self, ref Window win {}) {
		win.set_content(ref self.grid)
	}

	func clicked = (ref self, ref Window win {}) {
		self.btn.set_title("Thanks")
	}
}

pub func main = () {
	var win = Window("Hello", 320, 200)
	var app = Hello(win)
	win.run(mv app)
}
```

On macOS the app keeps running after its last window closes, until the user quits from
the Dock or with ⌘Q; clicking the Dock icon reopens the window. To quit when the window
closes, call `win.quit()` from `close_requested`.

**Members:**

- `func start = (ref self, ref Window win {})` — Called once before the window is shown. Register layout roots (`win.set_content`) here.
- `func frame = (ref self, ref Window win {}, FrameEvents ev)` — Called every frame until the window closes, with that frame's input in `ev`. Poll values and react to input that no handler covers here.
- `func handle_events = (ref self, ref Window win {})` — Runs the app's registered event handlers each frame, before `frame`. The compiler writes this for you from your `.on_<event>` registrations; don't override it.
- `func run_handler = (ref self, int id, ref Window win {})` — Runs the handler with id `id` when a composite control (such as `Pagination`) reports an event. The compiler writes this for you; don't override it.
- `func close_requested = (ref self, ref Window win {}, out bool)` — Called when the user clicks the window's close button. Return false to keep the window open (to ask about unsaved changes, say). The default allows the close. `win.close()` doesn't ask.

## `mv struct FrameEvents`

One frame's input, passed to `App.frame`

Each field reports only the frame the input happened in. Coordinates are in points from
the window content area's top left, as `Window.click_x` and `click_y` report them; for
controls inside a `Scrollable`, convert them with `content_click` before hit-testing.

**Members:**

- `var click = 0` — The mouse button pressed this frame: 0 none, 1 left, 2 right.
- `var int click_x = -1` — The click's x in the window's content area (-1 when there was no click).
- `var int click_y = -1` — The click's y in the window's content area, from the top (-1 when there was no click).
- `var mouse_button = 0` — The mouse button pressed this frame: 1 left, 2 right, 3 middle, 4 and up for extra buttons, 0 for none.
- `var mouse_click_count = 0` — The click count: 2 for a double-click, 3 for a triple-click.
- `var mouse_modifiers = 0` — The modifier keys held at the mouse-down: Command `0x100000`, Option `0x80000`, Control `0x40000`, Shift `0x20000`.
- `var scroll_dx = 0` — How far the user scrolled right this frame (negative for left).
- `var scroll_dy = 0` — How far the user scrolled up (away) this frame (negative for down).
- `var int key_code = -1` — The hardware key code of this frame's last key-down, or -1 if none. Space is 49, Return 36, the arrows 123–126, and the letters a–z 0–25. Typed text arrives through `on_input`, not here.
- `var key_modifiers = 0` — The modifier keys held at the key-down (the same bits as `mouse_modifiers`).
- `var key_repeat = false` — Whether the key-down is an auto-repeat from a held key.
- `var int key_up_code = -1` — The hardware key code of this frame's last key-up, or -1 if none.
- `var int mouse_x = -1` — The pointer's x, if it moved this frame (-1 if it didn't).
- `var int mouse_y = -1` — The pointer's y, if it moved this frame (-1 if it didn't).
- `var dt = 0` — Milliseconds since the previous frame (0 on the first): the animation clock.
- `var resized = false` — Whether the window's content area changed size since the last frame. Registered layout roots are already laid out again; lay out panes you manage yourself here.
- `var width = 0` — The content area's width, when `resized`.
- `var height = 0` — The content area's height, when `resized`.
