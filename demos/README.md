# Nomen Demos

All GUI demos follow the macOS app-lifetime convention: the process stays
alive after the last window closes (`run` keeps pumping via
`Window.keep_alive`; the async demo, a manual-loop app, calls it directly) —
quit from the Dock, or call `win.quit()` programmatically. `win.close()`
closes one window; `win.quit()` ends the app.

## Button

The smallest App: one "Click me" button in the middle of the window; clicking
it changes the title to "Thank you". The click is a registered `on_click`
handler (the closure hoists into a hidden method with the app's `ref self` —
docs/HANDLERS.md). The centering is the layout's, and both axes come from a
pair of `add_spacer_to` grow spacers: a VStack hugs its widest child (the
button), but the auto-width spacers fill the bounded cross axis — so the
stack stretches to the full window — while their grow splits the leftover
height evenly around the button; `ALIGN_CENTER` centers the button's
intrinsic size across the stretched stack.

## Todo

A GUI app with a todo list, built on the **App contract** (`Window.run`):
the app struct builds its controls in `#init`, registers the layout roots
in `start` (`win.set_content` + `todos_grid.set_document`), and its `frame`
hook handles clicks — the framework owns the pump, the pool, resize
detection, and every relayout. The list is unbounded and SCROLLS: the todos
live on a `Scrollable`'s document view in a vertical root whose middle row
grows to fill the leftover height, so however many todos are added the input
row stays pinned at the bottom. On each relayout the framework measures the
todo stack unbounded, sizes the document view to it, and lays the stack out
into that height (the Scrollable design note in GUI.md); an add or delete
re-runs that dance immediately (`nomen_scroll_thunk`) and re-anchors to the
bottom so the newest todo is visible. Each todo creates its own checkbox
when added (Add button), and right-clicking a todo deletes it — the click is
translated into document coordinates with `content_click` first, then the
grid node is removed and the control is freed by moving it into a nested
block, whose closing brace runs the checkbox's `#destroy`. The Add button
is a registered `on_click` handler (dispatched with the app's `ref self`
— docs/HANDLERS.md). The input
field's hint text is a real placeholder (`TextBox.set_placeholder`), so the
field reads empty until the user types.

## Async

A GUI app that fetches five letters (A-E) in parallel. The Fetch button
starts a coordinator coroutine whose `async { }` nursery spawns five threads —
each sleeps a random 1-10 s (via `Random`), then reports its letter down a
`Channel`. The letters therefore arrive in **completion order**, so each run
prints a different order, e.g. `Done! B E D A C`. The label flips to
"Fetching..." immediately; the event loop stays responsive by polling the
coordinator's `Task.is_done()` instead of blocking.

## Controls

A gallery of every `System::Controls` control in one window, built on the
**App contract** (`Window.run`): the app struct builds everything in
`#init`, registers the page root + both Scrollables + the pane roots in
`start`, and its `frame` hook carries only the per-frame polls — the
framework owns the pump, resize detection, the root/document/pane
relayouts, and the event dispatch. Inputs (TextBox, SecureField,
SearchField, TextView), choices (CheckBox, Radio, Switch, Toggle,
Segmented, Select, Stepper, Slider), display (Progress, Spinner,
LevelIndicator, ImageView, DatePicker, ColorPicker), actions (Button +
Tooltip), and grouping (Separator, GroupBox) — laid out in a
2-column grid. Clicks are registered `on_click` handlers — the desugar
dispatches each closure as a hidden method with the app's `ref self`
(docs/HANDLERS.md); composites self-drive and report up — the Pagination
row enrolls the app via `on_page_change`, and the desugar delivers each
change through the synthesized per-frame `tick` forward — and rows in
lists dispatch the same way through element borrows. Menu picks and
toolbar button presses are events too (`on_item_select`; the handler body
reads the item through the control's `selected_item()`). Continuous
controls are polled every frame into a status line that only rewrites
when the string changes. The modals are created up
front and driven from `frame`: Alert (blocks in NSAlert's own
modal loop and reports the button pressed), Sheet (its content window is
its own layout root, hit-tested in sheet coordinates while presented), and
Popover (toggled from an anchor button). A Scrolling section hosts a tall
label stack on a Scrollable's document view — the framework's document
dance sizes and lays it out, with the scroll offset
polled into the status line. A Tabs section hosts one label per page via
`content_window(index)`, with the selected tab polled alongside (the pane
grids are registered pane roots — `Container.set_pane` — so the run loop
re-flows them after every pass that frames the tab view). A
ListView section bridges rows into an NSTableView data source, polling the
selected row; a ComboBox polls its selection the same way. A Menu attaches
to the right-click target button — picks arrive as registered
`on_item_select` handlers and land in the status line, as do the window
Toolbar's three labeled buttons (created before the first layout, since
the toolbar shrinks the contentView). A SplitView section lays a label
into each of two draggable panes; its divider is pinned once in `start`
(the split's delegate holds it across re-frames). An OutlineView bridges
a small tree (sources/demos), with its selected row polled too. A Table
section fills a 3-column grid (headers + rows through the view-based
reusable cells), with the selected row polled alongside. A Composites
section exercises the Tier 3
pure-Nomen compositions — NumberInput (TextBox + Stepper, hundredths),
OtpInput (five SecureFields), Pagination (page state driven from
hit-tests), and Form (a GroupBox with label rows composed on top).

## Process

A console program (no window) that drives `System.Process`: it runs `uname`
and captures its output, passes arguments containing quotes and `;` straight
to `echo` (no shell, so nothing is interpreted), pipes words through `sort`
via a spawned child's stdin, starts a shell in `/` with an extra environment
variable, matches `ProcessError.not_found` for a missing program, and kills a
`sleep 60` child (exit code 137). Run it with `nomen run` from
`demos/process`; it behaves the same on the aarch64, C and JS backends.

## Terminal

A terminal window running your login shell (`$SHELL -l`). The shell runs on a
pseudo-terminal (`Process.spawn_pty`) and a `TerminalView` fills the window:
it shows what the shell writes, sends what you type (Option works as Meta),
and keeps the pty's size in step when you resize the window. The loop waits
instead of polling — `watch_fd` wakes it when the shell writes and
`wait_for_events` sleeps until then — so an idle terminal uses no CPU. Copy
and paste with Command-C/V, scroll back with the wheel, clear the scrollback
with Command-K; the window title follows the one the shell sets. macOS only
(native backends).

## HTTP Server

A tiny HTTP/1.1 server (no GUI) on `System::Stream::HttpServer`: static files
from `public/` (`HttpConnection.serve_file` — Content-Type by extension, 404s,
`..` traversal rejected with 403),
a JSON endpoint (`GET /api/stats` — request count, in-flight connections,
uptime — encoded by `json_encode` straight from a struct), and one log line per
request. Each accepted socket is MOVED into its own coroutine, which owns it and
closes it at scope exit; the coroutines share one `Server` value by checked borrow
(its counters are `Atomic`s). `POST /api/shutdown` shuts it down cleanly: a
race-mode `async` block cancels the accept loop, whose nursery drains the
in-flight requests before `main` returns.

```bash
cd demos/http_server && npx tsx ../../cli/src/index.ts run --in src/main.nm -- 8080 public
```

The port (default 8080) and the folder (default `public`, relative to the
working directory) are optional arguments. Add a PEM certificate and private
key after them to serve HTTPS (`HttpServer.listen_tls`) — nothing else in the
program changes:

```bash
cd demos/http_server && npx tsx ../../cli/src/index.ts run --in src/main.nm -- 8443 public cert.pem key.pem
```
