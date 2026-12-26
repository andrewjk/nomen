import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { get_library } from "../../src/lib";
import { parse_skipping as parse } from "../parse_with_imports";

const system = get_library(path.resolve("core"));

describe("alert", () => {
	// Tier 1 #19 (GUI_PLAN): Alert — NSAlert, window-coordinated (runModal
	// blocks in its own modal loop, so it works with the manual loop). The
	// runtime test exercises construction, text, and buttons; `run` itself is
	// deliberately NOT called (it would block the test on dismissal).
	describe("Alert control", () => {
		test("Alert conforms to the Control trait (through a Control receiver)", () => {
			const input = `
import System
import System::Controls

func framed = (Control c, out string) {
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 800
	bc.max_height = 600
	var Size s = c.measure(bc)
	return "\\{s.width}x\\{s.height}"
}

pub func main = () {
	var Alert alert = Alert()
	Console.write(framed(alert) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("color_picker", () => {
	// Tier 1 #15 (GUI_PLAN): ColorPicker — NSColorWell / UIColorWell (iOS 14+).
	// 0-255 component API; the well opens the platform color panel on click.
	describe("ColorPicker control", () => {
		test("ColorPicker conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("ColorPicker trait", 300, 200)
	var ColorPicker well = ColorPicker(win)
	Console.write(measured(well) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("combo_box", () => {
	// GUI_PLAN Tier 2: ComboBox — NSComboBox (editable + completing) on macOS;
	// no iOS counterpart, so those blocks are deferred TODO stubs. Items live
	// in the combo box's internal list; text and selection are polled like
	// every other control in the manual loop.
	describe("ComboBox control", () => {
		test("ComboBox conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("ComboBox trait", 300, 200)
	var ComboBox combo = ComboBox(win)
	Console.write(measured(combo) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("date_picker", () => {
	// Tier 1 #14 (GUI_PLAN): DatePicker — NSDatePicker (clock+calendar style) /
	// UIDatePicker. Values travel as epoch seconds; the round trip is exact.
	describe("DatePicker control", () => {
		test("DatePicker conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("DatePicker trait", 300, 200)
	var DatePicker picker = DatePicker(win)
	Console.write(measured(picker) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("image_view", () => {
	// Tier 1 #13 (GUI_PLAN): ImageView — NSImageView / UIImageView. File path or
	// named system symbol first; a failed load leaves the view empty.
	describe("ImageView control", () => {
		test("ImageView conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("ImageView trait", 300, 300)
	var ImageView pic = ImageView(win)
	Console.write(measured(pic) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("level_indicator", () => {
	// Tier 1 #16 (GUI_PLAN): LevelIndicator — NSLevelIndicator (macOS-only).
	// Star/capacity/rating display; style + value/max round trip.
	describe("LevelIndicator control", () => {
		test("LevelIndicator conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("LevelIndicator trait", 300, 200)
	var LevelIndicator stars = LevelIndicator(win)
	Console.write(measured(stars) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("list_view", () => {
	// GUI_PLAN Tier 2: List / Table — single-column ListView (NSTableView,
	// cell-based) on macOS; iOS (UITableView) deferred with TODO stubs. The
	// data source bridge keeps rows in C globals read by the delegate IMPs —
	// one ListView per process. A multi-column Table with view-based reusable
	// cells is a later step. Named `ListView` (not `List`) to keep clear of
	// the stdlib `List<T>`.
	describe("ListView control", () => {
		test("ListView conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("List trait", 300, 200)
	var ListView list = ListView(win)
	Console.write(measured(list) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("menu", () => {
	// GUI_PLAN Tier 2: Menu (context) — NSMenu attached to any control's handle
	// on macOS; iOS presentation (UIContextMenuInteraction) is deferred with
	// TODO stubs. Item clicks are recorded by a shared target and polled via
	// clicked_item (edge-triggered); the click path itself needs a live
	// right-click, so headless tests cover the model surface.
	describe("Menu control", () => {
		test("Menu is not a laid-out control (measure reports 0x0)", () => {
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
	var menu = Menu()
	Console.write(measured(menu) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("on_click_errors", () => {
	// The `.on_<event>(closure)` desugar's checker rules (docs/HANDLERS.md,
	// "Checker rules") — one clear error each. The happy path is exercised by
	// the runtime test (gui/on_click.test.ts); these pin the rejection shapes.

	// A canonical host: the registration sites below swap in per rule.
	const HOST_PRELUDE = `
import System
import System::Controls

mv struct ClickApp : App {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
	}

	pub func start = (ref self, ref Window win {}) {
		${"REGISTRATION"}
	}
}

pub func main = (Init init) {
	var Window win = Window("handlers", 200, 140)
	var ClickApp app = ClickApp(win)
	win.run(mv app)
}
`;

	function check_with_registration(registration: string) {
		const input = HOST_PRELUDE.replace("REGISTRATION", registration);
		return parse(input, system).errors.map((e) => e.message);
	}

	describe("on_click checker rules", () => {
		test("valid registration produces no errors", () => {
			expect(check_with_registration(`self.btn.on_click(func () { })`)).toEqual([]);
		});

		test("receiver must end up in a field of the host", () => {
			// A local that never moves into a field: no arm can reach it.
			const input = `
import System
import System::Controls

mv struct ClickApp : App {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
	}

	pub func start = (ref self, ref Window win {}) {
		var Button local = Button(win, "Local")
		local.on_click(func () { })
	}
}

pub func main = (Init init) {
	var Window win = Window("handlers", 200, 140)
	var ClickApp app = ClickApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				".on_click needs the control in a field of 'ClickApp' — register on self.<field>, or on a local this method moves into one (self.<field> = mv <local>)",
			]);
		});

		test("a method handler, a null clear, and #init registration on a local", () => {
			const input = `
import System
import System::Controls

mv struct ClickApp : App {
	mv Button btn

	pub func #init = (ref self, Window window) {
		var btn = Button(window, "Go")
		btn.on_click(self.go)
		self.btn = mv btn
	}

	func go = (ref self, ref Window win {}) {
		self.btn.on_click(null)
	}
}

pub func main = (Init init) {
	var Window win = Window("handlers", 200, 140)
	var ClickApp app = ClickApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});

		test("a method handler must exist and take (ref self, ref Window win)", () => {
			expect(check_with_registration(`self.btn.on_click(self.missing)`)).toEqual([
				"'ClickApp' has no method 'missing'",
			]);
			expect(check_with_registration(`self.btn.on_click(self.btn)`)).toEqual([
				".on_click(self.btn) names a field — the handler is a method of 'ClickApp' (or a closure)",
			]);
			expect(check_with_registration(`self.btn.on_click(self.start)`)).toEqual([]);
			expect(check_with_registration(`self.btn.on_click(5)`)).toEqual([
				".on_click takes one handler — a method (.on_click(self.<method>)), a closure, or null",
			]);
		});

		test("handler closures take no parameters", () => {
			expect(check_with_registration(`self.btn.on_click(func (int n) { })`)).toEqual([
				"handler closures take no parameters — the body sees `self` and the dispatch `win`",
			]);
		});

		test("no upvalue captures — outer locals are rejected", () => {
			const input = `
import System
import System::Controls

mv struct ClickApp : App {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
	}

	pub func start = (ref self, ref Window win {}) {
		var int clicks = 0
		self.btn.on_click(func () {
			clicks = clicks + 1
		})
	}
}

pub func main = (Init init) {
	var Window win = Window("handlers", 200, 140)
	var ClickApp app = ClickApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				"handler closures see `self` and the dispatch `win` — copy what you need into fields",
			]);
		});

		test("host reachability — non-App hosts cannot register", () => {
			const input = `
import System
import System::Controls

mv struct NotAnApp {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
	}

	pub func start = (ref self, ref Window win {}) {
		self.btn.on_click(func () { })
	}
}

pub func main = (Init init) {
	var Window win = Window("handlers", 200, 140)
	var NotAnApp app = NotAnApp(win)
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				"handlers dispatch from the run root — 'NotAnApp' is not owned by the app",
			]);
		});

		// Stage 2 (HANDLERS.md "Handler hosts beyond the root"): a composite the
		// app owns is a handler host in its own right — the dispatch forwards
		// down the static field path, so the registration is accepted.
		test("composite host reachable from the app is accepted", () => {
			const input = `
import System
import System::Controls

mv struct MyPager {
	mv Button prev
	mv Button next
	var int page = 0

	pub func #init = (ref self, Window window) {
		self.prev = Button(window, "<")
		self.next = Button(window, ">")
		self.prev.on_click(func () { self.page = self.page - 1 })
		self.next.on_click(func () { self.page = self.page + 1 })
	}
}

mv struct PagerApp : App {
	mv MyPager pager

	pub func #init = (ref self, Window window) {
		self.pager = MyPager(window)
	}
}

