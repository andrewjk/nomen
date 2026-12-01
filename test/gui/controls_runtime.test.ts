import { test } from "vite-plus/test";

import build_and_check_output from "../build_and_check_output";
import { snippet_expected, snippet_program, type SnippetCase } from "../run_cases";

// Runtime round trips for the GUI controls: each case constructs its control
// in a real window, drives the value API, and reads it back through the AppKit
// runtime (both backends build + run the same program).
//
// A GUI program links the Controls library, which can't use the prebuilt
// system object — every one is a full single-TU build (~7s per backend). The
// cases share ONE program instead (see run_snippet_cases in run_cases.ts);
// each output line is prefixed with `[name] `, so a failure diff names the
// case. Programs that declare their own types (App conformers, composites,
// event handlers) keep their own builds in the per-control files.

const CASES: SnippetCase[] = [
	// alert: title/message round trip + buttons
	{
		name: "gui_alert",
		source: `
	var Alert alert = Alert()
	Console.write("'\\{alert.title()}' \\{alert.button_count()}")
	alert.set_title("Delete todo?")
	alert.set_message("This cannot be undone.")
	alert.add_button("Delete")
	alert.add_button("Cancel")
	Console.write(" '\\{alert.title()}' '\\{alert.message()}' \\{alert.button_count()}")
	Console.write("\\n")
`,
		expected: "'' 1 'Delete todo?' 'This cannot be undone.' 2\n",
	},
	// color_picker: set_rgb / rgb round trip
	{
		name: "gui_color_picker",
		source: `
	var Window win = Window("ColorPicker", 300, 200)
	var ColorPicker well = ColorPicker(win)
	well.set_rgb(255, 0, 128)
	var Rgb first = well.rgb()
	Console.write("\\{first.red},\\{first.green},\\{first.blue}")
	well.set_rgb(16, 64, 255)
	var Rgb second = well.rgb()
	Console.write(" \\{second.red},\\{second.green},\\{second.blue}")
	Console.write("\\n")
`,
		expected: "255,0,128 16,64,255\n",
	},
	// combo_box: items, selection, and free text round-trip
	{
		name: "gui_combo_box",
		source: `
	var Window win = Window("ComboBox", 260, 120)
	var ComboBox combo = ComboBox(win)
	combo.add_item("Red")
	combo.add_item("Green")
	combo.add_item("Blue")
	const string second = combo.item(1)
	Console.write("count=\\{combo.item_count()} item1=\\{second} ")
	combo.set_selected(2)
	Console.write("sel=\\{combo.selected_index()} ")
	combo.set_text("custom")
	const string text = combo.get_text()
	Console.write("text=\\{text} sel=\\{combo.selected_index()}\\n")
`,
		expected: "count=3 item1=Green sel=2 text=custom sel=2\n",
	},
	// combo_box: remove_all empties the item list
	{
		name: "gui_combo_box_clear",
		source: `
	var Window win = Window("ComboBox clear", 260, 120)
	var ComboBox combo = ComboBox(win)
	combo.add_item("One")
	combo.add_item("Two")
	combo.remove_all()
	Console.write("count=\\{combo.item_count()}\\n")
`,
		expected: "count=0\n",
	},
	// date_picker: epoch-seconds set / get round trip
	{
		name: "gui_date_picker",
		source: `
	var Window win = Window("DatePicker", 300, 200)
	var DatePicker picker = DatePicker(win)
	picker.set_time(1000000000)
	Console.write("\\{picker.time()}")
	picker.set_time(1234567890)
	Console.write(" \\{picker.time()}")
	Console.write("\\n")
`,
		expected: "1000000000 1234567890\n",
	},
	// form: rows pair labels with the caller's controls
	{
		name: "gui_form",
		source: `
	var win = Window("Form", 340, 220)
	var form = Form(win, "Sign in")
	const name = TextBox(win)
	name.set_placeholder("user")
	const agree = CheckBox(win)
	agree.set_title("I agree")
	var grid = Grid(1, 6)
	grid.padding = 8
	form.add_to(ref grid, grid.root_index(), 1)
	form.add_row(ref grid, "Name", name.handle, 24)
	form.add_row(ref grid, "Terms", agree.handle, 24)
	grid.layout(win)
	win.show()
	Console.write("rows=\\{form.rows} title=\\{form.box.get_title()}\\n")
`,
		expected: "rows=2 title=Sign in\n",
	},
	// form: add_row past the four-label cap is a no-op
	{
		name: "gui_form_cap",
		source: `
	var win = Window("Form cap", 340, 260)
	var form = Form(win, "Cap")
	const boxes = CheckBox(win)
	var grid = Grid(1, 6)
	grid.padding = 8
	form.add_to(ref grid, grid.root_index(), 1)
	form.add_row(ref grid, "a", boxes.handle, 24)
	form.add_row(ref grid, "b", boxes.handle, 24)
	form.add_row(ref grid, "c", boxes.handle, 24)
	form.add_row(ref grid, "d", boxes.handle, 24)
	form.add_row(ref grid, "e", boxes.handle, 24)
	grid.layout(win)
	win.show()
	Console.write("rows=\\{form.rows}\\n")
`,
		expected: "rows=4\n",
	},
	// image_view: set_symbol loads, a bad path clears, has_image reports
	{
		name: "gui_image_view",
		source: `
	var Window win = Window("ImageView", 300, 300)
	var ImageView pic = ImageView(win)
	if pic.has_image() { Console.write("1") } else { Console.write("0") }
	pic.set_symbol("gearshape")
	if pic.has_image() { Console.write("1") } else { Console.write("0") }
	pic.set_path("/nonexistent/nomen/missing.png")
	if pic.has_image() { Console.write("1") } else { Console.write("0") }
	Console.write("\\n")
`,
		expected: "010\n",
	},
	// level_indicator: style / max / value round trip
	{
		name: "gui_level_indicator",
		source: `
	var Window win = Window("LevelIndicator", 300, 200)
	var LevelIndicator stars = LevelIndicator(win)
	Console.write("\\{stars.value()}")
	stars.set_max(5.0)
	stars.set_value(3.0)
	Console.write(" \\{stars.value()}/\\{stars.max()}")
	stars.set_style(2)
	stars.set_value(7.5)
	Console.write(" \\{stars.value()}/\\{stars.max()}")
	Console.write("\\n")
`,
		expected: "0.000000 3.000000/5.000000 7.500000/5.000000\n",
	},
	// list_view: rows round-trip through the data source bridge
	{
		name: "gui_list_view",
		source: `
	var Window win = Window("List", 260, 200)
	var ListView list = ListView(win)
	list.add_row("alpha")
	list.add_row("beta")
	list.add_row("gamma")
	Console.write("count=\\{list.row_count()} ")
	const string second = list.row(1)
	Console.write("r1=\\{second} ")
	list.set_row(1, "beta!")
	const string updated = list.row(1)
	Console.write("up=\\{updated} ")
	list.remove_row(0)
	Console.write("after=\\{list.row_count()}\\n")
`,
		expected: "count=3 r1=beta up=beta! after=2\n",
	},
	// list_view: selection polls and is programmatically settable
	{
		name: "gui_list_view_selection",
		source: `
	var Window win = Window("List selection", 260, 200)
	var ListView list = ListView(win)
	list.add_row("one")
	list.add_row("two")
	list.add_row("three")
	Console.write("sel=\\{list.selected_row()} ")
	list.select_row(1)
	Console.write("now=\\{list.selected_row()} ")
	list.clear()
	Console.write("empty=\\{list.row_count()} sel=\\{list.selected_row()}\\n")
`,
		expected: "sel=-1 now=1 empty=0 sel=-1\n",
	},
	// menu: items + separators build; clicked_item polls -1 with no clicks
	{
		name: "gui_menu",
		source: `
	var Window win = Window("Menu", 260, 120)
	var btn = Button(win, "Right-click me")
	var menu = Menu()
	menu.add_item("Cut")
	menu.add_item("Copy")
	menu.add_separator()
	menu.add_item("Paste")
	menu.attach(btn.handle)
	// Entries include the separator; "Paste" is entry 3.
	Console.write("items=\\{menu.item_count()} clicked=\\{menu.clicked_item()} ")
	Console.write("still=\\{menu.clicked_item()}\\n")
`,
		expected: "items=4 clicked=-1 still=-1\n",
	},
	// number_input: set_value drives the stepper and mirrors the text
	{
		name: "gui_number_input",
		source: `
	var win = Window("NumberInput", 300, 120)
	var num = NumberInput(win)
	num.set_range(0.0, 10.0, 0.5)
	num.set_value(3.0)
	var float v = num.value()
	Console.write("v=\\{v} text=\\{num.box.get_text()} ")
	num.set_value(2.5)
	Console.write("half=\\{num.box.get_text()}\\n")
`,
		expected: "v=3.000000 text=3.000000 half=2.500000\n",
	},
	// number_input: add_to wires the pair into the caller's grid
	{
		name: "gui_number_input_grid",
		source: `
	var win = Window("NumberInput grid", 300, 120)
	var num = NumberInput(win)
	num.set_range(0.0, 10.0, 0.5)
	num.set_value(4.0)
	var grid = Grid(1, 6)
	grid.padding = 8
	num.add_to(ref grid, grid.root_index(), 1)
	grid.layout(win)
	win.show()
	Console.write_line("laid out")
`,
		expected: "laid out\n",
	},
	// otp_input: code concatenates the five fields; clear empties them
	{
		name: "gui_otp_input",
		source: `
	var win = Window("OtpInput", 300, 120)
	var otp = OtpInput(win)
	otp.f0.set_text("1")
	otp.f1.set_text("2")
	otp.f2.set_text("3")
	otp.f3.set_text("4")
	otp.f4.set_text("5")
	var string c = otp.code()
	Console.write("code=\\{c} ")
	otp.clear()
	var string empty = otp.code()
	Console.write("after=\\{empty}\\n")
`,
		expected: "code=12345 after=\n",
	},
	// otp_input: add_to wires the row into the caller's grid
	{
		name: "gui_otp_input_grid",
		source: `
	var win = Window("OtpInput grid", 300, 120)
	var otp = OtpInput(win)
	var grid = Grid(1, 6)
	grid.padding = 8
	otp.add_to(ref grid, grid.root_index(), 1)
	grid.layout(win)
	win.show()
	Console.write_line("laid out")
`,
		expected: "laid out\n",
	},
	// outline_view: tree builds top-down; expand + selection poll
	{
		name: "gui_outline_view",
		source: `
	var Window win = Window("OutlineView", 260, 220)
	var OutlineView outline = OutlineView(win)
	outline.add_item("Root A", -1)
	outline.add_item("Child 1", 0)
	outline.add_item("Child 2", 0)
	outline.add_item("Root B", -1)
	outline.set_expanded(0, true)
	Console.write("count=\\{outline.count()} sel=\\{outline.selected_row()}\\n")
`,
		expected: "count=4 sel=-1\n",
	},
	// pagination: select/next/prev clamp to the page count
	{
		name: "gui_pagination",
		source: `
	var win = Window("Pagination", 300, 120)
	var pag = Pagination(win, 3)
	pag.select(2)
	var int at = pag.page()
	pag.next()
	var int clamped = pag.page()
	pag.prev()
	pag.prev()
	pag.prev()
	var int floor = pag.page()
	Console.write("at=\\{at} clamp=\\{clamped} floor=\\{floor}\\n")
`,
		expected: "at=2 clamp=2 floor=0\n",
	},
	// pagination: handles resolve and spare page buttons hide
	{
		name: "gui_pagination_handles",
		source: `
	var win = Window("Pagination handles", 300, 120)
	var pag = Pagination(win, 2)
	var uint64 p1 = pag.page_handle(1)
	var uint64 p4 = pag.page_handle(4)
	Console.write("p1=\\{p1 != 0} spare=\\{p4 != 0} hidden=\\{pag.b4.is_hidden()}\\n")
`,
		expected: "p1=true spare=true hidden=true\n",
	},
	// popover: content size round trip + shown state
	{
		name: "gui_popover",
		source: `
	var Window win = Window("Popover", 300, 300)
	var Button anchor = Button(win, "Options")
	var Popover pop = Popover(win)
	var PopSize first = pop.content_size()
	Console.write("\\{first.width}x\\{first.height} \\{pop.is_shown()}")
	pop.set_content_size(240, 180)
	var PopSize now = pop.content_size()
	Console.write(" \\{now.width}x\\{now.height}")
	Console.write("\\n")
`,
		expected: "200x120 false 240x180\n",
	},
	// progress: value round trip + indeterminate flag
	{
		name: "gui_progress",
		source: `
	var Window win = Window("Progress", 300, 200)
	var Progress bar = Progress(win)
	Console.write("\\{bar.value()}")
	bar.set_value(0.25)
	Console.write(" \\{bar.value()}")
	if bar.is_indeterminate() { Console.write(" spin") } else { Console.write(" bar") }
	bar.set_indeterminate(true)
	if bar.is_indeterminate() { Console.write(" spin") } else { Console.write(" bar") }
	bar.set_indeterminate(false)
	bar.set_value(1.0)
	Console.write(" \\{bar.value()}")
	Console.write("\\n")
`,
		expected: "0.000000 0.250000 bar spin 1.000000\n",
	},
	// radio: Nomen-level group: selecting one unchecks the other
	{
		name: "gui_radio",
		source: `
	var Window win = Window("Radio", 300, 200)
	var Radio left = Radio(win, "Left")
	var Radio right = Radio(win, "Right")
	left.set_checked(true)
	if left.is_checked() { Console.write("1") } else { Console.write("0") }
	if right.is_checked() { Console.write("1") } else { Console.write("0") }
	Console.write(" ")
	// First-selected-wins: the group check flips the new one on and the old
	// one off (the control has no native exclusivity).
	right.set_checked(true)
	left.set_checked(false)
	if left.is_checked() { Console.write("1") } else { Console.write("0") }
	if right.is_checked() { Console.write("1") } else { Console.write("0") }
	Console.write("\\n")
`,
		expected: "10 01\n",
	},
	// scrollable: content_window hosts controls; scroll_to_top zeroes the offset
	{
		name: "gui_scrollable",
		source: `
	var Window win = Window("Scrollable", 300, 200)
	var Scrollable scroll = Scrollable(win)
	const Window content = scroll.content_window()
	var grid = Grid(1, 6)
	grid.padding = 8
	var row_a = Text(content)
	row_a.set_text("Row A")
	var row_b = Text(content)
	row_b.set_text("Row B")
	var row_c = Text(content)
	row_c.set_text("Row C")
	var row_d = Text(content)
	row_d.set_text("Row D")
	var row_e = Text(content)
	row_e.set_text("Row E")
	var row_f = Text(content)
	row_f.set_text("Row F")
	var row_g = Text(content)
	row_g.set_text("Row G")
	var row_h = Text(content)
	row_h.set_text("Row H")
	grid.add(row_a.handle, 0, 24, 1)
	grid.add(row_b.handle, 0, 24, 1)
	grid.add(row_c.handle, 0, 24, 1)
	grid.add(row_d.handle, 0, 24, 1)
	grid.add(row_e.handle, 0, 24, 1)
	grid.add(row_f.handle, 0, 24, 1)
	grid.add(row_g.handle, 0, 24, 1)
	grid.add(row_h.handle, 0, 24, 1)
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 240
	const Size cs = grid.measure(bc)
	scroll.set_content_size(cs.width, cs.height)
	grid.layout(content)
	scroll.scroll_to_top()
	Console.write("scroll y=\\{scroll.scroll_offset_y()}\\n")
`,
		expected: "scroll y=0\n",
	},
	// scrollable: short content clamps to the viewport (top-anchored)
	{
		name: "gui_scrollable_short",
		source: `
	var win = Window("Scrollable short", 300, 200)
	var scroll = Scrollable(win)
	var content = scroll.content_window()
	var grid = Grid(1, 8)
	var row_a = Text(content)
	row_a.set_text("A")
	var row_b = Text(content)
	row_b.set_text("B")
	var row_c = Text(content)
	row_c.set_text("C")
	grid.add(row_a.handle, 0, 24, 1)
	grid.add(row_b.handle, 0, 24, 1)
	grid.add(row_c.handle, 0, 24, 1)
	var root = Grid(1, 6)
	root.add(scroll.handle, 0, 100, 1)
	root.layout(win)
	var BoxConstraints bc = BoxConstraints()
	bc.max_width = 300
	const Size cs = grid.measure(bc)
	scroll.set_content_size(cs.width, cs.height)
	grid.layout(content)
	// A document shorter than its clip view would sit at the clip's BOTTOM
	// (the doc view is unflipped), rendering the list bunched at the bottom
	// of the scroll region. The clamp fills the viewport, so row A stays at
	// the top (y=0) of the document.
	Console.write("content=" + cs.height.to_string()
		+ " doc=" + content.content_height().to_string()
		+ " row=" + grid.fmt_frame(1) + "\\n")
`,
		expected: "content=88 doc=100 row=0,0,300,24\n",
	},
	// search_field: set_text / get_text round trip
	{
		name: "gui_search_field",
		source: `
	var Window win = Window("SearchField", 300, 200)
	var SearchField search = SearchField(win)
	Console.write("\\{search.get_text()}")
	search.set_text("nomen")
	Console.write(" \\{search.get_text()}")
	Console.write("\\n")
`,
		expected: " nomen\n",
	},
	// secure_field: set_text / get_text round trip on the masked value
	{
		name: "gui_secure_field",
		source: `
	var Window win = Window("SecureField", 300, 200)
	var SecureField pw = SecureField(win)
	Console.write(pw.get_text())
	pw.set_text("hunter2")
	Console.write(" \\{pw.get_text()}")
	pw.set_text("")
	Console.write(" \\{pw.get_text()}")
	Console.write("\\n")
`,
		expected: " hunter2 \n",
	},
	// segmented: labels, count, and selection round trip
	{
		name: "gui_segmented",
		source: `
	var Window win = Window("Segmented", 300, 200)
	var Segmented seg = Segmented(win, 3)
	seg.set_label(0, "Day")
	seg.set_label(1, "Week")
	seg.set_label(2, "Month")
	Console.write("\\{seg.count()} \\{seg.selected_index()}")
	seg.set_selected(2)
	Console.write(" \\{seg.selected_index()}")
	seg.set_selected(0)
	Console.write(" \\{seg.selected_index()}")
	Console.write("\\n")
`,
		expected: "3 0 2 0\n",
	},
	// select: items, selection, and clear round trip
	{
		name: "gui_select",
		source: `
	var Window win = Window("Select", 300, 200)
	var Select pick = Select(win)
	pick.add_item("Red")
	pick.add_item("Green")
	pick.add_item("Blue")
	Console.write("\\{pick.count()} \\{pick.selected_index()}")
	pick.select_index(2)
	Console.write(" \\{pick.selected_index()}")
	pick.clear_items()
	Console.write(" \\{pick.count()} \\{pick.selected_index()}")
	Console.write("\\n")
`,
		expected: "3 0 2 0 -1\n",
	},
	// separator_group_box: Separator: box type is the native separator style
	{
		name: "gui_separator",
		source: `
	var Window win = Window("Separator", 300, 200)
	var Separator line = Separator(win)
	Console.write("\\{line.box_type()}")
	line.set_frame(8, 8, 280, 4)
	Console.write(" ok\\n")
`,
		expected: "2 ok\n",
	},
	// separator_group_box: GroupBox: title round trip + boxed style
	{
		name: "gui_group_box",
		source: `
	var Window win = Window("GroupBox", 300, 200)
	var GroupBox box = GroupBox(win, "Account")
	Console.write("\\{box.box_type()} \\{box.get_title()}")
	box.set_title("Network")
	Console.write(" \\{box.get_title()}")
	Console.write("\\n")
`,
		expected: "0 Account Network\n",
	},
	// sheet: title round trip, content window, presentation state
	{
		name: "gui_sheet",
		source: `
	var Window win = Window("Sheet host", 300, 300)
	var Sheet sheet = Sheet(win, 260, 140)
	sheet.set_title("Settings")
	Console.write("'\\{sheet.get_title()}' \\{sheet.is_presented()}")
	var Window content = sheet.content_window()
	var Button ok = Button(content, "OK")
	if ok.handle != 0 { Console.write(" hosted") } else { Console.write(" empty") }
	Console.write("\\n")
`,
		expected: "'Settings' false hosted\n",
	},
	// slider: min/max/value round trip (value clamps to the range)
	{
		name: "gui_slider",
		source: `
	var Window win = Window("Slider", 300, 200)
	var Slider sl = Slider(win, 0.0, 100.0)
	Console.write("\\{sl.value()}")
	sl.set_value(50.0)
	Console.write(" \\{sl.value()}")
	sl.set_value(150.0)
	Console.write(" \\{sl.value()}")
	sl.set_min(10.0)
	sl.set_max(20.0)
	sl.set_value(0.0)
	Console.write(" \\{sl.value()}")
	Console.write("\\n")
`,
		expected: "0.000000 50.000000 100.000000 10.000000\n",
	},
	// spinner: start / stop flips is_spinning
	{
		name: "gui_spinner",
		source: `
	var Window win = Window("Spinner", 300, 200)
	var Spinner spin = Spinner(win)
	if spin.is_spinning() { Console.write("spin") } else { Console.write("idle") }
	Console.write(" ")
	spin.start()
	if spin.is_spinning() { Console.write("spin") } else { Console.write("idle") }
	Console.write(" ")
	spin.stop()
	if spin.is_spinning() { Console.write("spin") } else { Console.write("idle") }
	Console.write("\\n")
`,
		expected: "idle spin idle\n",
	},
	// split_view: panes host layouts; divider position sets and reads back
	{
		name: "gui_split_view",
		source: `
	var Window win = Window("SplitView", 320, 200)
	var SplitView split = SplitView(win, 2, true)
	const Window left = split.content_window(0)
	const Window right = split.content_window(1)
	var label_0 = Text(left)
	label_0.set_text("Left pane")
	var label_1 = Text(right)
	label_1.set_text("Right pane")
	var grid_0 = Grid(1, 0)
	grid_0.padding = 8
	grid_0.add(label_0.handle, 0, 24, 1)
	var grid_1 = Grid(1, 0)
	grid_1.padding = 8
	grid_1.add(label_1.handle, 0, 24, 1)
	grid_0.layout(left)
	grid_1.layout(right)
	split.set_position(100.0, 0)
	const float pos = split.position()
	Console.write("count=\\{split.count()} pos=\\{pos as int}\\n")
`,
		expected: "count=2 pos=100\n",
	},
	// stepper: min/max/increment/value round trip
	{
		name: "gui_stepper",
		source: `
	var Window win = Window("Stepper", 300, 200)
	var Stepper step = Stepper(win)
	step.set_min(0.0)
	step.set_max(10.0)
	step.set_increment(2.0)
	step.set_value(4.0)
	Console.write("\\{step.value()}")
	step.set_value(10.0)
	Console.write(" \\{step.value()}")
	Console.write("\\n")
`,
		expected: "4.000000 10.000000\n",
	},
	// switch: set_checked / is_checked round trip through NSSwitch
	{
		name: "gui_switch",
		source: `
	var Window win = Window("Switch", 300, 200)
	var Switch sw = Switch(win)
	if sw.is_checked() { Console.write("on") } else { Console.write("off") }
	Console.write(" ")
	sw.set_checked(true)
	if sw.is_checked() { Console.write("on") } else { Console.write("off") }
	Console.write(" ")
	sw.set_checked(false)
	if sw.is_checked() { Console.write("on") } else { Console.write("off") }
	Console.write("\\n")
`,
		expected: "off on off\n",
	},
	// table: grid round-trips cells; selection is programmatically settable
	{
		name: "gui_table",
		source: `
	var Window win = Window("Table", 340, 200)
	var Table table = Table(win, 3)
	table.set_header(0, "Name")
	table.set_header(1, "Qty")
	table.set_header(2, "Price")
	table.add_row()
	table.add_row()
	table.set_cell(0, 0, "apples")
	table.set_cell(0, 1, "12")
	table.set_cell(0, 2, "0.40")
	table.set_cell(1, 0, "pears")
	const string c10 = table.cell(1, 0)
	Console.write("grid=\\{table.row_count()}x\\{table.col_count()} c10=\\{c10} ")
	table.select_row(1)
	Console.write("sel=\\{table.selected_row()} ")
	const string oob = table.cell(5, 5)
	Console.write("oob=\\{oob}\\n")
`,
		expected: "grid=2x3 c10=pears sel=1 oob=\n",
	},
	// table: remove_row shifts the tail rows; clear empties the grid
	{
		name: "gui_table_shift",
		source: `
	var Window win = Window("Table shift", 340, 200)
	var Table table = Table(win, 2)
	table.add_row()
	table.add_row()
	table.add_row()
	table.set_cell(0, 0, "r0")
	table.set_cell(1, 0, "r1")
	table.set_cell(2, 0, "r2")
	table.remove_row(1)
	const string was_r2 = table.cell(1, 0)
	table.clear()
	Console.write("shift=\\{was_r2} rows=\\{table.row_count()}\\n")
`,
		expected: "shift=r2 rows=0\n",
	},
	// tabs: labels + selection round-trip through the native item model
	{
		name: "gui_tabs",
		source: `
	var Window win = Window("Tabs", 300, 200)
	var Tabs tabs = Tabs(win, 2)
	tabs.set_label(0, "One")
	tabs.set_label(1, "Two")
	Console.write("count=\\{tabs.count()} sel=\\{tabs.selected_index()} ")
	tabs.set_selected(1)
	Console.write("now=\\{tabs.selected_index()}\\n")
`,
		expected: "count=2 sel=0 now=1\n",
	},
	// tabs: pages host controls; laid-out frames survive a page switch
	{
		name: "gui_tabs_pages",
		source: `
	var Window win = Window("Tabs pages", 300, 220)
	var Tabs tabs = Tabs(win, 2)
	const Window page_0 = tabs.content_window(0)
	const Window page_1 = tabs.content_window(1)
	var label_0 = Text(page_0)
	label_0.set_text("First page")
	var label_1 = Text(page_1)
	label_1.set_text("Second page")
	var grid_0 = Grid(1, 0)
	grid_0.padding = 12
	grid_0.add(label_0.handle, 0, 24, 1)
	var grid_1 = Grid(1, 0)
	grid_1.padding = 12
	grid_1.add(label_1.handle, 0, 24, 1)
	grid_0.layout(page_0)
	grid_1.layout(page_1)
	tabs.set_selected(1)
	tabs.set_selected(0)
	Console.write("back on \\{tabs.selected_index()}\\n")
`,
		expected: "back on 0\n",
	},
	// text_view: multiline set_text / get_text round trip
	{
		name: "gui_text_view",
		source: `
	var Window win = Window("TextView", 300, 300)
	var TextView notes = TextView(win)
	Console.write("\\{notes.get_text()}")
	notes.set_text("line one\\nline two")
	Console.write("\\{notes.get_text()}")
	notes.set_text("reset")
	Console.write(" \\{notes.get_text()}")
	Console.write("\\n")
`,
		expected: "line one\nline two reset\n",
	},
	// toggle: set_checked / is_checked round trip
	{
		name: "gui_toggle",
		source: `
	var Window win = Window("Toggle", 300, 200)
	var Toggle t = Toggle(win, "Bold")
	if t.is_checked() { Console.write("on") } else { Console.write("off") }
	Console.write(" ")
	t.set_checked(true)
	if t.is_checked() { Console.write("on") } else { Console.write("off") }
	Console.write(" ")
	t.set_checked(false)
	if t.is_checked() { Console.write("on") } else { Console.write("off") }
	Console.write("\\n")
`,
		expected: "off on off\n",
	},
	// toolbar: delegate builds the fixed item model; clicked_item polls -1
	{
		name: "gui_toolbar",
		source: `
	var Window win = Window("Toolbar", 400, 200)
	var Toolbar bar = Toolbar(win, 3)
	Console.write("count=\\{bar.count()} clicked=\\{bar.clicked_item()} ")
	Console.write("still=\\{bar.clicked_item()}\\n")
`,
		expected: "count=3 clicked=-1 still=-1\n",
	},
	// tooltip: set_tooltip / get_tooltip round trip through a control handle
	{
		name: "gui_tooltip",
		source: `
	var Window win = Window("Tooltip", 300, 200)
	var Button btn = Button(win, "Save")
	Console.write("'\\{get_tooltip(btn.handle)}'")
	set_tooltip(btn.handle, "Saves the document")
	Console.write(" '\\{get_tooltip(btn.handle)}'")
	set_tooltip(btn.handle, "")
	Console.write(" '\\{get_tooltip(btn.handle)}'")
	Console.write("\\n")
`,
		expected: "'' 'Saves the document' ''\n",
	},
];

test("control runtime round trips (one program per backend)", { timeout: 600000 }, async () => {
	// The case functions sit inside `main` (a nested script-style program);
	// `raw` keeps the explicit imports below.
	const program = `import System\nimport System::Controls\n\npub func main = () {\n${snippet_program(CASES)}}\n`;
	await build_and_check_output(program, "gui_control_cases", snippet_expected(CASES), true, {
		platform: "macos",
		audit: false,
	});
});
