import { describe, test } from "vite-plus/test";

import build_and_check_output from "../build_and_check_output";
import { HELPERS } from "./canvas_helpers";

// Canvas: drawing lands in the backing bitmap straight away (read back with
// `pixel`), and the view's input methods queue events that `take_event`
// reads. Input is synthesized at the AppKit seam: an NSEvent built here and
// handed straight to the view's -keyDown: / -mouseDown: / -scrollWheel:,
// which is where the window would deliver it. The window-level wait loop is
// exercised with `Window.wake()` and a watched pty.

describe("Canvas", () => {
	test("drawing, fonts and queued input", { timeout: 300000 }, async () => {
		const input = `
import System
import System::Controls
${HELPERS}
pub func main = () {
	var win = Window("Canvas", 320, 200)
	var canvas = Canvas(win)
	canvas.set_frame(0, 0, 300, 150)
	Console.write_line("size \\{canvas.width()}x\\{canvas.height()} \\{canvas.take_resized()} \\{canvas.take_resized()}")

	canvas.clear(0x102030)
	canvas.fill_rect(10.0, 10.0, 20.0, 20.0, 0xff8000)
	Console.write_line("pixels \\{canvas.pixel(15, 15)} \\{canvas.pixel(5, 5)} \\{canvas.pixel(300, 5)}")

	const font = Font("Menlo", 13.0)
	const fallback = Font("No Such Font Name", 13.0)
	Console.write_line("font \\{font.cell_width()} \\{font.cell_height()} \\{fallback.cell_width() > 0.0}")
	canvas.fill_rect(0.0, 40.0, 300.0, 20.0, 0x000000)
	canvas.draw_text(40.0, 40.0, "MMMM", font, 0xffffff, bold = true)
	var left = 999
	var right = -1
	var x = 0
	while x < 300 {
		var y = 40
		while y < 60 {
			if canvas.pixel(x, y) != 0 {
				if x < left {
					left = x
				}
				if x > right {
					right = x
				}
			}
			y += 1
		}
		x += 1
	}
	// Four cells from x = 40: the ink stays inside 40 + 4 * cell_width.
	Console.write_line("text \\{left >= 40 && left < 44} \\{right > 60 && right < 72}")

	canvas.set_frame(0, 0, 310, 160)
	Console.write_line("resized \\{canvas.take_resized()} \\{canvas.width()}x\\{canvas.height()} kept \\{canvas.pixel(15, 15)}")

	send_key(canvas.handle, 0, 0, 0x78)
	send_key(canvas.handle, 36, 0x40000, 0)
	send_key(canvas.handle, 126, 0, 0)
	send_mouse(canvas.handle, 1, 30.0, 20.0, 2)
	send_mouse(canvas.handle, 6, 60.0, 25.0, 0)
	send_mouse(canvas.handle, 2, 61.0, 26.0, 0)
	send_scroll(canvas.handle, 3, -4)
	var ev = CanvasEvent()
	while canvas.take_event(ref ev) {
		switch {
			case ev.kind == CANVAS_KEY {
				Console.write_line("key \\{ev.key_code} \\{ev.modifiers} [\\{codes(ev.text)}] [\\{codes(ev.base_text)}]")
			}
			case ev.kind == CANVAS_SCROLL {
				Console.write_line("scroll \\{ev.dx} \\{ev.dy}")
			}
			case _ {
				Console.write_line("mouse \\{ev.kind} \\{ev.x},\\{ev.y} b\\{ev.button} c\\{ev.clicks} \\{ev.modifiers}")
			}
		}
	}
	Console.write_line("focused \\{canvas.is_focused()} empty \\{!canvas.take_event(ref ev)}")
}
`;
		const expected =
			"size 300x150 true false\n" +
			"pixels 16744448 1056816 -1\n" +
			"font 8.0 16.0 true\n" +
			"text true true\n" +
			"resized true 310x160 kept 16744448\n" +
			"key 0 0 [120] [120]\n" +
			"key 36 262144 [13] [13]\n" +
			"key 126 8388608 [239.156.128] [239.156.128]\n" +
			"mouse 2 30.0,20.0 b1 c2 131072\n" +
			"mouse 3 60.0,25.0 b1 c0 131072\n" +
			"mouse 4 61.0,26.0 b1 c0 131072\n" +
			"scroll -3.0 -4.0\n" +
			"focused true empty true\n";
		await build_and_check_output(input, "gui_canvas", expected, true);
	});

	test("a waiting loop wakes for wake() and a watched fd", { timeout: 300000 }, async () => {
		const input = `
import System
import System::Controls

pub func main = () {
	var win = Window("Wait", 200, 100)
	win.wait_for_events(3000)
	// Drain whatever the new window queued, then wait for the wake.
	var _ = Window.process_events()
	Window.wake()
	var start = Time.now_ms()
	var _ = Window.process_events()
	Console.write_line("woke \\{Time.now_ms() - start < 1500}")

	var p = Process("/bin/sh", ["-c", "sleep 0.3; echo ready; sleep 5"])
	var child = p.spawn_pty(80, 24) !! return
	win.watch_fd(child.master_fd())
	start = Time.now_ms()
	var ready = false
	var frames = 0
	// Bounded by time, not frames: under load the new window's own events
	// wake a few frames too. A loop that didn't wait would spin thousands.
	while !ready && Time.now_ms() - start < 8000 {
		var _ = Window.process_events()
		const chunk = child.read() !! ""
		ready = chunk.contains("ready")
		frames += 1
	}
	// Each frame waited for the pty, an event or the 3 s limit: a handful of
	// frames, the last one when "ready" arrived 0.3 s in.
	const took = Time.now_ms() - start
	Console.write_line("ready \\{ready} \\{took >= 200 && took < 8000} \\{frames < 100}")
	win.unwatch_fd(child.master_fd())
	var _ = child.kill()
	var _ = child.wait()
	win.run_continuously()
}
`;
		await build_and_check_output(
			input,
			"gui_canvas_wait",
			"woke true\nready true true true\n",
			true,
		);
	});
});