pub func main = (Init init) {
	var Window win = Window("my_pager", 200, 160)
	var PagerApp app = PagerApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});

		// Forwarding is transitive: App -> Middle (no handlers of its own) ->
		// Leaf (registers). Middle synthesizes a pure-forwarding handle_events.
		test("transitive host chains forward through intermediate structs", () => {
			const input = `
import System
import System::Controls

mv struct Leaf {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
		self.btn.on_click(func () { })
	}
}

mv struct Middle {
	mv Leaf leaf

	pub func #init = (ref self, Window window) {
		self.leaf = Leaf(window)
	}
}

mv struct ChainApp : App {
	mv Middle middle

	pub func #init = (ref self, Window window) {
		self.middle = Middle(window)
	}
}

pub func main = (Init init) {
	var Window win = Window("chain", 200, 160)
	var ChainApp app = ChainApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});

		// Stage 3 — id up-calls: a composite declares the event API (a method
		// taking the dispatch id), and the app-side registration hoists the
		// handler onto the app, synthesizes `run_handler`, and rewrites the site
		// to the enrollment call.
		test("composite event registration enrolls an up-call handler", () => {
			const input = `
import System
import System::Controls

mv struct MyPager {
	mv Button next
	var int page = 0
	var int page_change_id = -1
	var bool page_change_pending = false

	pub func #init = (ref self, Window window) {
		self.next = Button(window, ">")
	}

	pub func on_page_change = (ref self, int id) {
		self.page_change_id = id
	}

	pub func tick = (ref self, ref App owner, ref Window win {}) {
		if self.page_change_pending && self.page_change_id >= 0 {
			owner.run_handler(self.page_change_id, ref win)
		}
		self.page_change_pending = false
	}
}

mv struct PagerApp : App {
	mv MyPager pager

	pub func #init = (ref self, Window window) {
		self.pager = MyPager(window)
	}

	pub func start = (ref self, ref Window win {}) {
		self.pager.on_page_change(func () { })
	}

	// No manual tick: the desugar appends the per-frame owner forward
	// (\`pager.tick\`) to the app's synthesized dispatch pump at finalize.
	pub func frame = (ref self, ref Window win {}, FrameEvents ev) {
	}
}

