# Layout

## `mv struct Layout`

A flat, buffer-backed layout tree — nodes stored in parallel arrays for the layout engine

**Members:**

- `mv kinds = Buffer<int>()` — Each node's kind: 0 leaf, 1 vstack, 2 hstack.
- `mv ws = Buffer<int>()` — Each leaf's natural width (0 for stacks).
- `mv hs = Buffer<int>()` — Each leaf's natural height (0 for stacks).
- `mv gaps = Buffer<int>()` — Each stack's spacing between children.
- `mv par = Buffer<int>()` — Each node's parent index (-1 for the root).
- `mv rx = Buffer<int>()` — Each node's computed x, after `arrange`.
- `mv ry = Buffer<int>()` — Each node's computed y, after `arrange`.
- `mv rw = Buffer<int>()` — Each node's computed width, after `arrange`.
- `mv rh = Buffer<int>()` — Each node's computed height, after `arrange`.

## `func init_layout = (ref Layout l { gaps, hs, kinds, par, rh, rw, rx, ry, ws }, int cap)`

Initializes a Layout tree with capacity for `cap` nodes

## `func add_leaf = (ref Layout l { gaps, hs, kinds, par, ws }, int parent, int w, int h, out int)`

Appends a leaf node (a sized control) under `parent` and returns its index

## `func add_vstack = (ref Layout l { gaps, hs, kinds, par, ws }, int parent, int spacing, out int)`

Appends a vertical stack container under `parent` and returns its index

## `func add_hstack = (ref Layout l { gaps, hs, kinds, par, ws }, int parent, int spacing, out int)`

Appends a horizontal stack container under `parent` and returns its index

## `func measure_w = (ref Layout l { rh }, int count, int idx, int min_w, int max_w, int min_h, int max_h, out int)`

Measures node widths against the given constraints (layout measure phase)

## `func arrange = (ref Layout l { rh, rw, rx, ry }, int count, int idx, int x, int y, int w, int h)`

Assigns concrete frames to nodes (layout arrange phase)

## `func run_layout = (ref Layout l { rh, rw, rx, ry }, int count, int root, int avail_w, int avail_h)`

Runs a full measure-then-arrange pass from `root` within the available space

## `func fmt = (Layout l, int idx, out string)`

Formats a node and its subtree as a string (for debugging)
