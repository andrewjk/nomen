import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "../build_and_check_output";
import { parse_program } from "../parse_with_imports";

// Method handlers (docs/HANDLERS.md, "Method handlers"): `.on_click(self.m)`
// names a method of the host; the registration is a runtime store into the
// host's slot for that control, so it can sit in #init (on a local the
// method then moves into a field), inside another handler (re-registering
// replaces the handler) or anywhere else; `.on_click(null)` unregisters.
describe("method handlers", () => {
	test(
		"register in #init, replace from a handler, then clear",
		{
			timeout: 300000,
		},
		async () => {
			const input = `
import System
import System::Controls

mv struct MethodApp : App {
	mv Button go
	mv Text label
	var int clicks = 0
	var int frames = 0

	pub func #init = (ref self, Window window) {
		self.label = Text(window)
		self.label.set_text("idle")
		var go = Button(window, "Go")
		go.on_click(self.first)
		self.go = mv go
	}

	func first = (ref self, ref Window win {}) {
		self.clicks += 1
		self.label.set_text("first")
		self.go.on_click(self.second)
	}

	func second = (ref self, ref Window win {}) {
		self.clicks += 1
		self.label.set_text("second")
		self.go.on_click(null)
	}

	// Synthesize the click at the AppKit seam: performClick: fires the
	// button's armed target/action (the ring recorder) synchronously — the
	// NEXT frame's handle_clicks drain runs the arm.
	pub func poke = (ref self, ref Window win {}) {
		#if META.arch == "c" && META.platform == "macos" {
			#raw {
				((void(*)(id, SEL, id))objc_msgSend)(
					(id)self->go.handle, sel_registerName("performClick:"), (id)0);
			}
		}
		#if META.arch == "aarch64" && META.platform == "macos" {
			#raw("c") {
				((void(*)(id, SEL, id))objc_msgSend)(
					(id)self->go.handle, sel_registerName("performClick:"), (id)0);
			}
		}
		#if META.arch == "c" && META.platform == "ios" {
			#raw {
				/* TODO: iOS (see #init) */
			}
		}
		#if META.arch == "aarch64" && META.platform == "ios" {
			#raw("c") {
				/* TODO: iOS (see #init) */
			}
		}
	}

	pub func frame = (ref self, ref Window win {}, FrameEvents ev) {
		self.frames += 1
		if self.frames == 2 || self.frames == 4 || self.frames == 6 {
			self.poke(ref win)
		}
		if self.frames == 8 {
			Console.write_line("\\{self.label.get_text()} \\{self.clicks}")
			win.quit()
		}
	}
}

pub func main = () {
	var win = Window("method handlers", 200, 140)
	var app = MethodApp(win)
	win.run(mv app)
}
`;
			await build_and_check_output(input, "gui_method_handlers", "second 2", true, {
				platform: "macos",
				audit: false,
			});
		},
	);

	// The registration fixes the handler's `(ref self, ref Window win)`, so the
	// "only read" warning must not say to drop the `ref`.
	test("a handler that ignores its window isn't told to drop the ref", () => {
		const parsed = parse_program(`
import System
import System::Controls

mv struct QuietApp : App {
	mv Button go
	var int clicks = 0

	pub func #init = (ref self, Window window) {
		var go = Button(window, "Go")
		go.on_click(self.clicked)
		self.go = mv go
	}

	func clicked = (ref self, ref Window win {}) {
		self.clicks += 1
	}
}

pub func main = () {
	var window = Window("Quiet", 200, 100)
	window.run(mv QuietApp(window))
}
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([]);
		expect(parsed.warnings.filter((w) => w.message.includes("is only read"))).toEqual([]);
	});
});