pub func main = (Init init) {
	var Window win = Window("pager", 200, 160)
	var PagerApp app = PagerApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});

		// Without the composite's declared event API, the name resolves
		// ordinarily — the family is reserved on controls, not on composites.
		test("composite event without a declared API is a plain missing function", () => {
			const input = `
import System
import System::Controls

mv struct MyBox {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
	}
}

mv struct BoxApp : App {
	mv MyBox box

	pub func #init = (ref self, Window window) {
		self.box = MyBox(window)
	}

	pub func start = (ref self, ref Window win {}) {
		self.box.on_frobnicate(func () { })
	}
}

pub func main = (Init init) {
	var Window win = Window("box", 200, 160)
	var BoxApp app = BoxApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				"'MyBox' doesn't emit on_frobnicate events (no take_frobnicate drain)",
			]);
		});

		// The up-call dispatches through the APP's run_handler — a composite
		// cannot register an event handler on another composite.
		test("composite events register from the app only", () => {
			const input = `
import System
import System::Controls

mv struct Leaf {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
	}

	pub func on_page_change = (ref self, int id) {
	}
}

mv struct Wrapper {
	mv Leaf leaf
	var int seen = 0

	pub func #init = (ref self, Window window) {
		self.leaf = Leaf(window)
	}

	pub func arm = (ref self, ref Window win {}) {
		self.leaf.on_page_change(func () { })
	}
}

