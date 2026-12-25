import { describe, expect, test } from "vite-plus/test";

import build from "../src/build.ts";
import check_output from "./check_output.ts";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports.ts";
import { snippet_expected, snippet_program, type SnippetCase } from "./run_cases.ts";

const batch = output_batch("layout");

const opts = { arch: "aarch64", audit: false } as const;
// These tests build the tree themselves, so nothing starts again when the
// build reaches a skipped library body: check them all.
const full = { arch: "aarch64", skip_dead_library: false };

describe("layout engine", () => {
	test("single leaf gets its intrinsic size", async () => {
		const input = `
var Layout l = Layout()
init_layout(ref l, 16)
var int root = add_leaf(ref l, -1, 100, 50)
run_layout(ref l, 1, root, 800, 600)
Console.write(fmt(l, root) + "\\n")
`;
		const parsed = parse_with_imports(input, full);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("layout_leaf", result, "{0,0 100x50}\n", opts);
	});

	test("leaf clamps to available space", async () => {
		const input = `
var Layout l = Layout()
init_layout(ref l, 16)
var int root = add_leaf(ref l, -1, 1000, 1000)
run_layout(ref l, 1, root, 200, 100)
Console.write(fmt(l, root) + "\\n")
`;
		const parsed = parse_with_imports(input, full);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("layout_clamp", result, "{0,0 200x100}\n", opts);
	});

	test("vstack stacks children vertically", async () => {
		const input = `
var Layout l = Layout()
init_layout(ref l, 16)
var int root = add_vstack(ref l, -1, 0)
var int a = add_leaf(ref l, root, 80, 30)
var int b = add_leaf(ref l, root, 120, 40)
run_layout(ref l, 3, root, 800, 600)
Console.write("a=" + fmt(l, a) + " b=" + fmt(l, b) + "\\n")
`;
		const parsed = parse_with_imports(input, full);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("layout_vstack", result, "a={0,0 120x30} b={0,30 120x40}\n", opts);
	});

	test("vstack with spacing", async () => {
		const input = `
var Layout l = Layout()
init_layout(ref l, 16)
var int root = add_vstack(ref l, -1, 10)
var int a = add_leaf(ref l, root, 50, 20)
var int b = add_leaf(ref l, root, 50, 20)
run_layout(ref l, 3, root, 800, 600)
Console.write("a=" + fmt(l, a) + " b=" + fmt(l, b) + "\\n")
`;
		const parsed = parse_with_imports(input, full);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("layout_vstack_spacing", result, "a={0,0 50x20} b={0,30 50x20}\n", opts);
	});

	test("hstack stacks children horizontally", async () => {
		const input = `
var Layout l = Layout()
init_layout(ref l, 16)
var int root = add_hstack(ref l, -1, 0)
var int a = add_leaf(ref l, root, 30, 50)
var int b = add_leaf(ref l, root, 60, 80)
run_layout(ref l, 3, root, 800, 600)
Console.write("a=" + fmt(l, a) + " b=" + fmt(l, b) + "\\n")
`;
		const parsed = parse_with_imports(input, full);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output("layout_hstack", result, "a={0,0 30x80} b={30,0 60x80}\n", opts);
	});

	test("nested vstack inside hstack", async () => {
		const input = `
var Layout l = Layout()
init_layout(ref l, 16)
var int root = add_hstack(ref l, -1, 0)
var int col = add_vstack(ref l, root, 0)
var int a = add_leaf(ref l, col, 40, 25)
var int b = add_leaf(ref l, col, 40, 35)
var int sidebar = add_leaf(ref l, root, 100, 60)
run_layout(ref l, 5, root, 800, 600)
Console.write("a=" + fmt(l, a) + " b=" + fmt(l, b) + " s=" + fmt(l, sidebar) + "\\n")
`;
		const parsed = parse_with_imports(input, full);
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		await check_output(
			"layout_nested",
			result,
			"a={0,0 40x25} b={0,25 40x35} s={40,0 100x60}\n",
			opts,
		);
	});
});

