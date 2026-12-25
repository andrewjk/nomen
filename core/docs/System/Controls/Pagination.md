# Pagination

## `mv struct Pagination`

A page picker: "<" and ">" buttons around up to five numbered page buttons

Add it to your grid with `add_to`. Read the current page with `page`, or respond to page
changes with `on_page_change`; for that, call `tick` from `App.frame` each frame.

**Members:**

- `mv Button prev` — The "<" button.
- `mv Button next` — The ">" button.
- `mv Button b0` — The page 1 button.
- `mv Button b1` — The page 2 button.
- `mv Button b2` — The page 3 button.
- `mv Button b3` — The page 4 button.
- `mv Button b4` — The page 5 button.
- `func #init = (ref self, Window window, int pages: pages > 0 && pages <= 5)` — A page picker in `window` with `pages` numbered buttons (1 to 5) between "<" and ">".
- `func add_to = (ref self {}, ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int span)` — Add the row of buttons to `grid` under `parent`, spanning `span` cells.
- `func prev_handle = (self, out uint64)` — The native handle of the "<" button, for hit-testing.
- `func next_handle = (self, out uint64)` — The native handle of the ">" button, for hit-testing.
- `func page_handle = (self, int index, out uint64)` — The native handle of page button `index` (0 if there is none), for hit-testing.
- `func page = (self, out int)` — The current page, counting from 0.
- `func select = (ref self {}, int index)` — Go to page `index` (clamped to the pages there are).
- `func next = (ref self {})` — Go to the next page, if there is one.
- `func prev = (ref self {})` — Go to the previous page, if there is one.
- `func on_page_change = (ref self {}, int id)` — Run a handler when the page changes: write `pag.on_page_change(func () { ... })` and the compiler passes the handler's id here. The app must call `tick` each frame.
- `func tick = (ref self {}, ref App owner, ref Window win {})` — Report a pending page change to `owner`'s handler. Call it once per frame from `App.frame`: `self.pag.tick(ref self, ref win)`.