mv struct ChainApp : App {
	mv Wrapper wrapper

	pub func #init = (ref self, Window window) {
		self.wrapper = Wrapper(window)
	}
}

pub func main = (Init init) {
	var Window win = Window("chain", 200, 160)
	var ChainApp app = ChainApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				"up-call handlers dispatch through the app's run_handler — register .on_page_change from the app, not from 'Wrapper'",
			]);
		});

		// run_handler is the desugar's synthesized dispatch — a user declaration
		// collides with it on an enrolling app.
		test("run_handler is reserved on apps with up-call handlers", () => {
			const input = `
import System
import System::Controls

mv struct MyPager {
	mv Button next

	pub func #init = (ref self, Window window) {
		self.next = Button(window, ">")
	}

	pub func on_page_change = (ref self, int id) {
	}
}

mv struct PagerApp : App {
	mv MyPager pager

	pub func #init = (ref self, Window window) {
		self.pager = MyPager(window)
	}

	pub func run_handler = (ref self, int id, ref Window win {}) {
	}

	pub func start = (ref self, ref Window win {}) {
		self.pager.on_page_change(func () { })
	}
}

pub func main = (Init init) {
	var Window win = Window("pager", 200, 160)
	var PagerApp app = PagerApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				"'PagerApp' already declares run_handler — the .on_page_change desugar synthesizes it (the name is reserved on the app)",
			]);
		});

		test("unsupported events name the control's missing drain", () => {
			expect(check_with_registration(`self.btn.on_hover(func () { })`)).toEqual([
				"'Button' doesn't emit on_hover events (no take_hover drain)",
			]);
		});

		test("handle_events is reserved on handler hosts", () => {
			const input = `
import System
import System::Controls

mv struct ClickApp : App {
	mv Button btn

	pub func #init = (ref self, Window window) {
		self.btn = Button(window, "Go")
	}

	pub func handle_events = (ref self, ref Window win {}) {
	}

	pub func start = (ref self, ref Window win {}) {
		self.btn.on_click(func () { })
	}
}

pub func main = (Init init) {
	var Window win = Window("handlers", 200, 140)
	var ClickApp app = ClickApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				"'ClickApp' already declares handle_events — the .on_click desugar synthesizes it (the name is reserved on handler hosts)",
			]);
		});

		test("non-control receivers resolve ordinarily (function not found)", () => {
			const input = `
import System

mv struct Plain {
	var int n = 0

	pub func start = (ref self) {
		self.n.on_click(func () { })
	}
}
`;
			expect(parse(input, system).errors.map((e) => e.message)).toEqual([
				"'int' doesn't emit on_click events (no take_click drain)",
			]);
		});

		// Event routing precedence (docs/HANDLERS.md): a DECLARED event API wins
		// over the builtin table — even on a Control-conforming composite, and
		// even for the name on_click. A voice-only (non-GUI) widget declares its
		// own events the same way; nothing in the desugar is click-specific.
		test("Control-conforming composite with a declared API routes composite", () => {
			const input = `
import System
import System::Controls

mv struct MyPager : Control {
	mv Button prev
	mv Button next
	var int page = 0
	var int page_change_id = -1
	var bool page_change_pending = false

	pub func #init = (ref self, Window window) {
		self.prev = Button(window, "<")
		self.next = Button(window, ">")
	}

	pub func measure = (self, BoxConstraints constraints, out Size) {
		var s = Size()
		s.width = 120
		s.height = 24
		return s
	}

	pub func set_frame = (ref self, int x, int y, int width, int height) {
	}

	pub func intrinsic_size = (self, out Size) {
		var s = Size()
		s.width = 120
		s.height = 24
		return s
	}

	pub func on_page_change = (ref self, int id) {
		self.page_change_id = id
	}

	pub func tick = (ref self, ref App owner, ref Window win {}) {
		if self.page_change_pending && self.page_change_id >= 0 {
			owner.run_handler(self.page_change_id, ref win)
		}
		self.page_change_pending = false
	}
}

mv struct PagerApp : App {
	mv MyPager pager

	pub func #init = (ref self, Window window) {
		self.pager = MyPager(window)
	}

	pub func start = (ref self, ref Window win {}) {
		self.pager.on_page_change(func () { })
	}
}

pub func main = (Init init) {
	var Window win = Window("pager", 200, 160)
	var PagerApp app = PagerApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});

		// on_click itself is composite-eligible: a widget that declares
		// `on_click(id)` owns its own click source (e.g. a custom-drawn or
		// voice-activated control) and the desugar routes through enrollment —
		// the builtin table is only the Control-receiver default.
		test("declared on_click API on a custom widget routes composite", () => {
			const input = `
import System
import System::Controls

mv struct VoiceButton {
	var int press_id = -1
	var bool press_pending = false

	pub func on_click = (ref self, int id) {
		self.press_id = id
	}

	pub func tick = (ref self, ref App owner, ref Window win {}) {
		if self.press_pending && self.press_id >= 0 {
			owner.run_handler(self.press_id, ref win)
		}
		self.press_pending = false
	}

	pub func heard = (ref self) {
		self.press_pending = true
	}
}

mv struct VoiceApp : App {
	mv VoiceButton mic
	mv Text status
	mv Container grid
	var int heard = 0
	var int frames = 0

	pub func #init = (ref self, Window window) {
		self.mic = VoiceButton()
		self.status = Text(window)
		var Container grid = VStack(8)
		grid.add(self.status.handle, 0, 24, 1)
		self.grid = mv grid
	}

	pub func start = (ref self, ref Window win {}) {
		win.set_content(ref self.grid)
		self.mic.on_click(func () { self.heard = self.heard + 1 })
	}

	pub func frame = (ref self, ref Window win {}, FrameEvents ev) {
		self.frames = self.frames + 1
		if self.frames == 2 {
			self.mic.heard()
		}
		if self.frames == 3 {
			Console.write_line(self.heard.to_string())
			win.quit()
		}
	}
}

pub func main = (Init init) {
	var Window win = Window("voice", 200, 160)
	var VoiceApp app = VoiceApp(win)
	win.run(mv app)
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("outline_view", () => {
	// GUI_PLAN Tier 2: OutlineView — NSOutlineView (cell-based) on macOS; no iOS
	// counterpart, so those blocks are deferred TODO stubs. The data-source
	// bridge generalizes ListView's to a tree: nodes in a fixed-capacity
	// C-global pool, items passed as opaque (id)(index + 1) pointers.
	describe("OutlineView control", () => {
		test("OutlineView conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("OutlineView trait", 300, 200)
	var OutlineView outline = OutlineView(win)
	Console.write(measured(outline) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("popover", () => {
	// Tier 1 #21 (GUI_PLAN): Popover — NSPopover, anchored to any control
	// handle. show/dismiss are not exercised (they animate against a live
	// anchor view); sizing and shown-state are.
	describe("Popover control", () => {
		test("Popover conforms to the Control trait (through a Control receiver)", () => {
			const input = `
import System
import System::Controls

func framed = (Control c, out string) {
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 800
	bc.max_height = 600
	var Size s = c.measure(bc)
	return "\\{s.width}x\\{s.height}"
}

pub func main = () {
	var Window win = Window("Popover trait", 300, 300)
	var Popover pop = Popover(win)
	Console.write(framed(pop) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("progress", () => {
	// Tier 1 #3 (GUI_PLAN): Progress — NSProgressIndicator (bar) / UIProgressView.
	// Determinate value 0..1 plus the indeterminate flag, polled per frame.
	describe("Progress control", () => {
		test("Progress conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Progress trait", 300, 200)
	var Progress bar = Progress(win)
	Console.write(measured(bar) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("radio", () => {
	// Tier 1 #5 (GUI_PLAN): Radio — NSButton radio type (macOS). Group exclusivity
	// is Nomen-level ("first selected wins" = uncheck the rest), so the runtime
	// test drives exactly that pattern over two buttons.
	describe("Radio control", () => {
		test("Radio conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Radio trait", 300, 200)
	var Radio r = Radio(win, "One")
	Console.write(measured(r) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("search_field", () => {
	// Tier 1 #8 (GUI_PLAN): SearchField — NSSearchField / UISearchTextField.
	// Cancel button + placeholder come free with the native class.
	describe("SearchField control", () => {
		test("SearchField conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("SearchField trait", 300, 200)
	var SearchField search = SearchField(win)
	Console.write(measured(search) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("secure_field", () => {
	// Tier 1 #7 (GUI_PLAN): SecureField — NSSecureTextField / UITextField
	// secureTextEntry. Passwords; a distinct native class from NSTextField, so a
	// distinct control. The runtime test proves the VALUE is readable back even
	// though the platform masks the display.
	describe("SecureField control", () => {
		test("SecureField conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("SecureField trait", 300, 200)
	var SecureField pw = SecureField(win)
	Console.write(measured(pw) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("segmented", () => {
	// Tier 1 #10 (GUI_PLAN): Segmented — NSSegmentedControl / UISegmentedControl.
	// Fixed segment count at construction; labels + selection set/poll.
	describe("Segmented control", () => {
		test("Segmented conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Segmented trait", 300, 200)
	var Segmented seg = Segmented(win, 2)
	Console.write(measured(seg) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("select", () => {
	// Tier 1 #9 (GUI_PLAN): Select — NSPopUpButton (macOS-first; iOS defers to a
	// picker/action sheet). add/remove items, poll selected_index.
	describe("Select control", () => {
		test("Select conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Select trait", 300, 200)
	var Select pick = Select(win)
	Console.write(measured(pick) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("separator_group_box", () => {
	// Tier 1 #17 (GUI_PLAN): Separator + GroupBox — two trivial NSBox-backed
	// files (separator style / primary style with a title), macOS-first.
	describe("Separator + GroupBox controls", () => {
		test("Separator/GroupBox conform to the Control trait", () => {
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
	var Window win = Window("Box trait", 300, 200)
	var Separator line = Separator(win)
	var GroupBox box = GroupBox(win, "X")
	Console.write(measured(line) + " " + measured(box) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("sheet", () => {
	// Tier 1 #20 (GUI_PLAN): Sheet — beginSheet:/UISheetPresentationController.
	// The sheet's contentView is just another layout root: content_window()
	// hands back a Window-shaped value that control constructors accept.
	// present/dismiss exist but are not exercised (they animate against a
	// real, visible host window).
	describe("Sheet control", () => {
		test("Sheet conforms to the Control trait (through a Control receiver)", () => {
			const input = `
import System
import System::Controls

func framed = (Control c, out string) {
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 800
	bc.max_height = 600
	var Size s = c.measure(bc)
	return "\\{s.width}x\\{s.height}"
}

pub func main = () {
	var Window win = Window("Sheet trait", 300, 300)
	var Sheet sheet = Sheet(win, 260, 140)
	Console.write(framed(sheet) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("slider", () => {
	// Tier 1 #2 (GUI_PLAN): Slider — NSSlider / UISlider. min/max/value, polled
	// per frame by the manual event loop. The runtime test drives the value API
	// through the AppKit runtime (both backends build + run the same program).
	describe("Slider control", () => {
		test("Slider conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Slider trait", 300, 200)
	var Slider sl = Slider(win, 0.0, 10.0)
	Console.write(measured(sl) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("spinner", () => {
	// Tier 1 #4 (GUI_PLAN): Spinner — NSProgressIndicator (spinning style) on
	// macOS, UIActivityIndicatorView on iOS. start/stop with the state tracked
	// at the Nomen level (no native isSpinning getter).
	describe("Spinner control", () => {
		test("Spinner conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Spinner trait", 300, 200)
	var Spinner spin = Spinner(win)
	Console.write(measured(spin) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("stepper", () => {
	// Tier 1 #11 (GUI_PLAN): Stepper — NSStepper / UIStepper. min/max/increment
	// + a polled value; pairs with a TextBox for "number input".
	describe("Stepper control", () => {
		test("Stepper conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Stepper trait", 300, 200)
	var Stepper step = Stepper(win)
	Console.write(measured(step) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("switch", () => {
	// Tier 1 #1 (GUI_PLAN): Switch — NSSwitch / UISwitch, the settings-style
	// toggle. The runtime test constructs one in a real window, drives the value
	// API, and reads it back through the AppKit runtime (both backends build +
	// run the same program).
	describe("Switch control", () => {
		test("Switch conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Switch trait", 300, 200)
	var Switch sw = Switch(win)
	Console.write(measured(sw) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("table", () => {
	// GUI_PLAN Tier 2: Table — multi-column NSTableView with VIEW-BASED
	// reusable cells on macOS; no plain embeddable iOS counterpart, so those
	// blocks are deferred TODO stubs. The bridge generalizes ListView's to a
	// grid (row-major C-global cell pool, fixed column count); AppKit recycles
	// the column-identified cell views through makeViewWithIdentifier as rows
	// scroll. Named `Table` with no stdlib collision (the ListView `List<T>`
	// lesson).
	describe("Table control", () => {
		test("Table conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Table trait", 300, 200)
	var Table table = Table(win, 4)
	Console.write(measured(table) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("tabs", () => {
	// GUI_PLAN Tier 2: Tabs — NSTabView on macOS; iOS has no counterpart
	// (UITabBarController is app-level chrome), so those blocks are deferred
	// TODO stubs. Pages host controls via content_window(index), which hands
	// back a Window-shaped value naming the page view (the Scrollable
	// `-contentView`-answers-self trick).
	describe("Tabs control", () => {
		test("Tabs conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Tabs trait", 300, 200)
	var Tabs tabs = Tabs(win, 3)
	Console.write(measured(tabs) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("text_view", () => {
	// Tier 1 #12 (GUI_PLAN): TextView — NSTextView / UITextView. Multiline
	// editing; sized explicitly by the container, value get/set round-trips
	// through the native text storage.
	describe("TextView control", () => {
		test("TextView conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("TextView trait", 300, 300)
	var TextView notes = TextView(win)
	Console.write(measured(notes) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});

describe("toggle", () => {
	// Tier 1 #6 (GUI_PLAN): Toggle — NSButton push-on/push-off / UIButton
	// selected. A Button variant that stays depressed until clicked again.
	describe("Toggle control", () => {
		test("Toggle conforms to the Control trait (measure / intrinsic_size)", () => {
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
	var Window win = Window("Toggle trait", 300, 200)
	var Toggle t = Toggle(win, "Italic")
	Console.write(measured(t) + "\\n")
}
`;
			expect(parse(input, system).errors).toEqual([]);
		});
	});
});
