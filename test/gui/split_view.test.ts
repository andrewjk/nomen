import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../../src/lib.ts";
import parse from "../../src/parse.ts";
import build_and_check_output from "../build_and_check_output";

const system = get_library(path.resolve("core"));

// GUI_PLAN Tier 2: SplitView — NSSplitView panes as layout roots on macOS;
// iOS (UISplitViewController is view-controller-level) is deferred with TODO
// stubs. Panes host controls via content_window(index) (the Scrollable
// `-contentView`-answers-self trick); divider positions are programmatic
// (set_position / position).
describe("SplitView control", () => {
	test("SplitView conforms to the Control trait (measure / intrinsic_size)", () => {
		const input = `
import System
import System::Controls

func measured = (Control c, out string) {
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 800
	bc.max_height = 600
	var Size s = c.measure(bc)
	return "\\{s.width}x\\{s.height}"
}

pub func main = () {
	var Window win = Window("SplitView trait", 300, 200)
	var SplitView split = SplitView(win, 3, false)
	Console.write(measured(split) + "\\n")
}
`;
		expect(parse(input, system).errors).toEqual([]);
	});

	// The divider-holding delegate: re-framing the split (set_frame — the
	// same re-entry a window resize takes) must PRESERVE the divider, not
	// re-divide the panes equally and not blow the panes through the wrong
	// axis. The re-frame height is deliberately ≠ the pinned position, so a
	// wrong-axis implementation (pane width = bounds height) reads back a
	// different number.
	test("re-framing preserves the divider position", { timeout: 120000 }, async () => {
		const input = `
import System
import System::Controls

pub func main = () {
	var Window win = Window("SplitView preserve", 320, 200)
	var SplitView split = SplitView(win, 2, true)
	split.set_frame(0, 0, 300, 100)
	split.set_position(100.0, 0)
	// Re-frame: the delegate keeps pane 0 at its pinned width (100) and
	// hands the delta to the last pane.
	split.set_frame(0, 0, 420, 150)
	var float kept = split.position()
	Console.write("kept=\\{kept as int}\\n")
}
`;
		const parsed = parse(input, system);
		expect(parsed.errors).toEqual([]);
		await build_and_check_output(input, "gui_split_preserve", "kept=100", true, {
			platform: "macos",
			audit: false,
		});
	});
});
