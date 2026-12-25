# Container

## `const ALIGN_START = 0`

Cross-axis alignment code: place the child at the start of its parent stack's cross axis.

## `const ALIGN_CENTER = 1`

Cross-axis alignment code: center the child on its parent stack's cross axis.

## `const ALIGN_END = 2`

Cross-axis alignment code: place the child at the end of its parent stack's cross axis.

## `const ALIGN_STRETCH = 3`

Cross-axis alignment code: stretch the child to fill its parent stack's cross axis (the
default).

## `const LEN_AUTO = 0`

Size kind: automatic. Fills a bounded axis; on an unbounded axis it stays 0 and `grow`
decides.

## `const LEN_FIXED = 1`

Size kind: a fixed number of points.

## `const LEN_PERCENT = 2`

Size kind: a percentage of the available space on that axis.

## `const LEN_FILL = 3`

Size kind: fill the available space on that axis.

## `const LEN_INTRINSIC = 4`

Size kind: the native control's own content size on that axis, so it can be added with no
size hints (`add_intrinsic`, or per axis with `add_kind`).

## `func native_intrinsic = (uint64 handle, out [int, int])`

A native control's intrinsic content size as `[width, height]`: a `Text` measures to its
glyphs, a `Button` to its title and chrome. `[0, 0]` for handle 0 and for views with no
intrinsic size.

## `func native_frame = (uint64 handle, out string)`

The native frame of the control `handle` as "x,y,w,h", as the platform reports it
(compare with `Container.fmt_frame` to check the layout engine agrees). "0,0,0,0" for
handle 0.

## `mv struct Container: Control`

A layout tree that sizes and positions controls in a window

Make one with `VStack`, `HStack`, `Grid` or `ZStack`, add controls by their `handle`
(`add`, `add_intrinsic`, `add_len`), and nest stacks with `add_vstack`, `add_hstack`,
`add_grid`, `add_zstack` and `add_block`, which return the new node's index to add into.
Each control's size and its share of spare space are set as it is added.

In an `App`, register the root with `win.set_content(ref grid)` and it is laid out for
you whenever the window resizes. Otherwise call `layout(win)` yourself.

The container also provides the window-level event hooks behind `on_mouse_down`,
`on_key_down`, `on_resize` and friends, and hit-testing (`contains`, `hit_test`).

**Members:**