describe("layout_container", () => {
	// Container geometry cases, run on both backends: the printed frames must
	// match. The `compute` / `fmt_frame` path is pure math (no native rendering),
	// so both backends must agree — this catches regressions that would otherwise
	// only surface on one backend (e.g. the module-level const text-relocation
	// bug that went unnoticed because these tests were c-only).
	//
	// Every case links the GUI Controls library, which can't use the prebuilt
	// system object (a single-TU build of ~8s per backend). So the cases are
	// compiled together as ONE program (see run_snippet_cases in run_cases.ts);
	// each output line is prefixed with `[name] `, so a failure diff names the case.

	const CASES: SnippetCase[] = [
		// vstack stacks children vertically, full width
		{
			name: "container_vstack",
			source: `
var Container v = VStack(10)
v.add(0, 0, 30, 1)
v.add(0, 0, 40, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,800,30 0,40,800,40\n",
		},
		// hstack stacks children horizontally
		{
			name: "container_hstack",
			source: `
var Container h = HStack(0)
h.add(0, 30, 50, 1)
h.add(0, 60, 80, 1)
h.compute(800, 600)
Console.write(h.fmt_frame(1) + " " + h.fmt_frame(2) + "\\n")
`,
			expected: "0,0,30,80 30,0,60,80\n",
		},
		// grid: span-2 children take full-width rows
		{
			name: "container_grid_span",
			source: `
var Container g = Grid(2, 8)
g.add(0, 0, 30, 2)
g.add(0, 0, 24, 2)
g.compute(400, 500)
Console.write(g.fmt_frame(1) + " " + g.fmt_frame(2) + "\\n")
`,
			expected: "0,0,400,30 0,38,400,24\n",
		},
		// grid: span-1 children share a row across columns
		{
			name: "container_grid_row",
			source: `
var Container g = Grid(2, 0)
g.add(0, 40, 25, 1)
g.add(0, 60, 35, 1)
g.compute(400, 500)
Console.write(g.fmt_frame(1) + " " + g.fmt_frame(2) + "\\n")
`,
			expected: "0,0,200,25 200,0,200,35\n",
		},
		// grid: mixed spans lay out like the todo app
		{
			name: "container_grid_mixed",
			source: `
var Container g = Grid(2, 8)
g.add(0, 0, 30, 2)
g.add(0, 0, 24, 2)
g.add(0, 0, 24, 2)
g.add(0, 0, 24, 1)
g.add(0, 0, 32, 1)
g.compute(400, 500)
Console.write(g.fmt_frame(1) + " " + g.fmt_frame(2) + " " + g.fmt_frame(3) + " " + g.fmt_frame(4) + " " + g.fmt_frame(5) + "\\n")
`,
			expected: "0,0,400,30 0,38,400,24 0,70,400,24 0,102,200,24 200,102,200,32\n",
		},
		// nested hstack inside vstack arranges its children
		{
			name: "container_nested_hstack",
			source: `
var Container v = VStack(8)
var int row = v.add_hstack(v.root_index(), 12, 1)
v.add_to(row, 0, 50, 30, 1)
v.add_to(row, 0, 60, 30, 1)
v.add(0, 0, 40, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + " " + v.fmt_frame(3) + " " + v.fmt_frame(4) + "\\n")
`,
			expected: "0,0,800,30 0,0,50,30 62,0,60,30 0,38,800,40\n",
		},
		// nested vstack inside a grid cell stacks within the cell
		{
			name: "container_nested_vstack_in_grid",
			source: `
var Container g = Grid(2, 8)
var int cell = g.add_vstack(g.root_index(), 4, 1)
g.add_to(cell, 0, 0, 20, 1)
g.add_to(cell, 0, 0, 30, 1)
g.add(0, 0, 50, 1)
g.compute(400, 500)
Console.write(g.fmt_frame(1) + " " + g.fmt_frame(2) + " " + g.fmt_frame(3) + " " + g.fmt_frame(4) + "\\n")
`,
			expected: "0,0,200,54 0,0,200,20 0,24,200,30 200,0,200,50\n",
		},
		// grow (flex): the root stack fills its main axis (the available space), and
		// any surplus is shared between children weighted by `grow`. Children with
		// grow=0 hold at their intrinsic size.
		// vstack grow: one flex child absorbs the vertical surplus
		{
			name: "container_vstack_grow_one",
			source: `
var Container v = VStack(0)
v.add(0, 0, 30, 1, 0)
v.add(0, 0, 30, 1, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,800,30 0,30,800,570\n",
		},
		// vstack grow: surplus split by weight (1 and 2)
		{
			name: "container_vstack_grow_split",
			source: `
var Container v = VStack(0)
v.add(0, 0, 30, 1, 1)
v.add(0, 0, 30, 1, 2)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,800,210 0,210,800,390\n",
		},
		// hstack grow: fixed + pure-flex + fixed-with-grow share width
		{
			name: "container_hstack_grow",
			source: `
var Container h = HStack(0)
h.add(0, 50, 30, 1, 0)
h.add(0, 0, 30, 1, 1)
h.add(0, 50, 30, 1, 1)
h.compute(800, 600)
Console.write(h.fmt_frame(1) + " " + h.fmt_frame(2) + " " + h.fmt_frame(3) + "\\n")
`,
			expected: "0,0,50,30 50,0,350,30 400,0,400,30\n",
		},
		// Cross-axis alignment: a child smaller than the stack's cross axis is
		// positioned by align (start/center/end); stretch (the default) fills it.
		// hstack align: start/center/end/stretch position children vertically
		{
			name: "container_hstack_align",
			source: `
var Container h = HStack(0)
h.add(0, 50, 30, 1, 0, ALIGN_START)
h.add(0, 50, 30, 1, 0, ALIGN_CENTER)
h.add(0, 50, 30, 1, 0, ALIGN_END)
h.add(0, 50, 80, 1, 0, ALIGN_STRETCH)
h.compute(800, 600)
Console.write(h.fmt_frame(1) + " " + h.fmt_frame(2) + " " + h.fmt_frame(3) + " " + h.fmt_frame(4) + "\\n")
`,
			expected: "0,0,50,30 50,25,50,30 100,50,50,30 150,0,50,80\n",
		},
		// vstack align: narrow children align within the widest child's width
		// The VStack's content width is the max child width (300, set by the
		// first child). The 100px children are then positioned within that 300
		// by their cross-axis alignment.
		{
			name: "container_vstack_align",
			source: `
var Container v = VStack(0)
v.add(0, 300, 30, 1, 0, ALIGN_START)
v.add(0, 100, 30, 1, 0, ALIGN_CENTER)
v.add(0, 100, 30, 1, 0, ALIGN_END)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + " " + v.fmt_frame(3) + "\\n")
`,
			expected: "0,0,300,30 100,30,100,30 200,60,100,30\n",
		},
		// grow + alignment compose through nesting: a VStack arranges a nested
		// HStack at the full row width (cross stretch), and the HStack then shares
		// that width between its own grow children.
		// nested hstack with a grow child fills the row width
		{
			name: "container_nested_hstack_grow",
			source: `
var Container v = VStack(8)
var int row = v.add_hstack(v.root_index(), 0, 1)
v.add_to(row, 0, 50, 30, 1, 0)
v.add_to(row, 0, 0, 30, 1, 1)
v.add(0, 0, 40, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + " " + v.fmt_frame(3) + " " + v.fmt_frame(4) + "\\n")
`,
			expected: "0,0,800,30 0,0,50,30 50,0,750,30 0,38,800,40\n",
		},
		// shrink (deficit distribution): the mirror of grow. When the children's
		// main-axis total exceeds the available space, the deficit is shared
		// between shrinkable children weighted by `shrink`. The HStack root fills
		// its main axis to the available width, so a too-wide child set produces a
		// deficit the engine then carves off each shrinkable child.
		// hstack shrink: equal-weight children share the deficit evenly
		// 3 children × 400px = 1200 total. Available = 800. Deficit = 400.
		// shrink=1 each → total_shrink=3 → each loses 400/3 = 133 → 267 each.
		{
			name: "container_hstack_shrink_even",
			source: `
var Container h = HStack(0)
h.add(0, 400, 30, 1, 0, 3, 1)
h.add(0, 400, 30, 1, 0, 3, 1)
h.add(0, 400, 30, 1, 0, 3, 1)
h.compute(800, 600)
Console.write(h.fmt_frame(1) + " " + h.fmt_frame(2) + " " + h.fmt_frame(3) + "\\n")
`,
			expected: "0,0,267,30 267,0,267,30 534,0,267,30\n",
		},
		// hstack shrink: deficit split by weight (1 and 3)
		// 2 children × 500px = 1000 total. Available = 600. Deficit = 400.
		// shrink=1 + shrink=3 → total_shrink=4. Child 1 loses 400/4 = 100
		// (→ 400). Child 2 loses 400*3/4 = 300 (→ 200).
		{
			name: "container_hstack_shrink_weighted",
			source: `
var Container h = HStack(0)
h.add(0, 500, 30, 1, 0, 3, 1)
h.add(0, 500, 30, 1, 0, 3, 3)
h.compute(600, 100)
Console.write(h.fmt_frame(1) + " " + h.fmt_frame(2) + "\\n")
`,
			expected: "0,0,400,30 400,0,200,30\n",
		},
		// vstack shrink: children with shrink=0 hold at intrinsic size
		// Same deficit as the weighted test, but the first child has shrink=0
		// so it keeps its 500px width and the second absorbs the entire 400px
		// deficit (shrink=1, total_shrink=1).
		{
			name: "container_vstack_shrink_skip",
			source: `
var Container v = VStack(0)
v.add(0, 0, 500, 1, 0, 3, 0)
v.add(0, 0, 500, 1, 0, 3, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,800,500 0,500,800,100\n",
		},
		// percent sizing: LEN_PERCENT resolves to p% of the bounded cross axis
		// (the parent's available width for a VStack child). On an unbounded axis
		// (a stack's main axis during measure) it stays 0 so grow/shrink still
		// drive the layout. `add_kind` is the explicit-size escape hatch taking
		// `LEN_*` constants directly; `add_len` takes `LayoutLength` enum values.
		// vstack percent: 50% and 25% of the available width
		// Available width = 800. Child 1 → 400px (50%), child 2 → 200px (25%).
		// Heights are fixed. align=start (0) positions both at the left edge.
		{
			name: "container_vstack_percent",
			source: `
var Container v = VStack(0)
v.add_kind(0, LEN_PERCENT, 50, LEN_FIXED, 30, 1, 0, 0)
v.add_kind(0, LEN_PERCENT, 25, LEN_FIXED, 30, 1, 0, 0)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,400,30 0,30,200,30\n",
		},
		// Explicit LEN_* driven sizing via add_kind: each of the four cases
		// (LEN_AUTO, LEN_FIXED, LEN_PERCENT, LEN_FILL) resolves against the bounded
		// cross axis (VStack width = 800). On the unbounded main axis (height),
		// LEN_AUTO/LEN_FILL stay 0 so a flex weight would absorb the surplus; here
		// every child has a fixed height to keep the test deterministic.
		// vstack add_kind: LEN_FIXED / LEN_PERCENT / LEN_AUTO / LEN_FILL on the cross axis
		// Child 1 (LEN_FIXED 100) → 100px. Child 2 (LEN_PERCENT 50) → 400px.
		// Child 3 (LEN_AUTO) and child 4 (LEN_FILL) both fill the bounded axis.
		{
			name: "container_vstack_add_kind",
			source: `
var Container v = VStack(0)
v.add_kind(0, LEN_FIXED, 100, LEN_FIXED, 30, 1, 0, 0)
v.add_kind(0, LEN_PERCENT, 50, LEN_FIXED, 40, 1, 0, 0)
v.add_kind(0, LEN_AUTO, 0, LEN_FIXED, 50, 1, 0, 0)
v.add_kind(0, LEN_FILL, 0, LEN_FIXED, 60, 1, 0, 0)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + " " + v.fmt_frame(3) + " " + v.fmt_frame(4) + "\\n")
`,
			expected: "0,0,100,30 0,30,400,40 0,70,800,50 0,120,800,60\n",
		},
		// The ergonomic `add_len` form: LayoutLength enum values passed by value
		// (16-byte tag+payload across the call ABI — the aarch64 gap that
		// previously blocked this is fixed). Must produce the same frames as the
		// equivalent add_kind calls.
		// vstack add_len: LayoutLength enum values passed directly
		// Child 1 .fixed(100) → 100px. Child 2 .percent(50) → 400px.
		// Child 3 .auto and child 4 .fill both fill the bounded axis.
		{
			name: "container_vstack_add_len",
			source: `
var Container v = VStack(0)
v.add_len(0, LayoutLength.fixed(100), LayoutLength.fixed(30), 1, 0, 0)
v.add_len(0, LayoutLength.percent(50), LayoutLength.fixed(40), 1, 0, 0)
v.add_len(0, LayoutLength.auto, LayoutLength.fixed(50), 1, 0, 0)
v.add_len(0, LayoutLength.fill, LayoutLength.fixed(60), 1, 0, 0)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + " " + v.fmt_frame(3) + " " + v.fmt_frame(4) + "\\n")
`,
			expected: "0,0,100,30 0,30,400,40 0,70,800,50 0,120,800,60\n",
		},
		// add_to_len: LayoutLength sizing under an explicit parent container.
		// add_to_len sizes children of a nested hstack
		{
			name: "container_add_to_len",
			source: `
var Container v = VStack(0)
var int row = v.add_hstack(0, 0, 1)
v.add_to_len(row, 0, LayoutLength.fixed(100), LayoutLength.fixed(30), 1, 0, 0)
v.add_to_len(row, 0, LayoutLength.fixed(200), LayoutLength.fixed(40), 1, 0, 0)
v.compute(800, 600)
Console.write(v.fmt_frame(2) + " " + v.fmt_frame(3) + "\\n")
`,
			expected: "0,0,100,30 100,0,200,40\n",
		},
		// Legacy int-based `add` and `add_kind(LEN_FIXED, …)` produce identical
		// frames for the same logical size — `add(handle, w, h, …)` is just
		// `add_kind(handle, LEN_FIXED, w, LEN_FIXED, h, …)` when w/h are non-zero.
		// add_kind LEN_FIXED matches legacy add for the same pixel size
		{
			name: "container_add_kind_matches_legacy",
			source: `
var Container v = VStack(0)
v.add(0, 100, 30, 1)
v.add_kind(0, LEN_FIXED, 100, LEN_FIXED, 30, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,100,30 0,30,100,30\n",
		},
		// Intrinsic sizing (LEN_INTRINSIC) queries the native control's
		// `intrinsicContentSize` so a leaf can be added with no size hints. These
		// geometry tests use handle 0 (no native view → intrinsic reports 0), which
		// exercises the measure-branch wiring + the intrinsic_size(0) early return
		// on both backends without native calls; the native path is verified by
		// build/link success. The key behavioural point: LEN_INTRINSIC resolves to
		// the content size (0 here) rather than filling the axis like LEN_AUTO.
		// intrinsic: LEN_INTRINSIC resolves to 0 (not fill) for handle 0, unlike LEN_AUTO
		// HStack, ALIGN_START so children keep their measured cross (height)
		// instead of stretching. Child 1 height = LEN_INTRINSIC → 0; child 2
		// height = LEN_AUTO → fills the bounded 600. Both fixed 100px wide.
		{
			name: "container_intrinsic_vs_auto",
			source: `
var Container h = HStack(0)
h.add_kind(0, LEN_FIXED, 100, LEN_INTRINSIC, 0, 1, 0, ALIGN_START)
h.add_kind(0, LEN_FIXED, 100, LEN_AUTO, 0, 1, 0, ALIGN_START)
h.compute(800, 600)
Console.write(h.fmt_frame(1) + " " + h.fmt_frame(2) + "\\n")
`,
			expected: "0,0,100,0 100,0,100,600\n",
		},
		// intrinsic: add_intrinsic sizes both axes to content (0 for handle 0)
		// VStack, ALIGN_START. Child 1 = add_intrinsic → 0×0. Child 2 = legacy
		// add → fills width (800), fixed height 30.
		{
			name: "container_add_intrinsic",
			source: `
var Container v = VStack(0)
v.add_intrinsic(0, 1, 0, ALIGN_START)
v.add(0, 0, 30, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,0,0 0,0,800,30\n",
		},
		// intrinsic: per-axis — fill width, intrinsic height
		// VStack child: LEN_FILL width (fills 800), LEN_INTRINSIC height (0).
		// With ALIGN_START the height isn't stretched, so it stays 0 — proving
		// the two axes resolve independently via add_kind.
		{
			name: "container_intrinsic_per_axis",
			source: `
var Container v = VStack(0)
v.add_kind(0, LEN_FILL, 0, LEN_INTRINSIC, 0, 1, 0, ALIGN_START)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + "\\n")
`,
			expected: "0,0,800,0\n",
		},
		// Compositor hit test: pure rect math on the frame tree (no native calls).
		// Walks children front-to-back and returns the frontmost leaf containing
		// the point — here the three VStack rows stack top-to-bottom, so a point in
		// the middle row hits the middle leaf, and a point off-tree misses (-1).
		// `hit_test_index` returns the leaf's node index (root is 0); we use it with
		// zero handles so the geometry-only path is exercised without native views.
		// hit_test: returns the frontmost leaf index containing the point
		{
			name: "container_hit_test",
			source: `
var Container v = VStack(0)
v.add(0, 0, 30, 1)
v.add(0, 0, 30, 1)
v.add(0, 0, 30, 1)
v.compute(800, 600)
Console.write(v.hit_test_index(400, 10).to_string() + " ")
Console.write(v.hit_test_index(400, 45).to_string() + " ")
Console.write(v.hit_test_index(400, 999).to_string() + "\\n")
`,
			expected: "1 2 -1\n",
		},
		// Hit test resolves nested containers: the point is inside a leaf nested in
		// a row, and `hit_test_index` recurses through to that leaf's node index.
		// hit_test: recurses through nested containers to the leaf
		{
			name: "container_hit_test_nested",
			source: `
var Container v = VStack(8)
var int row = v.add_hstack(v.root_index(), 0, 1)
v.add_to(row, 0, 50, 30, 1)
v.add_to(row, 0, 60, 30, 1)
v.add(0, 0, 40, 1)
v.compute(800, 600)
// point inside the second child of the nested row (x in 50..110, y in 0..30)
Console.write(v.hit_test_index(80, 15).to_string() + "\\n")
`,
			expected: "3\n",
		},
		// ZStack paints children back-to-front, so the frontmost (last) child wins
		// a hit anywhere in the overlapping frame.
		// hit_test: zstack returns the frontmost (last) overlapping child
		{
			name: "container_hit_test_zstack",
			source: `
var Container z = ZStack()
z.add(0, 200, 80, 1)
z.add(0, 200, 80, 1)
z.compute(800, 600)
Console.write(z.hit_test_index(100, 40).to_string() + "\\n")
`,
			expected: "2\n",
		},
		// Dirty-rect tracking: a leaf enters the dirty list only when its resolved
		// frame changed since the last layout. The first `compute` marks every leaf
		// dirty (baseline is -1); an identical `compute` marks none; a resize that
		// moves/resizes a grow child marks just that child.
		// dirty-rect: only changed leaves are flagged across layout passes
		{
			name: "container_dirty_rect",
			source: `
var Container v = VStack(0)
v.add(0, 0, 30, 1)       // fixed-height leaf (index 1)
v.add(0, 0, 30, 1, 1)    // grow leaf (index 2)
v.compute(800, 600)
Console.write(v.dirty_count().to_string() + "\\n")   // first pass: both dirty
v.compute(800, 600)
Console.write(v.dirty_count().to_string() + "\\n")   // unchanged: none dirty
v.compute(800, 300)
// grow leaf shrinks (570 -> 270), fixed leaf stays put: only leaf 2 dirty
Console.write(v.dirty_count().to_string() + " " + v.dirty_rect(0) + "\\n")
`,
			expected: "2\n0\n1 0,30,800,270\n",
		},
		// Spacer: a flexible empty leaf (no handle) that, with grow, absorbs the
		// main-axis surplus and pushes the real controls apart. Here a VStack with
		// a grow spacer between two fixed-height leaves pins the leaves to the top
		// and bottom edges (the spacer fills the middle 540px).
		// spacer: a grow spacer pushes siblings to opposite edges
		{
			name: "container_spacer",
			source: `
var Container v = VStack(0)
v.add(0, 0, 30, 1)
v.add_spacer(1, 1)
v.add(0, 0, 30, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + " " + v.fmt_frame(3) + "\\n")
`,
			expected: "0,0,800,30 0,30,800,540 0,570,800,30\n",
		},
		// Block: a single-child container with insets. The child is measured into
		// the inner box (frame minus 2·padding) and placed at the inset origin. With
		// align=start the block keeps its content size (child + insets) rather than
		// stretching to the cross axis.
		// block: insets the single child by the padding on all sides
		{
			name: "container_block",
			source: `
var Container v = VStack(0)
var int b = v.add_block(10, 1, 0, ALIGN_START)
v.add_to_kind(b, 0, LEN_FIXED, 100, LEN_FIXED, 40, 1)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "0,0,120,60 10,10,100,40\n",
		},
		// A block with no child resolves to just its padding on each axis.
		// block: empty block resolves to 2·padding on both axes
		{
			name: "container_block_empty",
			source: `
var Container v = VStack(0)
var int b = v.add_block(10, 1, 0, ALIGN_START)
v.compute(800, 600)
Console.write(v.fmt_frame(1) + "\\n")
`,
			expected: "0,0,20,20\n",
		},
		// Incremental relayout: after the first `compute` every node has been
		// measured once. Marking only leaf 1 (and its ancestor, the root) dirty and
		// re-computing at the same size re-measures just that subtree — leaf 2's
		// measure count stays at 1, proving the clean subtree was skipped while the
		// frames remain correct.
		// incremental: only the dirty subtree is re-measured
		{
			name: "container_incremental",
			source: `
var Container v = VStack(0)
v.add(0, 0, 30, 1)       // leaf 1
v.add(0, 0, 30, 1, 1)    // leaf 2 (grow)
v.compute(800, 600)
v.mark_dirty(1)          // leaf 1 + root (up); not leaf 2
v.compute(800, 600)
Console.write(v.measure_count(0).to_string() + " ")
Console.write(v.measure_count(1).to_string() + " ")
Console.write(v.measure_count(2).to_string() + " ")
Console.write(v.fmt_frame(1) + " " + v.fmt_frame(2) + "\\n")
`,
			expected: "2 2 1 0,0,800,30 0,30,800,570\n",
		},
		// mark_dirty on the root re-measures the whole tree (down-propagation to
		// descendants), so every node's measure count advances again.
		// incremental: mark_dirty on root re-measures the entire tree
		{
			name: "container_incremental_root",
			source: `
var Container v = VStack(0)
v.add(0, 0, 30, 1)
v.add(0, 0, 30, 1, 1)
v.compute(800, 600)
v.mark_dirty(0)          // root + all descendants
v.compute(800, 600)
Console.write(v.measure_count(0).to_string() + " ")
Console.write(v.measure_count(1).to_string() + " ")
Console.write(v.measure_count(2).to_string() + "\\n")
`,
			expected: "2 2 2\n",
		},

		// ── REGRESSION: aarch64 buffer-cache register reuse ────────────────────────
		// The incremental-relayout skip in `measure` (early `return` of a cached size
		// when a node is clean) was long miscompiled on the aarch64 backend. The root
		// cause was NOT a label collision (an early hypothesis) but a register-cache
		// bug: `alloc_buffer_cache_reg` drew from the x23-x28 pool excluding only the
		// *current* scope's claimed registers, so a sub-scope (the ZStack loop body)
		// could reassign a register that an outer scope's `buffer_data_cache` Map
		// still referenced. On cache-Map restore the outer scope believed the
		// register still held its buffer pointer, when at runtime the sub-scope had
		// overwritten it — collapsing the post-loop `dirty` store onto `rh`, zeroing
		// out children's heights (width survived because it used a different buffer).
		// Fixed in `src/build_aarch64/build_access_node.ts` by treating
		// `callee_saved_regs_used` (a function-wide set) as permanently claimed.	// regression: zstack children keep their measured height
		{
			name: "aarch64_bug_zstack",
			source: `
var Container z = ZStack()
z.add(0, 100, 50, 1)
z.add(0, 200, 80, 1)
z.compute(800, 600)
Console.write(z.fmt_frame(1) + " " + z.fmt_frame(2) + "\\n")
`,
			expected: "0,0,200,80 0,0,200,80\n",
		},
	];

	batch.test(
		"container layout cases (one program per backend)",
		snippet_program(CASES),
		"container_layout_cases",
		snippet_expected(CASES),
		{ platform: "macos", audit: false },
	);
});
