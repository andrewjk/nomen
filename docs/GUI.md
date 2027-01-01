# Layout & Compositor

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

A layout engine and compositor for the Nomen `core/System/Controls` UI layer.

## Overview

Every UI is a **tree of controls**. Layout is a conversation between parent and
child — constraints flow **down** (the parent tells each child how much space is
available), and intrinsic sizes flow **up** (each child reports how much space it
actually wants). The engine resolves this into concrete pixel rectangles, then a
second pass assigns positions.

```
Window (800×600)
└── VStack (padding=16, spacing=8)
    ├── Text("Title")          ← intrinsic: 160×16
    ├── HStack (spacing=12)
    │   ├── Image(logo.png)    ← intrinsic: 64×64
    │   └── Text("Body text…") ← intrinsic: wraps to fit available width
    └── Button("OK")           ← intrinsic: 60×32, grow=1 (fills remaining)
```

## Implemented: handle-based container (v1)

`core/System/Controls/Container.nm` ships a working, ergonomic layout layer
**today**. The full `Control`-trait object-tree design below is blocked by
Nomen's ownership model (see [Why handle-based, not trait-based (for
now)](#why-handle-based-not-trait-based-for-now)), so v1 is **handle-based**
rather than trait-based. `Container` is, however, now a `mv struct :
Control` whose `measure(BoxConstraints)` / `set_frame` / `intrinsic_size`
delegate to the SoA engine — see [Container as a Control](#container-as-a-control)
— and every native leaf (`Window`/`Text`/`Button`/`CheckBox`/`TextBox`) is an
`mv struct` conforming to `Control` too (STRUCT_PLAN_3 Phase R, tranche 4).

```
import System
import System::Controls

pub func main = () {
	var Window win = Window("Nomen Todo", 400, 500)
	var Text title = Text(win)
	var CheckBox cb0 = CheckBox(win)
	var TextBox input = TextBox(win)
	var Button add_btn = Button(win, "Add")

	// Add child controls to a 2-column grid; no coordinates, no y-flipping.
	var Container grid = Grid(2, 8)
	grid.padding = 16
	grid.add(title.handle, 0, 30, 2)     // span 2 → full-width row
	grid.add(cb0.handle, 0, 24, 2)
	grid.add(input.handle, 0, 24, 1)     // col 0 of last row
	grid.add(add_btn.handle, 0, 32, 1)   // col 1 of last row
	grid.layout(win)                      // measure + arrange + apply (flips y)

	if grid.contains(add_btn.handle, win.click_x(), win.click_y()) { ... }
}
```

What `Container` provides:

- **`Grid(cols, spacing)` / `VStack(spacing)` / `HStack(spacing)` / `ZStack()`** factory
  functions returning a `Container`.
- **`add(handle, w, h, span)`** / **`add(handle, w, h, span, grow)`** /
  **`add(handle, w, h, span, grow, align)`** / **`add(handle, w, h, span, grow, align, shrink)`** —
  append a leaf control by its native handle. `w`/`h` of `0` mean "fill" on the
  cross axis (and "no intrinsic opinion" on the main axis, where `grow` then
  absorbs the surplus); `span` is the grid column count (use `1` for stacks).
  `grow` (default `0`) is the flex weight for sharing surplus space on the
  parent's main axis; `align` (default `ALIGN_STRETCH`) is the cross-axis
  alignment (`ALIGN_START`/`ALIGN_CENTER`/`ALIGN_END`/`ALIGN_STRETCH`);
  `shrink` (default `0`, the original "hold at intrinsic size" behaviour) is
  the flex weight for sharing a **deficit** when the children's main-axis total
  exceeds the available space. The trailing params default, so existing 4/5/6-arg
  `add` calls keep working.
- **`add_kind(handle, w_kind, w_val, h_kind, h_val, span, …)`** /
  **`add_to_kind(parent, handle, w_kind, w_val, h_kind, h_val, span, …)`** —
  append a leaf with an explicit per-axis size kind: `w_kind`/`h_kind` are
  `LEN_*` constants (`LEN_AUTO`/`LEN_FIXED`/`LEN_PERCENT`/`LEN_FILL`, matching
  the `LayoutLength` enum case order in `Geometry.nm`); `w_val`/`h_val` are the
  pixel count for `LEN_FIXED` or the percent numerator (0–100) for `LEN_PERCENT`
  (ignored for `LEN_AUTO`/`LEN_FILL`). The legacy `add(handle, w, h, …)` is the
  special case where non-zero `w`/`h` map to `LEN_FIXED` and `0` maps to
  `LEN_AUTO`. Use `add_kind` for `LEN_PERCENT` (e.g.
  `add_kind(0, LEN_PERCENT, 50, LEN_FIXED, 30, 1)` asks for 50% of the cross
  axis and a fixed 30 px on the main axis) or for an explicit `LEN_FILL`.
- **`add_len(handle, w, h, span)` / `add_to_len(parent, handle, w, h, span)`** —
  the ergonomic form of `add_kind`: pass `LayoutLength` enum values directly
  (`add_len(handle, LayoutLength.percent(50), LayoutLength.fixed(30), 1)`).
  The aarch64 codegen gap that used to block this (16-byte enum-with-data
  values weren't passed by value across the call ABI) is fixed — enums with
  associated data now use the same pass-by-address convention as structs on
  every call path (plain functions, struct methods, inline methods). Verified
  on both backends in `test/layout.test.ts` and
  `test/enum.test.ts`.
- **`add_to(parent, handle, w, h, span)`** — append a leaf under an explicit
  parent node (returned by one of the `add_*` container helpers below); accepts
  the same optional `grow`/`align`/`shrink` trailing params as `add`.
- **`add_vstack/add_hstack(parent, spacing, span)` / `add_grid(parent, cols, spacing, span)` /
  `add_zstack(parent, span)`** — append a **nested** container under `parent`,
  returning the new node's index so children can be added to it. `root_index()`
  yields the top-level parent. This makes the tree composable without the trait
  model — the SoA `kinds` buffer is the tag, and `measure`/`arrange` already
  recurse through `first_child`/`next_sibling`.
- **`layout(win)`** — measures against the window's content rect (minus
  `padding`), arranges, and applies frames to every leaf, **flipping y against
  the content height internally** so callers never do coordinate math.
- **`contains(handle, cx, cy)`** — top-left-origin hit test (matches
  `click_x`/`click_y`).
- **`compute(w, h)`** + **`fmt_frame(i)`** — pure-math entry points for
  headless geometry tests (no native calls).
- **Hidden controls are skipped automatically** — a leaf whose native view
  `isHidden` takes no space, so toggling visibility and re-laying-out just works.
- **Flex (`grow`) + cross-axis alignment** — `VStack`/`HStack` distribute any
  surplus on their main axis between children weighted by `grow` (e.g. a button
  with `grow = 1` fills the remaining height/width), and position each child on
  the cross axis by `align` (`start`/`center`/`end`/`stretch`, default stretch =
  the original "fill the cross axis" behavior). The root stack fills its main
  axis to the available size so `grow` has surplus to absorb; nested stacks get
  the same treatment automatically because `arrange` runs recursively. Defaults
  preserve the old layout, so every existing `add`/`compute` result is unchanged.
- **`shrink` (deficit distribution) + `percent` / explicit `LEN_*` sizing** —
  the mirror of `grow`: when the children's main-axis total exceeds the
  available space, the deficit is shared between shrinkable children weighted by
  `shrink` (default `0`, so by default children hold at their intrinsic size and
  the overflow surfaces as before; an over-weighted sibling is floored at 0
  rather than dragging others negative). Per-axis requested size is now stored
  as a `(kind, value)` pair mirroring the `LayoutLength` enum
  (`LEN_AUTO`/`LEN_FIXED`/`LEN_PERCENT`/`LEN_FILL`); the legacy `add`/`add_to`
  helpers translate their int `w`/`h` (`0` → auto, non-zero → fixed), and
  `add_kind`/`add_to_kind` accept any case directly so a child can ask for, say,
  `LEN_PERCENT 50` of the cross axis. `LEN_PERCENT` resolves to `p%` of the
  bounded axis (0 on an unbounded axis, where `grow`/`shrink` keep driving the
  layout).

Children flow left→right, top→bottom; a child whose `span` won't fit in the
remaining columns wraps to the next row. `ZStack` overlaps its children (each
gets the stack's full frame; the stack sizes to its largest child). Geometry is
validated by `test/layout.test.ts` (vstack, hstack, zstack, grid
span/row/mixed, nested stacks/grids, **grow/align distribution, shrink deficit
distribution, and `LEN_PERCENT`/explicit `LEN_*` sizing**).

### Why handle-based, not trait-based (for now)

Every native control is an `mv struct` carrying a `uint64 handle`, and the
y-flip needs the window's content height — both are handle-level concerns. The
earlier compiler blockers (vtable dispatch, `HandleBuffer<Trait>` storage, generic-trait
conformance) are all closed. But a full `Container : Control` /
`Array<Control>` **object-tree** rewrite — where leaves are `Control` objects
slotted into the container — turned out to be blocked by **Nomen's ownership
model**, not by missing compiler features. Attempting it surfaced a stack of
compounding, verified obstacles:

1. **No trait↔int coercion outside generics.** `Widget as int` and
   `int → Widget` are both rejected in non-generic code; the T↔int coercion
   only happens _inside_ generic containers (`List<T>`/`HandleBuffer<T>`) via
   return position. So trait-typed child storage can't be hand-rolled — it must
   go through a generic container.
2. **Generic trait collections are mv.** `List<Control>` / `Buffer<Control>`
   monomorphize to `HandleBuffer<Control>`, which frees every element on
   destroy. There is **no non-mv (borrowed) heterogeneous collection**, so
   the spec's `add(Control child)` borrowed model is inexpressible.
3. ~~**`mov Trait` params are rejected.**~~ **CLOSED** (STRUCT_PLAN_3 B4).
   In the pre-`mv` era a `mov Trait` parameter was rejected outside
   generics ("mov is only allowed for class types"); it only worked as
   `mov T` inside a generic. Trait-typed positions now hold boxed handles,
   and `mv Control` is an accepted parameter form ("mv is only allowed for
   class, trait, or mv struct types") — it transfers ownership of the box
   (boxing owns: the donor binding is invalidated, and a borrowed value
   cannot be moved in).
4. ~~**No generic methods.**~~ **CLOSED**: a method can declare its own type
   parameters.
5. **No downcasting.** Retrieving `var Control c = container.at(i)` yields the
   boxed trait handle; you can't call `Text.set_text` / `CheckBox.set_hidden`
   on it. So once the container owns a leaf, the app's interactive mutation
   pattern (the todo app toggles `cb3`/`input` _after_ layout) is unreachable.

(1) and (2) together still mean there's no way to hand a heterogeneous
set of native controls to a trait container from application code without
surrendering ownership — the container's mv storage frees what it holds, and
`add(mv control)` invalidates the app's binding (with obstacle (3) closed,
that `mv` signature now parses; it just can't express the borrowed model the
app needs); (5) means even re-fetching by index couldn't reach the concrete
type's methods afterward. This is ownership-model territory, not library work —
it needs a language change (a non-mv trait collection and/or downcast).

So v1 stores child handles in flat `Buffer<int>` arrays (structure-of-arrays,
mirroring the legacy `Layout.nm`) and applies frames via a native
`apply_frame(handle, …)` helper. The measure/arrange **algorithm** is identical
to what the trait version will use, so migrating later only swaps the
storage/dispatch shim, not the math.

### Container as a Control

Although the full object-tree is blocked, `Container` **does** conform to
`Control`: it is now an `mv struct : Control` whose trait entry points delegate to
the existing SoA engine (`measure(BoxConstraints)` runs the recursive measure
and returns the resolved `Size`; `set_frame(x,y,w,h)` arranges the subtree into
the rectangle; `intrinsic_size` measures against unbounded space). The
handle-based `add` API and the SoA internals are unchanged, so a `Container`
can be driven polymorphically as a `Control` (passed to a `Control`-taking
function, stored in a `HandleBuffer<Control>`, dispatched through the vtable)
without disturbing the app or the layout tests. `Button`, `CheckBox`, and
`TextBox` were brought into conformance too (`Window`/`Text` already were), so
every control in the layer is a `Control`; their `intrinsic_size`/`measure`
reuse a shared `native_intrinsic(handle)` FFI (in `Container.nm`). Verified on
both backends by `test/traits.test.ts` ("Container dispatches measure
through a Control receiver", under audit) — the call routes through the
`Control` vtable into `Container.measure` and returns the correct `Size`.

> Note: `Container.nm` lives in trusted core, so its runtime-indexed
> `Buffer.load_int`/`store_int` calls do not trip the "constraint cannot be
> verified" rule (`check_function_call.ts:585`) that broke the old
> index-juggling app code.

## Core principles

1. **Constraints down, sizes up.** A parent hands each child a `BoxConstraints`
   (min/max for both axes). The child hands back a `Size`. This is the measure
   phase.
2. **Frames down.** Once the root size is known, the engine walks top-down and
   assigns each node a concrete `Frame` (x, y, width, height). This is the
   arrange phase.
3. **Intrinsic sizes are queries.** Any control can be asked "given unbounded
   space, what's your natural size?" — an image reports its pixel dimensions, a
   text reports its unwrapped length, a container reports the tightest fit of its
   children. This lets parents make decisions ("this text is too wide, wrap it").
4. **Layout params live on the edge.** `grow`, `shrink`, `width: .percent(50)`,
   `align: .center` are properties of **how a child sits in its parent**, declared
   when the child is added. A leaf control has no opinion about how it should
   flex; the parent does.
5. **The control tree is the layout tree.** No separate layout-node graph.
   Containers are themselves controls whose `measure` calls `measure` on children.
   Parent-to-child only — no back-pointers, no cycles.
6. **Incremental relayout.** When a control's content changes (text updated,
   image loaded), it marks itself dirty. The engine propagates the mark upward
   (via `parent_of` on our arena-backed tree), remeasures only the dirty subtree,
   and rearranges only the affected branch.

## Data types

```
// ── Geometry ──

pub struct Size {
    pub var int width = 0
    pub var int height = 0
}

pub struct Frame {
    pub var int x = 0
    pub var int y = 0
    pub var int width = 0
    pub var int height = 0
}

pub struct Insets {
    pub var int top = 0
    pub var int right = 0
    pub var int bottom = 0
    pub var int left = 0
}

// ── Constraints (flow DOWN) ──

const int INFINITY = 2147483647

pub struct BoxConstraints {
    pub var int min_width = 0
    pub var int min_height = 0
    pub var int max_width = INFINITY
    pub var int max_height = INFINITY

    pub func tighten_width = (self, int min, int max, out BoxConstraints) {
        var BoxConstraints c = self
        c.min_width = self.min_width
        if min > c.min_width { c.min_width = min }
        c.max_width = self.max_width
        if max < c.max_width { c.max_width = max }
        return c
    }
    pub func tighten_height = (self, int min, int max, out BoxConstraints) { /* mirror */ }

    pub func clamp_width = (self, int value, out int) {
        if value < self.min_width { return self.min_width }
        if value > self.max_width { return self.max_width }
        return value
    }
    pub func clamp_height = (self, int value, out int) { /* mirror */ }

    pub func is_width_bounded = (self, out bool) { return self.max_width < INFINITY }
    pub func is_height_bounded = (self, out bool) { return self.max_height < INFINITY }
}

// ── Requested size (user-facing, on LayoutParams) ──

pub enum LayoutLength {
    case auto                     // size to content (intrinsic measurement)
    case fixed(int pixels)        // exact size
    case percent(int numerator)   // numerator/100 of available space (e.g. 50 = 50%)
    case fill                     // fill all available space (same as grow=1)
}

pub enum Alignment {
    case start
    case center
    case end
    case stretch
}

// ── Per-child layout parameters ──

pub struct LayoutParams {
    pub var LayoutLength width = .auto
    pub var LayoutLength height = .auto
    pub var int grow = 0           // flex weight for distributing surplus space
    pub var int shrink = 0         // flex weight for distributing deficit
    pub var Alignment align_self = .stretch   // cross-axis alignment override
}

// Sensible defaults so most children just work
const LayoutParams DEFAULT_PARAMS = [ width = .auto, height = .auto, grow = 0, shrink = 1, align_self = .stretch ]
```

## The Control trait

```
pub trait Control {
    // Given these constraints, report the size you want to be.
    // Must satisfy min_width ≤ result.width ≤ max_width (ditto height).
    func measure = (self, BoxConstraints constraints, out Size)

    // Apply a concrete rectangle. For native controls this calls setFrame:
    // on the platform handle. For containers this also arranges children.
    func set_frame = (ref self, int x, int y, int width, int height)

    // What size would you be with unbounded space? (Used by parents to
    // decide wrapping, scrolling, etc. Default: call measure with infinity.)
    func intrinsic_size = (self, out Size)
}
```

## The algorithm

### Measure phase (constraints down, sizes up)

```
func measure_subtree = (Control node, BoxConstraints c, out Size) {
    return node.measure(c)
}
```

A container's `measure`:

1. Compute child constraints by tightening the parent's constraints according
   to the container's own rules (subtract padding, enforce stack-axis limits).
2. For each child, resolve `LayoutParams.width` / `.height` against the available
   space:
   - `.auto` → pass through the available constraints (child picks its size)
   - `.fixed(n)` → clamp to exactly n
   - `.percent(p)` → `available * p / 100`, clamped
   - `.fill` → set both min and max to the full available size
3. Call `child.measure(child_constraints)` for each child.
4. Combine child sizes: sum along the main axis, max along the cross axis.
5. Apply the container's own insets (padding).
6. Clamp to incoming constraints and return.

### Arrange phase (frames down)

```
func arrange = (Control node, Frame f) {
    node.set_frame(f.x, f.y, f.width, f.height)
}
```

A container's `set_frame`:

1. Store own frame.
2. Compute the content rect: own frame minus insets.
3. Walk children, distributing space:
   - Start with each child's measured size.
   - If total < content and children have `grow > 0`: distribute the surplus
     weighted by `grow`.
   - If total > content and children have `shrink > 0`: distribute the deficit
     weighted by `shrink`.
4. For each child, compute its cross-axis position from `align_self` (or the
   container's default alignment), and its main-axis position from the running
   offset plus spacing.
5. Call `child.set_frame(child_x, child_y, child_w, child_h)`.

### Width-affects-height (text wrapping)

Under the 8px/char, no-wrapping assumption, a single measure pass suffices.
When wrapping is added, containers whose children's height depends on their
width do a two-step measure:

1. Measure with unbounded height to get the "natural" height at the available
   width.
2. If the natural height exceeds the max-height constraint, remeasure with a
   tighter width (binary-search or fixed-step).

The `BoxConstraints` / `Size` model handles this naturally — only the leaf
`Text.measure` changes. Containers just pass constraints through and read sizes
back.

## Per-container rules

### Block

A single-child rect with optional padding. `measure`: passes constraints minus
insets to the child, returns child size plus insets (or a fixed/percent size
from its own params). `set_frame`: forwards content rect to child.

### VStack (vertical stack)

Main axis = vertical, cross axis = horizontal.

- **Measure**: each child gets the parent's width constraints (minus padding) and
  unbounded height. Sum child heights, add `spacing × (n-1)`. Width = max child
  width. Clamp.
- **Arrange**: children top-to-bottom. Surplus height distributed by `grow`.
  Cross-axis position from alignment.

### HStack (horizontal stack)

Mirror of VStack. Main axis = horizontal.

### ZStack (overlap)

Children stack on top of each other (like CSS z-index).

- **Measure**: width = max child width, height = max child height.
- **Arrange**: every child gets the full frame (minus alignment offset).

### Grid

Fixed column count `cols`.

- **Measure**: column width = `max_width / cols`. Each child measured with its
  column width and unbounded height. Row height = max child height in that row.
  Total = sum of row heights + gaps.
- **Arrange**: child `i` → row `i / cols`, col `i % cols`. Position at
  `(x + col × col_width, y + cumulative_row_height)`.

### Scrollable

`Scrollable` wraps NSScrollView (macOS; UIScrollView is deferred with the other
iOS stubs). It is a normal framed control — it sits in a Grid cell via
`set_frame` — but its children live on a **document view**, which changes three
things about the coordinate story:

1. **Document view vs content view.** Children are added to the scroll view's
   `documentView`, not the window's contentView. The control constructors all
   take a `Window` and `addSubview:` onto its `contentView`, so `Scrollable`
   generalizes the `Sheet.content_window()` trick: the document view is an
   NSView subclass (`NomenDocumentView`) that answers `-contentView` by
   returning _itself_, and `content_window()` hands back a `Window`-shaped
   value naming it. Constructors and `Container.layout` then work unchanged.

2. **y-flip.** `Container.layout` flips y against the parent height it reads
   from `content_height()` — which, on the `content_window()` value, is the
   _document_ frame height. The document view stays **unflipped** (AppKit
   bottom-left origin), so the existing flip math is exactly right and the
   engine needs no new coordinate mode. One consequence: NSScrollView initially
   shows the bottom-left corner of an unflipped document, so `scroll_to_top()`
   exists and demos call it once after the first layout.

3. **Content size reporting.** The flip needs the document height to equal the
   laid-out content height _before_ frames are applied. The flow per relayout
   pass is therefore: measure the content grid with unbounded height
   (`content_grid.measure(BoxConstraints)`), `scroll.set_content_size(w, h)`,
   then `content_grid.layout(content)`. `set_content_size` clamps the height
   UP to the viewport: an unflipped document shorter than its clip view sits
   at the clip's _bottom_, so a short list would render bunched at the bottom
   of the scroll region — filling the viewport keeps the content top-anchored
   (and drops the scrollbar). This keeps `Container` untouched; a future
   trait-based layout would fold the sizing into measure.

**Hit testing.** Click coordinates arrive in window space; laid-out child
rectangles live in document space. The two differ by the scroll offset and the
clip view's own origin, so a raw click mis-hits as soon as the content
scrolls. `content_click(scroll, cx, cy)` (a free function beside the struct —
a raw-block-backed method returning a tuple fails the checker's
destructuring; `native_intrinsic` set the free-function precedent) does the
translation, and the todo demo's `on_right_click` handler uses it before its
checkbox hit-test. The gallery only polls the offset into its status line.

## The App run loop

`Window.run` is the framework-owned event loop — the WinForms/Swift shape.
An app declares a struct conforming to `App` (core/System/Controls/App.nm),
builds its controls in `#init`, and hands the whole thing to the window:

```
pub func main = () {
	var Window win = Window("Todo", 400, 500)
	var TodoApp app = TodoApp(win)
	win.run(mv app)
}
```

`run` owns everything the manual loops used to carry in `main`: the event
pump (`process_events` internals + the per-pump autorelease pool), resize
detection, the relayout of the registered roots, and teardown (the app is
consumed — controls release, buffers free — when the loop exits). The app
implements two hooks:

- **`start(ref self, ref Window win)`** — called once, after the app has
  been moved into its final storage but before the window is shown.
  Register layout roots here: `win.set_content(ref grid)` for the window's
  root container, `todos_grid.set_document(scroll.handle,
  scroll.doc_handle())` to give a Scrollable its document grid, and
  `pane_grid.set_pane(pane_window.handle)` for a pane root (a grid laid
  into a Tabs page or SplitView pane). The
  registration stores ADDRESSES, which is why it happens in `start` and not
  `#init` — the app is moved once into `run`, and fields borrowed before
  the move would dangle.
- **`frame(ref self, ref Window win, FrameEvents ev)`** — every iteration.
  `ev.click` is 1 (left) / 2 (right) on the frame that pumped a mouse-down
  with `ev.click_x/y` in window coordinates; `ev.resized` + `ev.width/
  height` report content-rect changes. Value polling (slider → progress
  mirrors) and click hit-testing (`Container.contains`) live here —
  registered handlers (`on_click` and family, docs/HANDLERS.md) dispatch
  before `frame`, and pane relayouts are framework work (registered pane
  roots re-lay with each relayout pass).

On each content-rect change the framework re-runs, in order: the root
container's `layout`, then every registered Scrollable's document dance
(measure unbounded → `set_content_size` → `layout`, plus a one-time
`scroll_to_top` on the first post-show pass — the `layout_page`/
`layout_scroll_content` helpers the demos used to carry), then every
registered pane root's layout (tab pages / split panes re-frame when the
pass frames their host view — the app cannot know the moment, so
registration hands the timing to the run loop). A dynamic
content change (a todo added) can re-run the dance directly:
`nomen_scroll_thunk(ref todos, scroll.handle, scroll.doc_handle(), win, 0)`
— one `ref` borrow + scalar handles.

### The aliasing rule shapes the App style

A call may not hold two `ref` borrows of the same owner, and every field
borrow's owner is the app. So `self.page.set_content(ref self.page_grid)`
is rejected (receiver + argument both borrow `self`) — the registration is
therefore **grid-side with scalar handles**
(`page_grid.set_document(scroll.handle, scroll.doc_handle())`), and
composite wiring (`num.add_to(ref grid, …)`) happens in `#init` while the
controls are still LOCALS, moved into fields afterwards. Inside `frame`,
single-borrow statements (`self.bar.set_value(…)`) and scalar arguments
(`grid.contains(handle, x, y)`) are the norm; when two fields must meet,
borrow one and pass the other by value or as handles
(`nomen_scroll_thunk(ref self.todos, self.scroll.handle, …)`).

Handlers-as-methods (the `ref self` receiver) is what makes this livable:
app state — every control — is reachable from a hook without lambda
captures, and capturing a control would MOVE it (CLOSURE.md).

`Window.process_events` + the manual `while` loop remain available (and
`Container.set_resize_callback` with them) for tests and scripts that pump
by hand; the demos are all App-shaped.

### Click events

`on_click` is the way: hand a control one of your app's methods, and the
framework calls it — with the app's own `ref self` — every frame the
control's native click record surfaces:

```
pub func #init = (ref self, Window window) {
	var alert_btn = Button(window, "Alert")
	alert_btn.on_click(self.show_alert)
	self.alert_btn = mv alert_btn
	...
}

func show_alert = (ref self, ref Window win) {
	var int choice = self.alert.run()
	self.status.set_text("alert: button \{choice}")
}
```

A handler is a method of the struct that registers it, taking `(ref self,
ref Window win)`. `self.show_alert` names the method without calling it:
nothing is captured — the run loop lends that same `self` when the click
arrives — so the handler reads and mutates app state freely.

Registration is an ordinary runtime call, so it goes wherever it makes
sense: in `#init` (on a local the method then moves into a field, as above,
or on `self.<field>`), in `start`, inside another handler, in a branch.
Registering again replaces the control's handler, and `.on_click(null)`
removes it. The one rule: the control must be — or end up in — a field of
the registering struct, because dispatch reaches it through that field.

A closure works too, for a short handler: `self.btn.on_click(func () {
self.count += 1 })`. Its body becomes a hidden method, so it follows the
same rules — no parameters, and nothing captured but `self` and the
dispatch `win` (copy what you need into fields).

Underneath, the button-family controls (`Button`, `CheckBox`, `Radio`,
`Toggle`, and composites over them) arm a shared native target/action at
construction (`nomen_control_arm_clicks` — one target object per process;
the action records the sender's view pointer, which IS the Nomen handle,
into a ring queue). The desugar's drain pops that ring per registered
handle; non-button controls arm a click gesture recognizer on their first
dispatch. `was_clicked` remains as the low-level ring primitive
(edge-triggered per control — true exactly once per click), for manual
loops and composite-internal edge cases; a record consumed by a
registered arm never reaches a poll.

`FrameEvents.click`/`click_x`/`click_y` are unchanged and remain for
coordinate-driven and manual-loop cases.

Right-click is the window-level event family: register it on a container
field and the framework dispatches it on the frame that pumped a
right-mouse-down — the same edge `FrameEvents.click` reports as 2:

```
self.todos.on_right_click(func () {
	var [tx, ty] = content_click(self.scroll, win.click_x(), win.click_y())
	if self.remove_todo_at(tx, ty) {
		self.redance(ref win)
	}
})
```

The record carries no hit target (it is one edge per pump, not per
control), so every registered arm sees it and the HANDLER disambiguates:
read the click through the dispatch window (`win.click_x()`/`click_y()` —
the same values `FrameEvents` carries), translate into document space with
`content_click` for scrollable-hosted children, and hit-test with
`Container.contains`. The drain is `Container.take_right_click`; a
right-click that hits nothing simply hit-tests to no row.

### The raw mouse tier: on_mouse_down

`on_mouse_down` is the exhaustive form — EVERY button, the click count,
and the modifiers, through one registration:

```
self.rows.on_mouse_down(func () {
	if win.mouse_button() == 3 {          // 1 left, 2 right, 3 middle, 4+ extras
		if win.mouse_click_count() == 2 { // double-click
			if win.mouse_modifiers() == 1048576 { // 0x100000 = Command
				self.open_in_new_tab(...)
			}
		}
	}
})
```

The record rides the dispatch window: `win.mouse_button()` (1-based, 0 on
a quiet frame), `win.mouse_click_count()` (AppKit click count — 2 is a
double-click), `win.mouse_modifiers()` (device-independent bits: Command
= 1048576, Option = 524288, Control = 262144, Shift = 131072), and
`win.click_x()`/`click_y()` for the position. The drain is
`Container.take_mouse_down`; the record is window-level and broadcast
like the right-click record, and the arm filters. `on_right_click` is
exactly this tier sugared for button 2. `FrameEvents` carries the same
record for the `frame` form (`mouse_button`/`mouse_click_count`/
`mouse_modifiers`) — `click` remains the left/right compat view.

### Scroll: on_scroll

Scroll is continuous input, not a click: the edge means "this frame
scrolled", and the magnitudes are the payload. Register on a Scrollable
and read the deltas off the dispatch window:

```
self.scroll.on_scroll(func () {
	var int dy = win.scroll_dy()   // positive scrolling up/away
	if dy > 0 {
		self.zoom = self.zoom + dy
	}
})
```

The deltas accumulate across each frame's pump (a trackpad frame sums
every small event, momentum included) and expire with the frame — the
same per-frame record as the mouse family. `FrameEvents.scroll_dx`/
`scroll_dy` carry the same values for `frame`.

### Keyboard: on_key_down / on_key_up

Keyboard events are the same window-level pattern — every registered arm
sees every key, and the handler filters:

```
self.grid.on_key_down(func () {
	if win.key_code() == 49 {           // Space
		if win.key_repeat() == false {  // first press only
			self.toggle_play()
		}
	}
})
self.grid.on_key_up(func () {
	if win.key_up_code() == 36 {        // Return
		self.commit()
	}
})
```

`win.key_code()` is the hardware keycode (Space = 49, Return = 36,
Delete = 51, Esc = 53, arrows = 123–126, letters a…z = 0–25),
`win.key_modifiers()` the same flag bits as the mouse record,
`win.key_repeat()` true while a held key auto-repeats (filter it for
first-press-only shortcuts), `win.key_up_code()` the matching up event.
`FrameEvents.key_code`/`key_modifiers`/`key_repeat`/`key_up_code` carry
the same record for `frame`.

**Text entry does not flow through these** — a TextBox's typing arrives
through `on_input` (the field editor), which is the right event for
editors. `on_key_down`/`on_key_up` are for shortcuts and raw key handling.

### Pointer moves: on_mouse_move

Hover, cursors, tooltips: `on_mouse_move` fires on any frame whose pump
saw a pointer move or drag, and the handler reads the position off the
dispatch window:

```
self.grid.on_mouse_move(func () {
	var [mx, my] = [win.mouse_x(), win.mouse_y()]
	var int hovered = -1
	var i = 0
	while i < self.handles.length; i += 1 {
		if self.todos.contains(self.handles.at(i), mx, my) {
			hovered = i
		}
	}
	self.status.set_text(hovered == -1 ? "" : "\{hovered}")
})
```

The record is per-frame (-1 on a frame with no movement) — the same
expiring-edge shape as every family. Moves are delivered only because the
window opts in (`setAcceptsMouseMovedEvents`): `run` arms it before the
loop, and manual-loop apps call `win.arm_mouse_moves()` once.
`FrameEvents.mouse_x`/`mouse_y` carry the same record for `frame`.

### Double-clicks: on_double_click

`on_double_click` is the list-row "open" gesture — the sugar over the
mouse-down record (left button, click count 2). Window-level and
broadcast: every registered arm sees the edge, and the handler resolves
what was opened through the dispatch window (the same hit-test shape as
the hover example above):

```
self.rows.on_double_click(func () {
	// hit-test win.click_x()/click_y() against the row handles
})
```

`on_mouse_down` remains the raw tier — it sees the same double-click with
the full record (button, count, modifiers) and both arms run.

### Window lifecycle: on_resize and close_requested

`on_resize` fires on the frame whose content rect changed — the framework
has already re-laid-out the registered roots, so the handler re-lays-out
whatever app-owned geometry remains and reads the new size through
`win.resize_width()`/`resize_height()` (the CONTENT rect — the same
values `FrameEvents.width`/`height` carry):

```
self.grid.on_resize(func () {
	self.panes.relayout(win.resize_width(), win.resize_height())
})
```

Tab pages and split panes don't need this handler at all: register their
grids as pane roots (`pane_grid.set_pane(pane_window.handle)`) and the
relayout pass re-lays them — see "The App run loop" above.

`close_requested` is the unsaved-changes interception. The red button's
native close is refused by the framework and routed to the app on the
next frame; returning false declines (the window stays, and a later
request consults again), returning true closes:

```
func close_requested = (ref self, ref Window win, out bool) {
	if self.unsaved_changes {
		self.prompt_save()
		return false
	}
	return true
}
```

Programmatic `win.close()` is FORCED — it bypasses the interception, so
handlers closing their own window (and tests) never trip it. Frame time
rides `FrameEvents.dt` (`win.dt()`): milliseconds since the previous
frame, 0 on the first — the animation clock.

### Upward events (composite → app)

A composite can raise its own events. The composite declares the API — an
enrollment method storing the dispatch id, mutators that raise a pending
flag, and a `tick` that forwards the app down (Pagination is the shipped
example, docs/HANDLERS.md Stage 3):

```
mv struct MyPager {
	var int page_change_id = -1
	var bool page_change_pending = false

	pub func on_page_change = (ref self, int id) {
		self.page_change_id = id
	}

	pub func tick = (ref self, ref App owner, ref Window win) {
		if self.page_change_pending && self.page_change_id >= 0 {
			owner.run_handler(self.page_change_id, ref win)
		}
		self.page_change_pending = false
	}
}
```

The app enrolls once in `start` — the forward is the desugar's job:

```
pub func start = (ref self, ref Window win) {
	self.pager.on_page_change(func () {
		self.status.set_text("page \{self.pager.page}")
	})
}
```

The registration hoists the handler onto the app, synthesizes its
`run_handler` override, and appends the per-frame owner forward
(`self.pager.tick(ref self, ref win)`) to the app's synthesized dispatch
pump — the app never writes the forwarding call. The composite's
`owner.run_handler(id, ref win)` callback is one vtable hop into the
handler — the borrow flows down per call, nothing is stored, nothing
outlives the tick. For apps that don't need the event, plain value polling
(`self.pager.page`) stays the tier-1 form.

### Focus, blur, and input

Text controls carry three more events (docs/HANDLERS.md, "Registered
control events"):

```
pub func start = (ref self, ref Window win) {
	self.field_a.on_focus(func () { self.status.set_text("editing a") })
	self.field_a.on_blur(func () { self.status.set_text("left a") })
	self.field_b.on_input(func () { self.status.set_text(self.field_b.get_text()) })
}
```

`on_focus` / `on_blur` are edges of the window's first responder (a
handoff fires the old control's blur and the new control's focus in the
same frame; editing a text control maps the field editor back to the
control). `on_input` fires once per text change — the field editor writes
through to the control's value while typing, so each keystroke is one
edge. Pull, don't push: read the new state inside the handler
(`self.field_b.text()`) — events carry the edge, the control carries the
state.

The single-line fields (TextBox, SecureField, SearchField) also emit
`on_submit` — the user committed the field with Return:

```
self.search.on_submit(func () {
	self.status.set_text("search: \{self.search.get_text()}")
})
```

User-driven only (programmatic `set_text` stays silent), and the handler
reads the committed text through the control's `get_text()` — same
pull-don't-push shape. TextView stays out: Enter is a newline there.

### Selection: `on_select`

Every selection-bearing control emits `on_select` — Select, Segmented,
ComboBox (`selected_index()`), Tabs, ListView, Table, OutlineView
(`selected_row()`). The handler runs on the frame after the selection
changed; the body pulls the new position from the control:

```
self.combo.on_select(func () {
	self.status.set_text("picked \{self.combo.selected_index()}")
})
```

Two feeds share one record. The action family (Select / Segmented /
ComboBox) fires on USER selection only — programmatic `set_selected`
stays silent. The delegate family (Tabs / ListView / Table / OutlineView)
observes programmatic selection too, so a pre-selection in `#init` fires
on the first frame. Value polling (`selected_index()` in `frame`) keeps
working beside the handlers — the poll reads state, the handler consumes
an edge.

### Dynamic trees: `List<MyRow>` self-handling rows

Rows in a list dispatch like field-hosted composites. A `List<MyRow>` field
on the app joins the dispatch: each frame, the app's `handle_events` walks
the list and runs every row's own arms — in place, through the ELEMENT
BORROW:

```
ref MyRow row = self.rows.at(i)
row.handle_events(ref win)
```

The element borrow binds the SLOT (lowered to the list's `slot_ptr`), so a
row's handler mutations persist across frames, and app code can borrow a
row directly (`ref MyRow row = self.rows.at(0); row.poke()`). The borrow
is policed by the ordinary rules: any `ref self` call on the list (push /
pop / set — anything that may resize or displace the slab) invalidates it,
and it dies with its binding. A `ptr T` return is a bare machine word on
both backends, so the lowering is a pointer pass-through.

## Custom drawing: Canvas, Font, Clipboard

`Canvas` is a control you draw on yourself. Drawing goes into an offscreen
bitmap at the window's scale (so `pixel(x, y)` can read it back, which is
how the tests check it) and shows at the next `invalidate()` or
`invalidate_rect(...)`. `clear`, `fill_rect` and `draw_text` take 0xRRGGBB
colors; `draw_text` draws one line in a `Font`, bold and italic by named
argument. `Font(name, size)` falls back to the system monospaced font when
the name isn't installed, and `Font.monospace(size)` asks for it directly;
`cell_width`, `cell_height` and `ascent` are whole-point cell metrics for
monospaced grids (text drawn at x lands on the grid: kerning makes every
glyph advance exactly one cell, and ligatures are off).

Input queues on the canvas and `take_event(ref ev)` drains it: key presses
(`CANVAS_KEY`, with the key code, modifiers, the typed `text` and
`base_text`, the key without its modifiers), mouse down / drag / up (with
the click count) and scrolling (`dx`/`dy` in points). A click makes the
canvas the first responder; `focus()` does it from code. Command-C/V/A
arrive as key events, so the owner decides what copy and paste mean;
`Clipboard.read_text()` / `write_text(text)` are the plain-text pasteboard.
`Window.open_url(url)` opens a URL the way the system does (a web page in
the browser, a file in its app).
A resize keeps the old pixels at the top left and sets `take_resized()`.

## Waiting loops: wait_for_events, watch_fd, wake

A manual loop normally polls: `process_events` returns at once, so the loop
spins at 100% CPU unless it sleeps. `win.wait_for_events(max_ms)` makes
every later `process_events` wait until something happens: an event, the
time limit (-1 for none), `Window.wake()` (safe from any thread), or input
on a file descriptor given to `win.watch_fd(fd)` (a pty, a socket, a
pipe). `run_continuously()` goes back to polling. `key_text()` /
`key_base_text()` give the last pumped key's characters for windows that
don't use a Canvas.

## TerminalView

`TerminalView` puts a `System::Term` terminal on a Canvas: it draws runs of
same-looking cells, the cursor (block, bar or underline; hollow without the
keyboard), inverse and dim text, and the selection, and redraws only the
rows the terminal reports changed. Keys and pastes are encoded the way
xterm does (`Terminal.encode_key` / `encode_paste`, bracketed paste when
the program asks) and wait in `take_output()` with the terminal's replies to
the program's queries. Drag selects (double-click a word, triple-click a
line), the wheel scrolls back (on the alternate screen it sends arrow keys
instead), Command-C/V copy and paste, Command-K clears the scrollback, and
Command-click opens the `http`/`https`/`file` URL under the pointer
(`url_at(col, row)` finds it, without the punctuation after it). A
program that turns on mouse reporting (modes 1000/1002/1003, SGR 1006) gets
the clicks, drags and wheel instead, encoded by `Terminal.encode_mouse`;
holding Shift still selects.
Colors, the palette, the font and the cursor style are settable, and
`take_title_changed()` / `take_bell()` report what the program asked for.
`set_cursor_blink(true)` blinks the cursor while the view has the keyboard
(a program can ask for a blinking or steady one itself with `CSI n q`);
typing and output restart the blink with the cursor shown. A loop that
waits for events passes `next_frame_ms()` to `wait_for_events` so it
wakes for the next blink (-1, no limit, when nothing is blinking).

`update()` handles the frame's input, fits the rows and columns to the view
and draws. To run a program, start it on a pty and call `run_pty` instead:
it reads the pty (a bounded amount per frame), updates, writes what was
typed, and resizes the pty when the grid changes. demos/terminal runs your
shell this way:

```
var term = TerminalView(win)
var p = Process("/bin/zsh", ["-l"])
var shell = p.spawn_pty(80, 24) !! return
win.watch_fd(shell.master_fd())
win.wait_for_events()
win.show()
var running = true
while running && win.is_visible() {
	var _ = Window.process_events()
	term.set_frame(0, 0, win.content_width(), win.content_height())
	running = term.run_pty(ref shell)
	win.wait_for_events(term.next_frame_ms())
}
```

## Invalidation & incremental relayout

Each control has a `dirty` flag and a reference to its parent (via `parent_of`
on the arena tree, or a `parent` field on heap-backed controls).

```
func mark_dirty = (ref Control node) {
    // Walk up the tree, marking ancestors dirty
    var int idx = node.id
    while idx != -1 {
        var Control n = tree.at(idx)
        n.dirty = true
        idx = tree.parent_of(idx)
    }
}
```

On relayout:

1. Start from the root (or the lowest dirty ancestor).
2. Remeasure the dirty subtree only.
3. If the subtree's size changed, mark the parent dirty and repeat.
4. Once sizes stabilise, walk the dirty branches and re-arrange.

This keeps relayout O(dirty subtree) instead of O(full tree) for common cases
(text change, image load, toggle visibility).

## Compositor

The compositor sits above the layout engine and manages the rendering pipeline:

```
┌──────────────────────────────────────────────────┐
│  Compositor                                      │
│  1. Layout: measure + arrange → tree of Frames   │
│  2. Render: walk frames, draw each control       │
│  3. Hit test: given (x,y), find the frontmost     │
│     control whose Frame contains the point        │
│  4. Animate: interpolate frames between states    │
│  5. Dirty tracking: only re-layout/repaint what   │
│     changed                                      │
└──────────────────────────────────────────────────┘
```

### Render order

ZStack children paint back-to-front. Other containers paint in child order.
The compositor maintains a dirty-rect list; only dirty regions are repainted.

### Hit testing

Given a touch/click at `(px, py)`, walk the frame tree front-to-back:

1. If `px` is outside the control's frame, skip.
2. For containers, test children in reverse order (frontmost first).
3. If a child claims the hit, stop.
4. If no child claims it, this control claims it.

This needs no platform code — it's pure rect math on the Frame tree.

### Animation

An animatable property (position, size, opacity) has a current value and a
target value. Each frame, the compositor interpolates: `current += (target -
current) × easing`. Layout runs against the interpolated values, producing
smooth transitions without the layout engine knowing about animation.

## Native control refactor (groundwork)

`Window` and `Text` must conform to `Control`:

- **Window**: already takes width/height at creation. Add `measure` (returns the
  content size), `set_frame` (calls `setFrame:` on the NSWindow/UIWindow handle),
  and expose the content-view handle so containers can add subviews.
- **Text**: decouple creation from framing. Don't hardcode `(10, 10, 200, 30)`.
  Default frame `0,0,0,0`; let layout drive it. Add `measure` returning
  `Size(text.length × 8, 8)` (v1 8px monospace assumption). Add `set_frame`
  calling `setFrame:` on the NSTextField/UILabel handle. Accept a parent-view
  handle so it can be added to any container view, not just the window's content
  view.
- Set a monospace font on `Text` so the 8px assumption is approximately honest.

## Container base

```
pub mv struct Container : Control {
    pub var Array<Control> children = Array<Control>()
    pub var Array<LayoutParams> params = Array<LayoutParams>()
    pub var Insets padding = Insets()
    pub var int spacing = 0
    pub var Alignment align = .start     // default cross-axis alignment for children

    pub func add = (ref self, Control child) {
        self.children = self.children.add(child)
        self.params = self.params.add(DEFAULT_PARAMS)
    }

    pub func add = (ref self, Control child, LayoutParams p) {
        self.children = self.children.add(child)
        self.params = self.params.add(p)
    }
}
```

`Container` should be heap-backed (a `mv struct` behind a stable address —
`Box<Container>` or a handle into an arena) so children mutate in place
during arrange without copies. Parent → child references only — no parent
back-pointers — to avoid reference cycles.

## Testing strategy

The test harness compiles to aarch64 and asserts on stdout. GUI rendering
cannot be verified headlessly, but the **layout math** can:

1. **Pure-math tests** (bulk). Build a tree, run layout with known constraints,
   print the resulting child frames (`x,y,w,h` via `Console.write`), compare
   against hand-computed values. Cover: each container in isolation, nesting,
   grow/shrink, percent sizing, min/max clamping, padding/spacing, alignment,
   Grid row/col math.
2. **Trait smoke test.** Verify `Array<Control>` stores heterogeneous controls
   and dispatches `measure` correctly.
3. **Native controls.** Build + link only. Verify rendering manually on macOS.

## Implementation phases

1. **Smoke test.** ✅ Skipped the trait route — `Container.nm` ships a
   handle-based v1 instead (see above). Trait smoke test is deferred to phase 9.
   **Trait polymorphic dispatch now works on both backends** (C + aarch64) and
   is runtime-tested in `test/trait_2.test.ts` — see
   [Trait dispatch](#trait-dispatch-polymorphic-calls).
2. **Geometry types.** ✅ Shipped as `core/System/Controls/Geometry.nm` — the
   flat `Size`/`Frame`/`Insets`/`BoxConstraints` structs, the `LayoutLength`/
   `Alignment` enums, and `LayoutParams` + a `DEFAULT_PARAMS` constant, all
   as specified in [Data types](#data-types). Compile + run on both `c` and
   `aarch64` backends (verified by `test/geometry_types.test.ts`). The
   compiler gaps that previously blocked them are closed (see
   [Geometry types (Phase 2) blockers](#geometry-types-phase-2-blockers)).
   Wiring them into the layout engine's measure/arrange math is the remaining
   library-side work — the math above is independent of the storage
   representation, so the handle-based v1 keeps working until that migration.
3. **Block + Spacer leaf.** ✅ Both shipped handle-based (no trait model
   needed). `Container.add_spacer` / `add_spacer_to` is a flexible empty leaf
   (handle 0) with a `grow`/`shrink` weight that absorbs main-axis
   surplus/deficit and pushes real controls apart. `Container.add_block` /
   `add_block_to` is a single-child container with insets (`KIND_BLOCK`):
   `measure` subtracts the padding from the constraints and returns the child
   size plus the insets; `arrange` forwards the content rect to the child
   (width/height-affects-padding tested on both backends in
   `test/layout.test.ts`). Both recurse through the SoA tree like the
   other containers, so the trait model isn't required for the layout math.
4. **VStack then HStack.** ✅ Implemented handle-based, with padding/spacing,
   fill semantics, **`grow` (flex) surplus distribution on the main axis, and
   cross-axis `align`ment** (`start`/`center`/`end`/`stretch`), **plus
   `shrink` (deficit distribution), `LEN_PERCENT`, and explicit `LEN_*`-driven
   sizing via `add_kind`/`add_to_kind`**. Per-axis requested size is now stored
   as a `(kind, value)` pair mirroring the `LayoutLength` enum
   (`LEN_AUTO`/`LEN_FIXED`/`LEN_PERCENT`/`LEN_FILL`); the legacy `add`/`add_to`
   helpers translate their int `w`/`h` (`0` → auto, non-zero → fixed), so
   existing `add`/`compute` results are unchanged (verified on both backends by
   `test/layout.test.ts`). Passing `LayoutLength` enum values
   directly (`add_len(handle, LayoutLength.percent(50), …)` /
   `add_to_len(parent, …)`) also ships now — the aarch64 enum-with-data
   call-ABI gap that blocked it is fixed; see
   [Layout features still owed](#layout-features-still-owed-now-unblocked).
5. **ZStack, then Grid.** ✅ Grid done (flow + column `span`); ZStack done
   (children overlap, each gets the stack's full frame, stack sizes to its
   largest child). Nested containers (VStack/HStack/Grid/ZStack inside any
   other) are also done via the `add_*` helpers — the SoA `kinds` buffer is the
   tag, so `measure`/`arrange` recurse through the tree without the trait model.
6. **Refactor Window/Text** to conform to `Control`. ✅ `core/System/Controls/Control.nm`
   now defines the `Control` trait (`measure` / `set_frame` / `intrinsic_size`), and both
   `Window` and `Text` declare `: Control` and implement it:
   - `Window.measure` / `intrinsic_size` report the content-view size
     (`content_width` × `content_height`); `Window.set_frame` calls `setFrame:` on the
     NSWindow/UIWindow handle.
   - `Text` stores its string (`text` field, updated by `set_text`), and `measure` /
     `intrinsic_size` return `Size(text.length × 8, 8)` under the v1 8px-monospace
     assumption; `Text.set_frame` calls `setFrame:` on the label. The `handle` is still
     exposed, so the existing handle-based `Container` API keeps working unchanged.
   - The handle-based `Container` itself is **not** yet `Container : Control` (that's the
     trait smoke test, phase 9); phase 6 only makes the native leaf controls trait-conformant
     so they can later slot into `Array<Control>` / `HandleBuffer<Control>`.
   - Enabling this surfaced a compiler gap in the import/dependency walker
     (`src/parse.ts:resolve_types_with_deps`): module-path imports whose module name doesn't
     match one of their own type names (e.g. `import System::Controls::Geometry`, which
     declares `Size`/`Frame`/`…`) were silently dropped, so `Window`/`Text` couldn't see
     `Size`/`BoxConstraints`. Fixed by expanding module-path imports to the module's declared
     types during dependency resolution (the `Control` trait's `Size`/`BoxConstraints`
     references now resolve correctly). Verified by `test/traits.test.ts` (runtime
     `Control` dispatch on both backends) and the existing `test/layout.test.ts` /
     `test/readme/readme.test.ts`.
7. **End-to-end sample.** ✅ `app/src/main.nm` (the todo app) builds and runs on
   **both** the C/macOS and aarch64 backends using a 2-column `Grid`. (The
   aarch64 path had been silently broken by a >8-param function overflowing the
   register-arg ABI — see
   [Smaller compiler bugs](#smaller-compiler-bugs-hit-while-building-v1); since
   fixed, so `Container`'s helpers no longer need to stay at ≤8 register
   params.)
8. **Invalidation.** ✅ **Incremental/dirty relayout** is implemented in
   `Container` on both backends — a per-node `dirty` flag with `mark_dirty`
   (propagates up to the root and down through descendants), `measure` skips
   clean subtrees (reusing the cached size), `compute`/`layout` mark the whole
   tree dirty only when the available size changes, and `measure_count` lets
   tests observe which subtrees were re-measured. `app/src/main.nm` calls
   `grid.mark_dirty(grid.root_index())` before `layout(win)` so visibility or
   content changes are picked up. The early `return` of a cached size inside
   the recursive `measure` previously miscompiled on aarch64 — a
   buffer-cache register-reuse bug that collapsed ZStack children to height 0
   (width survived); now fixed (see [Smaller compiler bugs](#smaller-compiler-bugs-hit-while-building-v1)).
   Verified on both backends by the incremental tests in
   `test/layout.test.ts`.
9. **Compositor features.** ⚠️ Partial: **hit testing** shipped as `Container.hit_test` /
   `hit_test_index` — a pure-rect-math, front-to-back walk of the frame tree that
   returns the frontmost leaf containing a point (verified on both backends in
   `test/layout.test.ts`). **Dirty-rect tracking** shipped as
   `Container.dirty_count` / `dirty_rect`: a leaf enters the dirty list only when
   its resolved frame differs from its previously-applied baseline, and `apply`
   repaints only those leaves (a repeat layout at the same size is a no-op).
   Verified on both backends in `test/layout.test.ts`. Deferred:
   animation.

## Next steps & compiler prerequisites

To move from the handle-based v1 toward the full `Control`-trait design below,
the compiler needs these (tracked here, not in `SPEC.md`, since they're pre-spec
UI infrastructure):

### Trait system gaps (unblock `Array<Control>` polymorphism)

- ~~**aarch64 vtable dispatch.** Generate per-struct trait function-pointer
  tables and a `_get_trait_func(obj, trait, func)` resolver, mirroring the C
  backend.~~ ✅ **Done** on both backends — see
  [Trait dispatch (polymorphic calls)](#trait-dispatch-polymorphic-calls).
- ~~**`monomorphize` routes trait-`T` to `HandleBuffer`.**~~ ✅ **Done.**
  `check_function_call_node.ts:183-209` now recognizes a `Buffer<Elem>` field
  whose `Elem` is a trait (not just a class) and rewrites both the field type
  and its default constructor to the monomorphized `HandleBuffer_<Trait>` so
  every build path resolves against the concrete buffer. Runtime-tested on
  both backends in `test/trait_1.test.ts` (homogeneous and
  heterogeneous `List<Speaker>`).
- ~~**Trait-typed destroy propagation in containers.**~~ ✅ **Done.**
  `HandleBuffer<Trait>#destroy` walks each slot and dispatches `<Trait>_destroy`
  through the vtable (`core/System/HandleBuffer.nm:179-225`), with the
  vtable-shim symbols synthesized in `src/build.ts:75-103` (aarch64) and
  `src/build_c/build_root_node.ts:97-121` (C). Verified end-to-end on both
  backends by `test/trait_1.test.ts`.
- **Value structs box into trait-typed slots (STRUCT_PLAN_3 B4).** Every
  trait-typed position — local, parameter, container element, return — holds a
  boxed handle: a heap instance whose first word is the conformer's vtable. A
  value `struct : Trait` boxes implicitly; the trait annotation is the marker.
  Boxing takes ownership: boxing a bare local is a move (the donor is
  invalidated), boxing a fresh temporary is free, and borrows/views cannot be
  boxed. A bare `Trait` parameter takes a pointer to the caller value for the
  call (no allocation); a `mv Trait` parameter takes ownership of the box.
  The native controls are `mv struct`s, so they box straight into
  `HandleBuffer<Control>` slots unchanged.
- ~~**Parse trait conformance with type arguments** (`core/System/Viewable.nm:8-11`,
  not `Controls/Viewable.nm`), so `Container<T: Control>`-style generics
  become possible. `TraitNode` has no `type_params` field, `parse_trait.ts`
  doesn't accept `<...>` after the trait name, and `parse_struct.ts:36-40`
  parses trait conformance as a bare name only.~~ ✅ **Done.**
  - `TraitNode` gained a `type_params: string[]` field (`src/nodes/TraitNode.ts`),
    cloned in `src/nodes/clone_node.ts`.
  - `parse_trait.ts` now accepts `<T, U, …>` after the trait name; conformance
    in `parse_struct.ts` is parsed as `Name` optionally followed by `<args>`
    (each arg via `parse_type`). The base trait name still lives in
    `StructNode.traits` (vtable dispatch keys on the name), with the args kept
    in a parallel `StructNode.trait_args: (Type[] | undefined)[]`.
  - The checker registers a generic trait's `type_params`
    (`check_trait_node.ts`) so its own method/field signatures may reference
    them, and `check_struct_node.ts` arity-validates each conformance against
    the trait's `type_params` (missing/extra/`0-arg-trait-with-args` all error).
  - **No build changes were needed**: vtable layout is keyed by trait name, so
    type args don't change `_Struct_traits` / `_get_trait_func` / the aarch64
    per-struct `_<Struct>_traits` array — a generic trait dispatches exactly
    like its non-generic counterpart. Verified end-to-end on **both** backends
    in `test/trait_3.test.ts` (marker trait, abstract-method override,
    multi-param trait, parametric `struct Wrap<T>: Greetable<T>`, and
    heterogeneous `HandleBuffer<Greetable>` destroy dispatch with two conformers
    carrying different type args).
  - **Still out of scope** (follow-ups): (a) ~~trait **bounds on struct type
    params** — `struct Container<T: Control>` (`:` constraining `T`, not
    conformance) is a separate feature~~ ✅ **Done**; (b) ~~**generic trait
    default-method bodies that reference `T`** need per-conformer
    monomorphization (abstract methods with no body + concrete overrides
    already work) — see below~~ ✅ **Done**; (c) ~~nested type args in conformance like
    `Greetable<Wrap<int>>` hit the pre-existing `>>` tokenizer edge case~~ ✅
    **Done**.

  - **(a) Trait bounds on struct type params — done.** `struct Container<T:
    Bound>` (and multiple bounds `T: A + B`) now parse, are stored, and are
    validated. `StructNode` gained a parallel `type_param_bounds: string[][]`
    (`src/nodes/StructNode.ts`), populated by `parse_optional_type_param_bound`
    in `parse_struct.ts` (each param may carry `: Bound` / `: A + B`), and
    cloned in `src/nodes/clone_node.ts`. `check_struct_node.ts` rejects unknown
    bound traits at the declaration, and `monomorphize`
    (`check_function_call_node.ts`) enforces each bound at instantiation: a
    concrete type arg must be a struct/class whose `traits` include the bound
    (primitives and non-conforming types error with `Type argument 'X' does
    not conform to bound 'B' for type parameter 'T' of C`). Verified on both
    backends in `test/trait_1.test.ts` (conforming build, `+`-multi-bound
    build, mixed bounded/unbounded parse, non-conforming-arg and
    unknown-bound errors). Calling bound methods on `T` _inside the struct
    body_ (treating `T` as its bound trait for dispatch) remains a deeper
    future feature; what ships here is the syntax + conformance validation.

  - **(c) Nested type args (`>>` tokenizer edge case) — done.** The lexer
    greedily matches `>>` as the bitwise-shift operator, so abutting generic
    closes (`Greetable<Wrap<int>>` lexes as `… >>`) defeated every generic-
    close site. Fixed at the parser layer with a new
    `src/parse/utils/expect_close_angle.ts` helper: it peels one `>` off a
    `>>` token in place (leaving the remaining `>` at the current index, so
    arbitrarily deep nesting like `A<B<C<int>>>` lexed as `>>` + `>` drains
    correctly across three calls). All generic-close `expect(">")` sites now
    use it (`parse_type.ts`, `parse_struct.ts` type-param + trait-args,
    `parse_trait.ts`, `parse_function.ts`, `parse_expression.ts`), and
    `find_matching_close` (`parse_expression.ts`) now counts a `>>` token as
    two angle closes so the expression-context generic-args lookahead finds
    the match. Genuine `a >> b` shift operators are unaffected — the helper
    only runs at generic-close positions. Verified on both backends in
    `test/trait_3.test.ts` (`Greetable<Wrap<int>>` and triple-nested
    `Greetable<List<List<int>>>` build; value/type-context `>>` split asserts
    at parse level; `>> 1` shift after a generic close still works).

  - **(b) Generic trait default-method bodies that reference `T` — done.**
    The motivating case is a generic trait with a default method returning /
    operating on `T` (e.g. `trait Box<T> { var T item; func get = (self, out
    T) { return self.item } }`) inherited unmodified by a conformer. It is now
    implemented via per-conformer monomorphization: the checker clones the
    trait default body, substitutes the trait's `type_params` for the
    conformer's concrete `trait_args`, retypes `self` to the conforming struct,
    and appends the clone as a struct-method override
    (`synthesize_generic_trait_defaults` in `check_function_call_node.ts`,
    called from `check_struct_node.ts` after arity validation). The existing
    struct-method + vtable-override machinery then emits it on both backends,
    so the per-trait default-body emission is skipped for generic traits
    (`build_trait_node.ts` and aarch64 `build_trait_functions` both gate on
    `trait.type_params.length > 0`). Two concomitant build fixes: the C
    backend's trait-field get/set accessors now prefer the conforming struct's
    own concrete field type over the trait's unresolved `T`
    (`build_struct_node.ts`), and the C backend's trait-method dispatch cast
    substitutes `T` from the receiver's type args (falling back to the erased
    word type `long` for a bare erased trait receiver) so a polymorphic
    `var Box v; v.get()` call type-checks (`build_access_node.ts`). The
    synthesized override is `pub` (matching struct-method defaults) so it
    stays callable once scoped to the struct. Verified on both backends in
    `test/trait_3.test.ts` (`Box<T>` getter inherited unmodified; string
    T; struct-typed T; two conformers with different args; default dispatched
    through a trait-typed receiver; default taking a `T`-typed param; and a
    struct's own override still taking precedence). Abstract methods with no
    body + concrete struct overrides continue to work.
- ~~**Trait-typed destroy propagation for local variables.**~~ ✅ **Done.**
  A trait-typed local (e.g. `var Speaker s = Dog("Rex")`) now runs the
  concrete struct's `#destroy` and reclaims its owned fields at scope exit on
  both backends. Previously the auto-free passes looked up `dec.type.name`
  (the trait) in `status.structs`, found nothing, and silently skipped the
  local — leaking owned heap data and dropping `#destroy` side effects. The
  fix recovers the concrete struct from the initializer
  (`type_from_value_node(dec.value)`) and dispatches destroy through it:
  `build_c/build_auto_free.ts` for the C backend, and
  `build_aarch64/utils/auto_destroy.ts` (`resolve_decl_struct` helper in
  `emit_destroy_for_scope`) for aarch64. Runtime-tested on both backends in
  `test/traits.test.ts` (user `#destroy` side effects, auto
  destroy of mv fields, multiple mv fields).

## Trait dispatch (polymorphic calls)

Calling a method or reading a field through a _trait-typed_ receiver (a
variable or parameter declared as the trait) routes through a runtime vtable.
Both backends now implement this end-to-end and are exercised by
`test/trait_2.test.ts`, which compiles + runs on **both** `c` and
`aarch64` (previously the path had _no_ runtime coverage on either backend).

- **C backend** (`build_c/build_struct_node.ts:228`,
  `build_c/build_root_node.ts:38`): the `_Struct_traits` vtable +
  `_get_trait_func(obj, trait_index, func_index)` resolver were already
  present but **broken** at the call site. `build_vtable_target` emitted the
  by-value struct instead of a pointer, the function-pointer cast was
  hard-coded to `char *(*)(void *)` (string return, no params), and trait-typed
  locals generated invalid C (`Speaker s = Dog_init()`). Fixed: the target now
  yields a pointer; the cast is derived from the trait method's real signature
  (return type, `self`, arbitrary params); trait-typed locals are declared with
  the concrete struct's storage.
- **aarch64 backend** (`build_aarch64/build_struct_node.ts` `build_struct_traits`,
  `build_aarch64/build_access_node.ts`): new. Emits, per trait-conforming
  struct, a `_<Struct>_<Trait>_funcs` table (overrides, else trait defaults,
  then per-field `get`/`set` pairs) and a `_<Struct>_traits` array indexed by
  global trait order. The struct's init stores `&_<Struct>_traits` at offset 0
  (the `VT_SIZE` slot reserved since v1). Trait-typed dispatch loads
  `[obj] → [vtable, #trait*8] → [trait, #func*8]` into a scratch pair (`x9`/`x10`)
  and `blr`s, leaving the argument registers untouched. The lookup uses scratch
  registers so it works whether or not the trait method declares `self` (a
  no-self method is flagged `is_static` and skips self-loading, but still
  dispatches). Vtable data lives in the `__DATA` segment (absolute `.quad`
  relocations are illegal in `__TEXT` on macOS arm64) and is addressed via
  `adrp`+`add` (`@PAGE`/`@PAGEOFF`).

### Remaining dispatch limitations (pre-spec, follow-up)

- ~~**Trait-typed locals use the **concrete** storage of their initializer, so
  a `var Speaker s = Dog(); s = Cat()` reassignment to a _different_ concrete
  type does not yet work (the storage is sized for the first type).~~ ✅
  **Fixed.** A trait-typed local holds a boxed handle (STRUCT_PLAN_3 B4 —
  every trait position is a heap instance whose first word is the vtable),
  so it can be reassigned to any other conformer of the same trait. Dispatch
  reads
  the vtable through the stored pointer, and both reassignment and scope-exit
  reclaim the instance via the trait's `<Trait>_destroy` shim (the concrete
  type at runtime may differ from the initializer's after a reassignment, so
  destroy dispatches polymorphically). Runtime-tested on both backends in
  `test/trait_2.test.ts` (the B4 boxing makes this uniform for
  value-struct conformers too).
- ~~**Trait field accessors handle scalar/string (single-word) fields only;
  multi-word struct trait fields are not yet supported through dispatch.~~ ✅
  **Fixed.** The generated get/set accessors now use the full field type
  (`struct Point`, not `Point`) and copy the complete value, so a trait field
  whose type is a struct wider than one word reads and writes correctly
  through a trait-typed receiver. Runtime-tested on both backends in
  `test/trait_2.test.ts`.
- ~~**16-byte enum-with-data (and struct) values aren't passed by value on
  aarch64.**~~ ✅ **Fixed.** Enum-with-data values (16-byte tag + payload) now
  use the same pass-by-address convention as structs on **every** aarch64 call
  path. Plain function calls already did this
  (`build_function_call_node.ts` routes enum-with-data args through
  `emit_struct_address` and `build_function_node.ts` saves the incoming
  pointer in a callee-saved register); the gap was the **method** paths:
  `build_access_node`'s method-arg loop loaded only the tag word (the callee
  then dereferenced the tag as a pointer → SIGSEGV or garbage payload), and
  `build_struct_node`'s method prologue treated the param as a scalar. Both
  now classify enum-with-data params like struct params (as does
  `build_inline_method`). A third bug surfaced by the fix: `build_match_node`
  stashed the scrutinee tag/address in x19/x20, clobbering `self` (x19) and
  struct/enum params (x19–x22) inside match arms in methods — any
  `self.field` read in an arm dereferenced the enum tag. The scrutinee now
  lives in stack slots (scratch regs x9/x10 for compares/payload loads), and
  the old push/pop + `match_save_size` early-return machinery is gone.
  Runtime-tested on both backends in `test/enum.test.ts` (plain
  fn, method, inline method, two-enum-param `add_len` shape, and
  `self`-field-in-match-arm). The ergonomic `add_len`/`add_to_len`
  (`LayoutLength`-taking) helpers now ship in `Container.nm` alongside
  `add_kind`/`add_to_kind`, tested in `test/layout.test.ts`.
  (16-byte **struct** values keep their existing pass-by-address convention —
  both sides of every call path already agreed on it. True AAPCS64
  two-register passing is only needed for C interop, which goes through the
  companion-file thunks instead.)

  Two related aarch64 fixes landed alongside the layout work above (neither
  fixes the by-value gap, but both were unblocked by it):

  - **Switch labels collided with match labels.** `build_switch_node` and
    `build_match_node` both used the same `case_next_${label}_${i}` prefix with
    independent module-level counters that were never reset in `build.ts`. As
    soon as a function had both a `match` and a `switch` (the new leaf-measure
    code has two switches, plus `length_kind`/`length_val` were matches), the
    numeric `label`s collided and the assembler rejected the duplicate symbol
    definitions. Fixed: switch labels are now `sw_next_${label}_${i}` and both
    counters are reset per build alongside the for/if/while/func counters
    (`src/build.ts`).
  - **The aarch64 backend never emitted hoisted `_param_N` call-arg
    temporaries.** The checker hoists complex call args (anything that isn't a
    bare `value` node — e.g. an inline `.fixed(100)` enum value, an
    interpolated-string helper result, a `self.count + 1` arithmetic arg) into
    local `_param_N` declarations attached to the consuming node, then rewrites
    the call site to reference the local by name. The C backend surfaces these
    via `emit_allocations` (called per statement from `build_block_node`),
    which recursively collects them and emits them before the consuming
    statement; the aarch64 `build_block_node` had no equivalent, so the
    declarations were never emitted and the assembler saw `adr x0, _param_N`
    relocations against undefined labels. Fixed: aarch64 now has its own
    `utils/emit_allocations.ts`, wired into `build_block_node` the same way.
    Because the AST is shared across the aarch64 and C builds (the test
    harness parses once, builds twice), the aarch64 version deliberately does
    NOT mutate `node.allocations` (the C version clears-as-it-goes); instead,
    both `emit_allocations` and the inline `if (node.allocations)` path in
    `build_node` consult a per-build `status.emitted_allocations` set so an
    allocation is emitted at most once per backend.

### Smaller compiler bugs hit while building v1

- ~~**aarch64 backend does not spill function args 9+ to the stack.** The
  prologue (`build_aarch64/build_function_node.ts`) spills each incoming param
  with `str ${param_regs[idx]}`, but `param_regs` only covers `x0`–`x7`; the
  9th parameter indexes past the array and emits `str undefined, [...]`, and
  the matching call site concatenates the overflow arg onto the previous
  instruction (`ldr x0, [x29, #24]mov x0, #0`). The malformed assembly then
  fails to assemble. This was latent until `Container.append_node` (10 params)
  became the first function in the codebase to exceed the 8-register ABI limit
  — which silently broke `app/src/main.nm` on `--arch aarch64`. Worked around
  by refactoring `append_node` to drop `w`/`h` (leaves store them after the
  call), keeping every function at ≤8 register params. A real fix needs full
  AAPCS64 stack-arg passing at both the prologue and the call site.~~ ✅
  **Fixed.** All four aarch64 prologue paths (regular functions, struct
  auto-`#init`, struct methods, custom `#init`) and all three call-site paths
  (free-function calls, method calls via `build_access_node`, and constructor
  calls in declarations) now implement AAPCS64 stack-arg passing. Incoming
  overflow args (slot 8+k) are loaded from `[x29, #(16 + 16*callee_saved_pushes
  \+ STACK_SIZE + k*8)]` via text placeholders patched once the local frame
  size is known (`src/build_aarch64/utils/stack_args.ts`); outgoing overflow
  args are spilled to a temporary outgoing area below `sp`, freed immediately
  after the `bl`. The variadic-tuple + overflow combination is the remaining
  gap (only the count/ptr slot pair is supported in registers today).
  Regression-tested on both backends in `test/many_params.test.ts` (9-, 10-,
  11-, 12-arg free functions; 10-field struct auto-`#init`; 9-arg instance
  method; nested overflow call).
  ~~The variadic-tuple + overflow combination is the remaining gap (only the
  count/ptr slot pair is supported in registers today).~~ ✅ **Fixed.** The
  variadic call sites (`build_function_call_node` for free-function calls and
  `build_constructor_params` for variadic-tuple constructors like `Map`) now
  treat the hidden `(count, pointer)` pair as two trailing AAPCS64 slots and
  spill every slot (non-variadic params + count + ptr) to a dedicated area
  before loading the in-register slots and copying the surplus to the outgoing
  stack area — mirroring the non-variadic overflow path. The callee prologues
  already loaded overflow count/ptr via the placeholder mechanism, so only the
  two call sites needed work (they previously indexed `param_regs[idx]` past
  x7, emitting `undefined`). Regression-tested on both backends in
  `test/many_params.test.ts` (variadic call where the pointer slot overflows;
  variadic call where both count and pointer overflow; variadic constructor
  `#init` with count/ptr past x7).
- ~~**C backend auto-`#init` local name collides with a same-named field.**
  `build_c/build_struct_node.ts:148` derives the constructor's local instance
  variable from the struct name's first letter lowercased (`Big` → `b`); if
  the struct has a field with that name, the local shadows the parameter and
  the field self-assigns (`b.b = b;`). Surfaces for any struct whose name's
  first letter (lowercased) matches one of its field names (e.g. `struct Big {
  var int b }`). Workaround: rename either the struct or the field. A real fix
  should use a non-colliding local name (e.g. `_self` or `__self`).~~ ✅
  **Fixed.** The auto-generated `#init` now uses `_self` as the local instance
  variable name (matching the convention already used by the method-build
  path for dereferenced `self`), so it can no longer collide with a
  field-derived parameter. Runtime-tested on both backends in
  `test/structs_2.test.ts` ("auto-init local does not collide with field name").
- ~~**Default parameter on a struct method crashes the checker**
  (`check_function_call.ts:307`, `func_param.type` undefined). Default params on
  free functions work; on methods they don't. Worked around with overloads.~~ ✅
  **Fixed.** The default-fill loop indexed `func.params[node.params.length]`
  without skipping the implicit `self` slot, so a method call that omitted a
  defaulted param pushed one default too many and the per-arg pass read past the
  end of `func.params`. The loop now bounds against `func.params.length -
  self_offset` and indexes with `+ self_offset`. Runtime-tested in
  `test/structs_2.test.ts` ("struct method with default param").
- ~~**Tuple return from a struct method doesn't propagate its type** to the
  caller (`returns_value` doesn't flag tuple returns for forward inference, so
  `var f = m.frame(); f._0` → "Field not found: _0"). Worked around with a
  `fmt_frame` string accessor.~~ ✅ **Fixed** (verified: a method with
  `out [int, int]` returning `[self.x, self.y]` infers a tuple-typed result on
  both backends; `var f = s.frame(); f._0` / `f._1` type-check and build).
- ~~**Overload resolution can't type field-access arguments**
  (`type_from_value_node` returns empty for `a.b`), so count-based overloads
  fall through to the last candidate. Avoided by making `span` required.~~ ✅
  **Fixed** (verified: a count-based method overload `g(int)` / `g(int, int)`
  resolves `p.g(p.a, p.b)` to the two-arg variant).
- **aarch64 inlined companion-C FFI helpers into no-ops** (the bug behind
  "every control renders at the bottom of the screen"). `scan_inline_candidates`
  marked raw-block free functions like `apply_frame`/`is_visible` as inlineable;
  at the call site `build_inline_function` set up the argument registers then ran
  the body — but a companion-C (`#c`) body is C source for the companion file, not
  inline asm, so it emitted nothing inline and returned `true`, suppressing the
  `bl apply_frame`. `setFrame:` therefore never ran and every native control kept
  its creation frame (`0,0` / `10,10` = bottom-left). **Fixed** in
  `scan_inline_candidates.ts`: any function with a `raw` statement is excluded
  from inline candidacy, so it lowers to a real `bl` to the standalone companion
  symbol. (The C backend was never affected — it has no inline pass.) Verified by
  reading native frames back on both backends: `title` resolves to `y=454` in a
  500-tall window (top area) on both `c` and `aarch64`.
- **aarch64 buffer-cache register reuse collapsed ZStack children to height 0.**
  The inlined `Buffer.load_int`/`store_int` fast path caches each Buffer's data
  pointer in a callee-saved register (x23-x28), tracked by the per-function
  `buffer_data_cache` Map. That Map is snapshotted/restored across if/switch/
  match/loop bodies (a sub-scope gets a copy; on exit the outer Map is brought
  back), but the registers themselves are physical state shared across the whole
  function. `alloc_buffer_cache_reg` only excluded registers claimed in the
  _current_ scope's Map, so a sub-scope (the ZStack loop body, which needed two
  cached buffers — `rw` and `rh`) could reassign a register that an outer
  scope's Map still referenced (`dirty`). The post-loop `dirty.store_int` then
  wrote through the now-stale register, landing on `rh` and zeroing the cached
  heights (width survived because it used a different buffer). Symptomatic only
  on ZStack because VStack/HStack loop bodies happened to need just one cached
  buffer at a time. Fixed in `src/build_aarch64/build_access_node.ts`:
  `alloc_buffer_cache_reg` now also excludes `callee_saved_regs_used`, the same
  function-wide set used to pick prologue saves and to protect loop-promoted
  variables. Once a register has been claimed anywhere in the function it stays
  claimed for the function's duration, so no sub-scope can clobber an outer
  cache entry. Runtime-tested on both backends by `test/layout.test.ts`
  (the `aarch64 measure-skip regression (fixed)` block — formerly a known-failure
  regression for the misdiagnosed "label collision" form of this bug).
- **aarch64 leaked a `class` returned by a forward-referenced library factory.**
  Surfaced by making `Container` a `class` (so the `VStack`/`HStack`/`Grid`/
  `ZStack` factories now return a heap instance instead of a by-value struct).
  `main` is built _before_ the trusted core library, so at the call site the
  callee wasn't yet registered in `heap_returning_functions`, the call left
  `last_result_is_heap` false, and `build_aarch64/build_declaration_node.ts`'s
  non-constructor func-call branch never anchored the returned instance. The
  scope-exit cleanup then ran the field destroys (every `Buffer_int_destroy`)
  but never `free`d the instance `malloc` — a one-allocation leak per factory
  call (the C backend was always clean; it derives cleanup from the declared
  type, not the heap-return set). Fixed in the non-constructor func-call
  branch: a free function returning a `class` always hands the caller an owned
  instance, so `last_result_is_heap` is forced before `check_heap` anchors it.
  User-space factories (same source, built before `main`) already set the flag,
  so this only changes the forward-reference case — no double-anchor.
  Regression-tested on both backends under audit by
  `test/trait_2.test.ts` (each factory's result is freed; a
  `Container` driven through the `Control` trait is freed too).

### Geometry types (Phase 2) blockers

Implementing the geometry types in [Data types](#data-types) as specified —
flat structs plus the `LayoutLength` / `Alignment` enums — surfaces several
compiler gaps. Each was isolated to a minimal repro compiled on **both** `c`
and `aarch64` via `build_and_check_output`; none are worked around in core yet,
so the spec'd forms stay unusable until fixed. The handle-based v1 sidesteps all
of them by using flat `Buffer<int>` arrays + `int` tag constants.
`test/layout.test.ts` runs on both backends.

Struct / initialisation:

- ~~**`var T c = self` in a by-value method miscompiles.** `self` is passed as a
  pointer even in `(self, …)` methods, so `var Box c = self` lowers to
  `struct Box c = self;` in C ("initializing 'struct Box' with an expression of
  type 'struct Box *'"). The `tighten_*` helpers in [Data types](#data-types)
  use exactly this copy pattern; today they must build a fresh struct and copy
  fields one at a time. Fix: dereference `self` for value methods, or lower
  struct value-copy correctly on both backends.~~ ✅ **Fixed.** `build_value_node`
  now dereferences `self` uniformly when it's a pointer param (i.e. not a
  custom `#init`'s local-by-value `self`), so `var T c = self` and `return self`
  both copy the struct. Callers that need the pointer (field access, method
  dispatch, ref-param forwarding) set `suppress_dereference` and get the bare
  pointer. Runtime-tested on both backends (`struct_value_method_copy_self`).

Enums:

- ~~**Shorthand enum-with-args assignment doesn't resolve.** `w = .fixed(50)`
  errors "Function not found: ." Shorthand is only wired for no-arg cases in
  assignment context; cases with associated data must use the full form. The
  spec's `LayoutLength` (`.fixed`, `.percent`) leans on this.~~ ✅ **Fixed.**
  The parser now passes the parsed ValueNode's value (e.g. `.fixed`) as the
  FunctionCallNode's name rather than the leading `.` peek; the checker
  resolves `.case(args)` against `expected_type`'s enum, rewrites it to the
  mangled `Enum_case` form with `is_enum_shorthand = true`, and the C and
  aarch64 backends lower it as `Enum_case_init(args)` / a tag+payload temp.
  Runtime-tested on both backends (`enum_shorthand_with_args_assign`).
- ~~**Reassigning an enum local to a different associated-data case corrupts it.**
  `var Len w = .auto; w = Len.fixed(50)` then prints `61`, not the `fixed` case
  index `1`, on the `c` backend — the tag/payload get garbled on case change.~~
  ✅ **Fixed.** Root cause was two-fold: (a) the aarch64 assignment path stored
  only the constructor temp's address (`str x0, [x29, #0]`) instead of
  struct-copying the multi-word tag+payload, so the variable's tag became a
  stack-pointer; (b) the aarch64 `build_value_node` emitted only the case
  index for a no-arg case of an associated-data enum, leaving the payload
  uninitialised. The assignment path now struct-copies the full enum bytes
  (`is_enum_with_data_type` branch in `build_assignment_node`), and
  `build_value_node` allocates a tag+payload temp (tag at +0, zeroed payload)
  for associated-data enums. The C backend's value node likewise emits
  `Enum_case_init()` for no-arg cases of associated-data enums. Runtime-tested
  on both backends (`enum_reassign_associated_case`,
  `enum_reassign_match_payload`).
- ~~**`match` associated-data extraction is broken on aarch64.**
  `match w { case .fixed(n) -> n }` fails `clang -c` with "unknown AArch64
  fixup kind! `adr x0, n`" — the bound variable `n` is emitted as a symbol
  address instead of the extracted payload. Works on `c`; this alone rules out
  `LayoutLength`-style enums until fixed.~~ ✅ **Fixed.** `build_match_node`
  (aarch64) now extracts the payload for cases that bind associated data
  (`case .fixed(x) -> …`): for each binding it allocates a stack slot, loads
  the field value from the matched enum (base `x20` + payload offset via
  `get_enum_payload_offset`), and binds the slot to the param name. The
  scrutinee is built with `emit_address_of` (so x20 holds the enum address,
  not just the tag word), and each case's match pattern is emitted as a bare
  case-index `mov` (not the full enum temp). Runtime-tested on both backends
  (`match_associated_data_extract`, `match_associated_data_multi`).
- ~~**No-arg enum case as a struct field default is broken on aarch64.**
  `pub var Align a = .stretch` fails to link: "Undefined symbols for
  architecture arm64: `_Align_stretch`, referenced from: int_to_string". So even
  the caseless `Alignment` enum can't be used as a field default on `aarch64`
  (works on `c`).~~ ✅ **Fixed.** `build_struct_node` (aarch64) recognises
  `is_enum_shorthand` field defaults (both auto-`#init` and custom-`#init`
  paths) and emits the case index immediate directly for simple enums, or a
  tag+payload temp + word-by-word copy for no-arg cases of associated-data
  enums. Previously the field-init fallback emitted `adr xN, Enum_case`, an
  illegal text relocation on macOS arm64. Runtime-tested on both backends
  (`enum_field_default`).
- ~~**Named-field struct literal with an enum shorthand value, and field
  assignment of an enum-with-data, break on aarch64.** `[ width = .fixed(50),
  grow = 1 ]` and `p.width = Len.fixed(50)` both misbehave: the override/field
  value reaches the build pass with the enum shorthand unresolved (`adr x0,
  .auto`, an illegal text relocation), and the field assignment stores the RHS
  temp's _address_ instead of struct-copying the 16-byte value, so matching the
  field reads a garbage tag. Two coupled root causes: (a) the `field_overrides`
  of a named-field struct literal are never run through `check_node`, so
  `.auto`/`.fixed(50)` aren't rewritten to the mangled enum case with
  `is_enum_shorthand`; (b) `get_type_size` (`struct_layout.ts`) sizes every
  enum as 8 bytes via `aarch64_size`'s default, so a 16-byte enum-with-data
  field is under-counted and the next field's offset overlaps its payload, and
  field assignment of such an enum fell through to a plain `str` of the RHS temp
  address.~~ ✅ **Fixed.** (a) `convert_anon_struct` (`check_declaration_node.ts`)
  and the parallel field-override loop in `check_function_call.ts` now walk each
  override value through `check_node` with the struct field's type as
  `expected_type`, so shorthand enum values resolve to `Enum_case` with
  `is_enum_shorthand = true`. (b) `get_type_size` now returns `get_enum_size`
  for enums (16 bytes for enums-with-data) so `get_field_offset` /
  `get_struct_size` lay fields out correctly; and the aarch64 field-assignment
  path gained an `is_enum_with_data_type` branch that `emit_struct_copy`s the
  full value (mirroring the variable-assignment path). Runtime-tested on both
  backends (`struct_named_field_literal_enum`, `match_field_enum_with_data`).

Resolution: with the enum blockers above fixed, the `LayoutLength` /
`Alignment` enums and enum-field defaults are now usable on both backends, and
named-field struct literals whose override values are enum shorthands
(`[ width = .fixed(50), grow = 1 ]`) resolve and lay out correctly. Geometry
types are shipped as `core/System/Controls/Geometry.nm` (with `LayoutLength` /
`Alignment` / `LayoutParams` / `DEFAULT_PARAMS` split into the sibling
`LayoutParams.nm` — see [Layout features still owed](#layout-features-still-owed-now-unblocked)
for why); see [test/geometry_types.test.ts]. The math in
[The algorithm](#the-algorithm) is independent of the representation.

Two compiler fixes were needed to ship the geometry types themselves (over
and above the enum blockers above):

- **`const` name collision with C `math.h` macros.** A Nomen `const int
  INFINITY = 2147483647` lowered to `foreign long INFINITY;` and
  `long INFINITY = …;`, which the C preprocessor expanded to
  `__builtin_huge_valf` (a macro from `<math.h>`) and rejected. The geometry
  module renamed its private sentinel to `MAX_DIM`.
- **Top-level non-primitive `const` declarations didn't lower to file scope.**
  `const LayoutParams DEFAULT_PARAMS = [ width = .auto, … ]` became
  `struct LayoutParams DEFAULT_PARAMS = LayoutParams_init();` plus bare
  field-assignment statements at C file scope (invalid: not a constant
  expression) and bare instructions at aarch64 module scope (unreachable).
  both backends now treat a non-primitive top-level `const` as **inlined at
  every use site**: `build_value_node` substitutes the const's initializer,
  `build_declaration_node` substitutes the value at the slot-filling fast
  path, the root `build_block_node` skips emitting the declaration, and the
  checker pre-registers the name (via a `gather_top_level_consts` pass) so
  it's visible to `main`, which is compiled before the library source that
  declares it.
- **Primitive top-level `const`s were invisible to `main` at check time.** The
  build pass already forward-declared them as `foreign` file-scope globals
  (`build_c/build_block_node`), but the checker's `gather_top_level_consts`
  deliberately skipped primitive-typed consts to avoid tripping the "Parameter
  already declared" guard when a function param shadows a module-level name.
  So referencing an imported primitive const (e.g. `Container`'s `ALIGN_CENTER`)
  from `main` errored with "Unknown value: ALIGN_CENTER" — meaning a public
  primitive-const API was unusable across modules. Fixed: `gather_top_level_consts`
  now pre-registers **all** top-level consts (carrying just the type, like the
  non-primitive path), and the "Parameter already declared" guard in
  `check_function_parameter_node` ignores `const` entries, so a parameter may
  legitimately shadow a module-level const (correct scoping) while duplicate
  params / `var` collisions still error. Verified across the full suite and by
  `test/layout.test.ts`, which references `ALIGN_*` from `main` on
  both backends.

### Layout features still owed (now unblocked)

With the native controls now `mv struct`s, `HandleBuffer<Trait>` polymorphic
storage in place, and the enum geometry-type blockers fixed, `Container` itself
now conforms to `Control` (see [Container as a Control](#container-as-a-control))
— but the full trait-based `Array<Control>` **object-tree** is _not_ reachable
as library work: it's blocked by the ownership model (no non-mv trait
collection, no downcast — see [Why handle-based, not
trait-based (for now)](#why-handle-based-not-trait-based-for-now)). The features
below ship on the existing handle-based v1 (no object-tree needed).

- ~~`BoxConstraints` / `Size` / `Frame` / `Insets` / `LayoutLength` /
  `LayoutParams` with `grow`/`shrink`/`percent`/`fill`/`align` — enum
  associated-data, enum reassignment, `match` payload extraction, enum field
  defaults, and named-field struct literals with enum shorthand values all work
  on both backends now.~~ ✅ The **types** ship as `Geometry.nm` (with
  `LayoutLength`/`Alignment`/`LayoutParams`/`DEFAULT_PARAMS` split out into
  `LayoutParams.nm` so a module that only needs the length model — e.g.
  `Container.nm` — can pull it in without dragging `Size`/`Frame` along; those
  collide with macOS `MacTypes.h` typedefs once any Cocoa-using module joins
  the build), and the **`grow` (flex) + cross-axis `align`ment** math is now
  wired into the handle-based v1 `VStack`/`HStack` arrange pass (root stack
  fills its main axis to the available size so `grow` has surplus to absorb;
  children weighted by `grow` share it; `align` positions each child on the
  cross axis; defaults preserve the old layout). Verified on both backends in
  `test/layout.test.ts` (grow-one, grow-split, fixed+flex+grow mix,
  start/center/end/stretch, and grow composed through nesting). ~~Remaining
  from this set: `shrink` (deficit distribution), `percent`, and explicit
  `LayoutLength`-driven sizing.~~ ✅ Also wired in: `shrink` distributes a
  main-axis deficit weighted by `shrink` (default `0` = hold at intrinsic, the
  original behaviour), `LEN_PERCENT` resolves against the bounded axis, and
  `add_kind`/`add_to_kind` accept any `LEN_*` case via a `(kind, value)` int
  pair. ✅ And the ergonomic `add_len(handle, LayoutLength.percent(50), …)` /
  `add_to_len(parent, …)` form now ships too — the aarch64 enum-with-data
  call-ABI gap that blocked it is fixed (see
  [Remaining dispatch limitations](#remaining-dispatch-limitations-pre-spec-follow-up)),
  with `length_kind`/`length_val` translating each enum case to the internal
  `(kind, value)` pair. Verified on both backends in
  `test/layout.test.ts`.
- ~~Intrinsic-size measurement (query each native control's
  `intrinsicContentSize`/`fittingSize`) so `add` needs no size hints.~~ ✅
  **Done.** A new opt-in `LEN_INTRINSIC` sizing kind (and `add_intrinsic` /
  `add_to_intrinsic` helpers) queries the leaf's native control's
  `intrinsicContentSize` via a new `intrinsic_size(handle)` FFI helper
  (`core/System/Controls/Container.nm`) that returns the full `[width, height]`
  in one call, so a control can be added with no size hints and size to its
  content. The measure pass resolves it per-axis (composable with the other
  kinds, e.g. `add_kind(handle, LEN_FILL, 0, LEN_INTRINSIC, 0, span)` fills the
  cross axis and uses intrinsic height); the result is clamped to the box
  constraints like any other size.

  **Design note:** the trait-based spec maps `.auto` → "size to content
  (intrinsic measurement)", but the handle-based v1 had long overloaded
  `LEN_AUTO` (= `0`) to mean "fill the bounded axis" — a default the live app
  (`add(handle, 0, h, span)` for full-width grid rows) and ~20 geometry tests
  rely on. Repurposing `LEN_AUTO` to mean intrinsic would silently shrink those
  controls to their content width and break every one of those callers, so v1
  keeps `LEN_AUTO` = fill and introduces `LEN_INTRINSIC` (= `4`) as a distinct,
  opt-in fifth kind. The migration to the trait-based model (where `.auto`
  folds in intrinsic measurement) only swaps the storage/dispatch shim, not the
  measure math. `intrinsic_size` returns `[0, 0]` for handle `0` (no native
  view) and for views without intrinsic content size (AppKit's `NSNotFound`
  sentinel), so the pure-math `compute`/`fmt_frame` tests exercise the wiring on
  both backends without native calls; the native path is verified by build/link
  success (verified on both `c` and `aarch64` in `test/layout.test.ts`).

  (The raw C/companion-C body references the auto-generated tuple
  struct by its unmangled TAG (`struct _Tuple_int_int`): the `c` backend emits
  the bare typedef name while the aarch64 companion mangles it to
  `nm__Tuple_int_int`, so the shared tag is the only spelling that compiles on
  both backends. `intrinsic_size` returns the `[width, height]` tuple directly,
  so a `LEN_INTRINSIC` leaf makes at most one native call per dirty measure
  pass. Regression-tested on both backends in `test/tuples.test.ts`.)

- ~~Incremental/dirty relayout (v1 does a full re-measure on every
  `layout(win)`/`compute` call; cheap for small UIs).~~ ✅ Shipped on both
  backends: `Container.mark_dirty` propagates up to the root and down through
  descendants, `measure` skips clean subtrees (reusing the cached size), and
  `measure_count` lets tests observe which subtrees were re-measured (see
  [Implementation phases](#implementation-phases) 8). The aarch64 codegen gap
  that previously blocked this is fixed (see [Smaller compiler
  bugs](#smaller-compiler-bugs-hit-while-building-v1)).
- ~~**Trait-typed retrieval from a `HandleBuffer<Trait>`** — `var Speaker p =
  pets.at(0)` (where the local's initializer is a method-call return rather
  than a constructor) still falls through the trait-typed-local path today
  (only constructor initializers are handled). Once that local-init path is
  generalised the round-trip will work — the slot already stores a correct
  vtable-bearing class pointer.~~ ✅ **Done.** A trait-typed local whose
  initializer is a method-call return (`access`/`access_func` node) now
  takes the trait-class-local path on both backends
  (`build_c/build_declaration_node.ts`,
  `build_aarch64/build_declaration_node.ts`): it stores the callee-returned
  vtable-bearing class pointer as `void *` / an 8-byte slot, registers it
  in `class_vars` + `trait_class_locals` (so dispatch routes through the
  trait vtable), and follows the callee's ownership convention — a `mov
  out T` method (`owned_return`, e.g. `list.pop()`) transfers ownership
  (destroy + free at scope exit via the trait's `<Trait>_destroy` shim),
  while a plain borrow (e.g. `.at(i)`) does not (the container still owns
  the element). Also fixed a latent aarch64 bug this surfaced: trait-typed
  method dispatch was passing `self = &local` instead of the instance
  pointer for class trait-typed locals, so any trait method that read a
  `self` field returned garbage (masked until now because every existing
  class-trait test used literal-returning methods); `build_access_node`
  now dereferences `&local` into `x0` for `trait_class_locals` so the
  callee receives the instance (STRUCT_PLAN_3 B4: every trait local is a
  boxed handle, so the deref is universal). Runtime-tested on both
  backends in `test/traits.test.ts` (`.at` borrow,
  `pop` owned, and heterogeneous `Dog`/`Cat` round-trip through
  `HandleBuffer<Speaker>`).

> `ZStack` and nested containers (VStack/HStack/Grid/ZStack composed to any
> depth) now ship in the handle-based v1 — see `Container.add_*` /
> `root_index`. They were doable without the trait model because the SoA
> `kinds` buffer already provides tag dispatch and `measure`/`arrange` already
> recurse through the parent/child tree.

### Cleanup

- `core/System/Controls/Layout.nm` is the **legacy** SoA engine (integer-index
  tree API). It is superseded by `Container.nm` and no longer used by the app,
  but is kept (and tested by `test/layout.test.ts`) until consumers migrate.
  Remove it once `Container` covers its use cases.
- The aarch64 backend's companion-file path now links and runs a full GUI app
  (`app/src/main.nm` builds and displays correctly on `--arch aarch64`). The
  earlier `_main`/`Window_create_c` symbol issues are resolved, and the inline
  bug above is fixed, so aarch64 GUI is shippable. (The C/macOS backend remains
  the faster path for development.)