- `var padding = 0` — The inset around the whole layout, in points.
- `func root_index = (self, out int)` — The root node's index. Pass it as `parent` to add to the top level.
- `func add = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 handle, int w, int h, int span, int grow = 0, int align = 3, int shrink = 0)` — Add the control with native handle `handle` to the top level, `w` × `h` points (0 for either means fill the space). `span` is the number of grid columns it covers (1 in a stack).
- `func add_to = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, uint64 handle, int w, int h, int span, int grow = 0, int align = 3, int shrink = 0)` — `add`, under node `parent` (an index from `add_vstack`, `add_hstack`, `add_grid`, `add_zstack` or `add_block`).
- `func add_kind = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 handle, int w_kind, int w_val, int h_kind, int h_val, int span, int grow = 0, int align = 3, int shrink = 0)` — `add`, with each axis's size given as a `LEN_*` kind and a value (points for `LEN_FIXED`, percent for `LEN_PERCENT`, ignored otherwise).
- `func add_to_kind = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, uint64 handle, int w_kind, int w_val, int h_kind, int h_val, int span, int grow = 0, int align = 3, int shrink = 0)` — `add_kind`, under node `parent`.
- `func add_len = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 handle, LayoutLength w, LayoutLength h, int span, int grow = 0, int align = 3, int shrink = 0)` — `add`, with each axis's size as a `LayoutLength`: `v.add_len(handle, LayoutLength.percent(50), LayoutLength.fixed(30), 1)`.
- `func add_to_len = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, uint64 handle, LayoutLength w, LayoutLength h, int span, int grow = 0, int align = 3, int shrink = 0)` — `add_len`, under node `parent`.
- `func add_intrinsic = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 handle, int span, int grow = 0, int align = 3, int shrink = 0)` — `add`, sized to the control's own natural size on both axes.
- `func add_to_intrinsic = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, uint64 handle, int span, int grow = 0, int align = 3, int shrink = 0)` — `add_intrinsic`, under node `parent`.
- `func remove_leaf = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 handle, out bool)` — Remove the control with native handle `handle` from the layout. Returns false if it isn't there. Call it before the control is destroyed.
- `func add_vstack = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int spacing, int span, int grow = 0, int align = 3, int shrink = 0, out int)` — Add a vertical stack under `parent`, with `spacing` points between children, and return its index. The other arguments are as for `add`.
- `func add_hstack = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int spacing, int span, int grow = 0, int align = 3, int shrink = 0, out int)` — Add a horizontal stack under `parent`, with `spacing` points between children, and return its index. The other arguments are as for `add`.
- `func add_spacer = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int span, int grow = 0, int shrink = 0, int align = 3)` — Add empty space to the top level. With `grow` above 0 it takes up the spare room, pushing the controls after it to the far end.
- `func add_spacer_to = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int span, int grow = 0, int shrink = 0, int align = 3)` — `add_spacer`, under node `parent`.
- `func add_grid = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int cols: cols > 0, int spacing, int span, int grow = 0, int align = 3, int shrink = 0, out int)` — Add a grid of `cols` columns under `parent`, with `spacing` points between cells, and return its index. Children fill it row by row; a child's `span` sets how many columns it covers.
- `func add_zstack = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int span, int grow = 0, int align = 3, int shrink = 0, out int)` — Add a layer stack under `parent` and return its index. Its children all take the same rect, each drawn over the ones before.
- `func add_block = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int padding, int span, int grow = 0, int align = 3, int shrink = 0, out int)` — Add a block to the top level: a one-child container with `padding` points around its child. Returns its index; add the child with `add_to`.
- `func add_block_to = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int padding, int span, int grow = 0, int align = 3, int shrink = 0, out int)` — `add_block`, under node `parent`.
- `func dirty_count = (self, out int)` — The number of controls whose frames changed in the last `compute` or `layout`.
- `func dirty_rect = (self, int i, out string)` — The new frame of changed control `i` (0 to `dirty_count() - 1`), as "x,y,w,h".
- `func mark_dirty = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int idx)` — Make node `idx` be measured again on the next `compute` or `layout`, along with its parents and children. Call it after changing what a control shows.
- `func measure_count = (self, int i, out int)` — How many times node `i` has been measured (for tests).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
- `func set_frame = (ref self { rh, rw, rx, ry }, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func compute = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int avail_w, int avail_h)` — Lay out within `avail_w` × `avail_h` without moving any controls (for tests). Read the results with `fmt_frame`.
- `func layout = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, Window win)` — Lay out within `win`'s content area (less `padding`) and move every control to its frame.
- `func set_resize_callback = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, Window win)` — For manual-loop apps: lay out again in `win` as the user drags the window's edge. `run` apps get this from `Window.set_content`.
- `func set_document = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 sv, uint64 doc)` — Make this grid the content of a `Scrollable`, so `Window.run` lays it out and sizes the scroll area whenever the window resizes. Pass the scroll view's `handle` and `doc_handle()`.
- `func set_pane = (ref self { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 pane_handle)` — Make this grid the content of a pane, such as a `Tabs` page or `SplitView` pane, so `Window.run` lays it out again whenever the window resizes. Pass the pane's handle.
- `func take_right_click = (self, out bool)` — Handler hook behind `on_right_click`: whether there was a right-click this frame. Read where with `win.click_x()` and `win.click_y()`.
- `func take_mouse_down = (self, out bool)` — Handler hook behind `on_mouse_down`: whether any mouse button went down this frame. Read which with `win.mouse_button()`.
- `func take_double_click = (self, out bool)` — Handler hook behind `on_double_click`: whether there was a left double-click this frame.
- `func take_key_down = (self, out bool)` — Handler hook behind `on_key_down`: whether a key went down this frame. Read which with `win.key_code()`.
- `func take_key_up = (self, out bool)` — Handler hook behind `on_key_up`: whether a key came up this frame. Read which with `win.key_up_code()`.
- `func take_mouse_move = (self, out bool)` — Handler hook behind `on_mouse_move`: whether the pointer moved this frame. Read where with `win.mouse_x()` and `win.mouse_y()`.
- `func take_resize = (self, out bool)` — Handler hook behind `on_resize`: whether the window resized this frame. Read the new size with `win.resize_width()` and `win.resize_height()`.
- `func contains = (self, uint64 handle, int cx, int cy, out bool)` — Whether point (`cx`, `cy`) lies in the control with native handle `handle`. Coordinates are from the content area's top left, as `click_x` and `click_y` report them.
- `func hit_test = (self, int cx, int cy, out uint64)` — The native handle of the frontmost visible control at (`cx`, `cy`), or 0 if there is none.
- `func hit_test_index = (self, int cx, int cy, out int)` — `hit_test`, returning the control's node index instead (-1 if there is none).
- `func fmt_frame = (self, int i, out string)` — The computed frame of node `i` as "x,y,w,h" (the root is 0).

## `func nomen_layout_thunk = (ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, Window win)`

Entry point the layout engine calls to lay out a Container's tree

## `func nomen_scroll_measure = (ref Container grid {}, int max_w, out [int, int])`

Internal plumbing for scrollable layout: measure `grid` at width `max_w` with unbounded
height and return `[width, height]`.

## `func nomen_scroll_thunk = (ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, uint64 sv, uint64 doc, ref Window win {}, int first)`

Internal plumbing for scrollable layout, called from native code on each relayout: lays
out the grid inside a scroll view's document view.

## `func VStack = (int spacing, out Container)`

Creates a vertical stack container with the given spacing

## `func HStack = (int spacing, out Container)`

Creates a horizontal stack container with the given spacing

## `func ZStack = (out Container)`

Creates a Z-stack container (children layered on top of one another)

## `func Grid = (int cols: cols > 0, int spacing, out Container)`

Creates a grid container with `cols` columns and the given spacing
