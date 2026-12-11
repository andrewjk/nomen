import { describe, test } from "vite-plus/test";

import build_and_check_output from "../build_and_check_output";
import { HELPERS } from "./canvas_helpers";

// TerminalView: a Term::Terminal drawn on a Canvas. Drawing is read back with
// `pixel`; keys, the mouse and the wheel are synthesized at the canvas view
// (canvas_helpers.ts) and come out of `take_output` encoded for the program.
// Menlo 13 pins the cells at 8 × 16 points, inside 4 points of padding.
// Nothing here touches the clipboard: Command-C/V would change the user's.

describe("TerminalView", () => {
	test("drawing, keys, selection and scrollback", { timeout: 300000 }, async () => {
		const input = `
import System
import System::Controls
import System::Term
${HELPERS}
func shown = (string s, out string) {
	return s.replace_all("\\x1b", "^[").replace_all("\\r", "^M").replace_all("\\x03", "^C")
}

pub func main = () {
	var win = Window("Terminal", 420, 300)
	var tv = TerminalView(win)
	tv.set_font(Font("Menlo", 13.0))
	tv.set_cursor_color(0x00ff00)
	tv.set_frame(0, 0, 408, 200)
	tv.update()
	Console.write_line("grid \\{tv.cols()}x\\{tv.rows()}")

	tv.feed("\\x1b[41mAB\\x1b[0m plain\\r\\nhello world foo\\r\\n")
	tv.update()
	Console.write_line("rows [\\{tv.row_text(0)}] [\\{tv.row_text(1)}]")
	// Under the baseline of row 0's first cell: the red background.
	Console.write_line("red \\{tv.pixel(6, 19) == TermColor.palette_rgb(1)} \\{tv.pixel(100, 19) == 0x1e1e1e}")
	// The cursor (row 2, column 0): hollow without the keyboard, solid with it.
	Console.write_line("hollow \\{tv.pixel(8, 44) == 0x1e1e1e} \\{tv.pixel(4, 44) == 0x00ff00}")
	tv.focus()
	tv.update()
	Console.write_line("block \\{tv.pixel(8, 44) == 0x00ff00}")
	// Blinking: off within a blink period, back on when output arrives; a program's
	// steady cursor (CSI 2 q) and set_cursor_blink(false) need no timed frames.
	tv.set_cursor_blink(true)
	const wait = tv.next_frame_ms()
	var went_off = false
	var waited = 0
	while !went_off && waited < 1500; waited += 50 {
		Time.sleep_ms(50)
		tv.update()
		went_off = tv.pixel(8, 44) == 0x1e1e1e
	}
	tv.feed("")
	tv.update()
	const back_on = tv.pixel(8, 44) == 0x00ff00
	tv.feed("\\x1b[2 q")
	const steady = tv.next_frame_ms()
	tv.feed("\\x1b[0 q")
	tv.set_cursor_blink(false)
	Console.write_line("blink \\{wait > 0 && wait <= 530} \\{went_off} \\{back_on} \\{steady} \\{tv.next_frame_ms()}")

	// Drag over "hello" (row 1, columns 0-4).
	send_mouse(tv.handle, 1, 5.0, 28.0, 1)
	send_mouse(tv.handle, 6, 38.0, 28.0, 0)
	send_mouse(tv.handle, 2, 38.0, 28.0, 0)
	tv.update()
	Console.write_line("drag [\\{tv.selection_text()}] \\{tv.pixel(6, 35) == 0x3a5a8a}")
	send_mouse(tv.handle, 1, 64.0, 28.0, 2)
	send_mouse(tv.handle, 2, 64.0, 28.0, 2)
	tv.update()
	Console.write_line("word [\\{tv.selection_text()}]")
	send_mouse(tv.handle, 1, 64.0, 12.0, 3)
	send_mouse(tv.handle, 2, 64.0, 12.0, 3)
	tv.update()
	Console.write_line("line [\\{tv.selection_text()}]")
	send_mouse(tv.handle, 1, 30.0, 12.0, 1)
	send_mouse(tv.handle, 6, 38.0, 28.0, 0)
	send_mouse(tv.handle, 2, 38.0, 28.0, 0)
	tv.update()
	Console.write_line("lines [\\{shown(tv.selection_text().replace_all("\\n", "|"))}]")

	// Typing: text, Enter, an arrow, Control-C.
	send_key(tv.handle, 0, 0, 0x78)
	send_key(tv.handle, 36, 0, 0)
	send_key(tv.handle, 126, 0, 0)
	send_key(tv.handle, 8, 0x40000, 0x63)
	tv.update()
	Console.write_line("keys [\\{shown(tv.take_output())}] [\\{tv.selection_text()}]")

	// Scrollback: the wheel looks back, typing comes back to the screen.
	var i = 1
	while i <= 30; i += 1 {
		tv.feed("line \\{i}\\r\\n")
	}
	tv.update()
	send_scroll(tv.handle, 0, 48)
	tv.update()
	Console.write_line("scrolled \\{tv.scrolled()}")
	send_key(tv.handle, 0, 0, 0x79)
	tv.update()
	Console.write_line("typed \\{tv.scrolled()} [\\{tv.take_output()}]")
	// Command-K clears the scrollback: nothing left to scroll to.
	send_key(tv.handle, 40, 0x100000, 0x6b)
	send_scroll(tv.handle, 0, 48)
	tv.update()
	Console.write_line("cleared \\{tv.scrolled()} [\\{tv.take_output()}]")

	// On the alternate screen the wheel sends arrow keys.
	tv.feed("\\x1b[?1049h")
	tv.update()
	send_scroll(tv.handle, 0, 32)
	tv.update()
	Console.write_line("alt [\\{shown(tv.take_output())}]")
	// A program that asked for the mouse gets the press, each new cell of the
	// drag, the release and the wheel; the view doesn't select.
	tv.feed("\\x1b[?1002h\\x1b[?1006h\\x1b[2;1Hhello")
	send_mouse_with(tv.handle, 1, 38.0, 28.0, 1, 0)
	send_mouse_with(tv.handle, 6, 60.0, 28.0, 0, 0x40000)
	send_mouse_with(tv.handle, 6, 62.0, 28.0, 0, 0)
	send_mouse_with(tv.handle, 2, 62.0, 28.0, 0, 0)
	// With Shift held the view selects as usual.
	send_mouse(tv.handle, 1, 5.0, 28.0, 1)
	send_mouse(tv.handle, 6, 38.0, 28.0, 0)
	send_mouse(tv.handle, 2, 38.0, 28.0, 0)
	tv.update()
	Console.write_line("mouse [\\{shown(tv.take_output())}] [\\{tv.selection_text()}]")
	// The wheel is reported where the real pointer is: check the button and count.
	send_scroll(tv.handle, 0, 32)
	tv.update()
	const wheel = tv.take_output()
	const ups = wheel.length - wheel.replace_all("\\x1b[<64;", "").length
	Console.write_line("wheel \\{wheel.starts_with("\\x1b[<64;")} \\{ups / 6}")
	tv.feed("\\x1b[?1002l")
	tv.feed("\\x1b[?1049l\\x1b[?2004h")
	tv.paste("hi")
	Console.write_line("paste [\\{shown(tv.take_output())}]")

	tv.feed("\\x1b]2;Shell\\x07\\x07\\x1b[6n")
	tv.update()
	Console.write_line("title \\{tv.take_title_changed()} \\{tv.title()} \\{tv.take_title_changed()} bell \\{tv.take_bell()} \\{tv.take_bell()}")
	Console.write_line("reply [\\{shown(tv.take_output())}]")

	// URLs (Command-click opens them): not the punctuation after one, nor a
	// closing parenthesis it didn't open.
	tv.feed("\\x1b[2J\\x1b[1;1H(https://ex.com/a_(b)), \\"file:///x\\" http://x.y.")
	tv.update()
	Console.write_line("urls [\\{tv.url_at(0, 0)}] [\\{tv.url_at(10, 0)}] [\\{tv.url_at(21, 0)}] [\\{tv.url_at(30, 0)}] [\\{tv.url_at(40, 0)}] [\\{tv.url_at(46, 0)}] [\\{tv.url_at(1, 1)}]")

	tv.set_frame(0, 0, 248, 104)
	tv.update()
	Console.write_line("resized \\{tv.cols()}x\\{tv.rows()}")
}
`;
		const expected =
			"grid 50x12\n" +
			"rows [AB plain] [hello world foo]\n" +
			"red true true\n" +
			"hollow true true\n" +
			"block true\n" +
			"blink true true true -1 -1\n" +
			"drag [hello] true\n" +
			"word [world]\n" +
			"line [AB plain]\n" +
			"lines [plain|hello]\n" +
			"keys [x^M^[[A^C] []\n" +
			"scrolled 3\n" +
			"typed 0 [y]\n" +
			"cleared 0 []\n" +
			"alt [^[[A^[[A]\n" +
			"mouse [^[[<0;5;2M^[[<48;8;2M^[[<0;8;2m] [hello]\n" +
			"wheel true 2\n" +
			"paste [^[[200~hi^[[201~]\n" +
			"title true Shell false bell true false\n" +
			"reply [^[[12;1R]\n" +
			"urls [] [https://ex.com/a_(b)] [] [file:///x] [http://x.y] [] []\n" +
			"resized 30x6\n";
		await build_and_check_output(input, "gui_terminal_view", expected, true);
	});

	test("runs a program on a pty", { timeout: 300000 }, async () => {
		const input = `
import System
import System::Controls
${HELPERS}
pub func main = () {
	var win = Window("Terminal", 420, 300)
	var tv = TerminalView(win)
	tv.set_font(Font("Menlo", 13.0))
	tv.set_frame(0, 0, 408, 200)
	tv.focus()
	// The shell waits for a line before asking the pty its size, so the size
	// it reports is the one run_pty set from the view (50 x 12).
	var p = Process("/bin/sh", ["-c", "printf '\\\\033]2;pty title\\\\007'; read a; stty size; read b; echo got:$b"])
	var child = p.spawn_pty(80, 24) !! return
	win.watch_fd(child.master_fd())
	win.wait_for_events(3000)
	var open = true
	var frames = 0
	var step = 0
	while open && frames < 200; frames += 1 {
		var _ = Window.process_events()
		open = tv.run_pty(ref child)
		if step == 0 && tv.title() == "pty title" {
			send_key(tv.handle, 36, 0, 0)
			step = 1
		}
		if step == 1 && tv.row_text(1) == "12 50" {
			send_key(tv.handle, 0, 0, 0x6f)
			send_key(tv.handle, 0, 0, 0x6b)
			send_key(tv.handle, 36, 0, 0)
			step = 2
		}
	}
	Console.write_line("open \\{open} step \\{step}")
	Console.write_line("rows [\\{tv.row_text(1)}] [\\{tv.row_text(2)}] [\\{tv.row_text(3)}]")
	win.unwatch_fd(child.master_fd())
	const code = child.wait() !! -1
	Console.write_line("exit \\{code}")
	win.run_continuously()
}
`;
		await build_and_check_output(
			input,
			"gui_terminal_view_pty",
			"open false step 2\nrows [12 50] [ok] [got:ok]\nexit 0\n",
			true,
		);
	});
});
