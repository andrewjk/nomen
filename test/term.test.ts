import { describe, test } from "vite-plus/test";

import { run_cached } from "./compile_cached";
import { snippet_expected, type SnippetCase } from "./run_cases";

// System::Term: the VT parser and screen model. Each case feeds bytes to a
// Terminal and prints what it holds; `show` prints every row (trailing blanks
// trimmed) joined with `|`, then the cursor. The cases build as one program
// per backend (Term is pure Nomen, so the JS backend runs it too — minus the
// cases that feed non-ASCII text: JS strings are UTF-16, so a multi-byte
// character's bytes don't reach the parser as UTF-8; see FOLLOWUP.md).

const HELPERS = `
func show = (Terminal t) {
	var r = 0
	while r < t.rows(); r += 1 {
		if r > 0 {
			Console.write("|")
		}
		Console.write(t.row_text(r))
	}
	const c = t.cursor()
	Console.write(" @\\{c.row},\\{c.col}")
}

func esc = (string s, out string) {
	return s.replace_all("\\x1b", "^[")
}
`;

const CASES: SnippetCase[] = [
	{
		name: "text_and_crlf",
		source: `
var t = Terminal(10, 3, 0)
t.feed("hello\\r\\nworld")
show(t)
`,
		expected: "hello|world| @1,5",
	},
	{
		name: "autowrap",
		source: `
var t = Terminal(5, 3, 0)
t.feed("abcdefgh")
show(t)
`,
		expected: "abcde|fgh| @1,3",
	},
	{
		name: "deferred_wrap",
		source: `
var t = Terminal(5, 3, 0)
t.feed("abcde")
const c = t.cursor()
Console.write("\\{c.row},\\{c.col} ")
t.feed("\\rX")
show(t)
`,
		expected: "0,4 Xbcde|| @0,1",
	},
	{
		name: "no_autowrap",
		source: `
var t = Terminal(5, 2, 0)
t.feed("\\x1b[?7labcdefg")
show(t)
`,
		expected: "abcdg| @0,4",
	},
	{
		name: "scroll_into_scrollback",
		source: `
var t = Terminal(5, 2, 10)
t.feed("1\\r\\n2\\r\\n3\\r\\n4")
show(t)
Console.write(" sb=\\{t.scrollback_lines()} \\{t.scrollback_text(0)},\\{t.scrollback_text(1)}")
`,
		expected: "3|4 @1,1 sb=2 1,2",
	},
	{
		name: "scrollback_ring",
		source: `
var t = Terminal(5, 1, 2)
t.feed("a\\r\\nb\\r\\nc\\r\\nd\\r\\ne")
show(t)
Console.write(" sb=\\{t.scrollback_lines()} \\{t.scrollback_text(0)},\\{t.scrollback_text(1)}")
`,
		expected: "e @0,1 sb=2 c,d",
	},
	{
		name: "cursor_moves",
		source: `
var t = Terminal(10, 4, 0)
t.feed("\\x1b[3;4HX\\x1b[AY\\x1b[2DZ\\x1b[BW\\x1b[1GV\\x1b[4dU")
show(t)
`,
		expected: "|   ZY|V  XW| U @3,2",
	},
	{
		name: "erase_display",
		source: `
var t = Terminal(5, 3, 0)
t.feed("aaaaabbbbbccccc\\x1b[2;3H\\x1b[J")
show(t)
Console.write(" / ")
t.feed("\\x1b[1;1Haaaaabbbbbccccc\\x1b[2;3H\\x1b[1J")
show(t)
Console.write(" / ")
t.feed("\\x1b[2J")
show(t)
`,
		expected: "aaaaa|bb| @1,2 / |   bb|ccccc @1,2 / || @1,2",
	},
	{
		name: "erase_line",
		source: `
var t = Terminal(8, 3, 0)
t.feed("abcdef\\x1b[1;3H\\x1b[K\\r\\nabcdef\\x1b[2;3H\\x1b[1K\\r\\nabcdef\\x1b[2K")
show(t)
`,
		expected: "ab|   def| @2,6",
	},
	{
		name: "erase_chars",
		source: `
var t = Terminal(8, 1, 0)
t.feed("abcdef\\x1b[1;2H\\x1b[3X")
show(t)
`,
		expected: "a   ef @0,1",
	},
	{
		name: "insert_delete_chars",
		source: `
var t = Terminal(8, 2, 0)
t.feed("abcdef\\x1b[1;2H\\x1b[2@\\r\\nabcdef\\x1b[2;2H\\x1b[2P")
show(t)
`,
		expected: "a  bcdef|adef @1,1",
	},
	{
		name: "insert_mode",
		source: `
var t = Terminal(8, 1, 0)
t.feed("abc\\x1b[1G\\x1b[4hXY\\x1b[4lZ")
show(t)
`,
		expected: "XYZbc @0,3",
	},
	{
		name: "insert_delete_lines",
		source: `
var t = Terminal(3, 4, 0)
t.feed("a\\r\\nb\\r\\nc\\r\\nd\\x1b[2;1H\\x1b[L")
show(t)
Console.write(" / ")
t.feed("\\x1b[M\\x1b[M")
show(t)
`,
		expected: "a||b|c @1,0 / a|c|| @1,0",
	},
	{
		name: "scroll_region",
		source: `
var t = Terminal(3, 4, 10)
t.feed("a\\r\\nb\\r\\nc\\r\\nd\\x1b[2;3r\\x1b[3;1H\\nX")
show(t)
Console.write(" sb=\\{t.scrollback_lines()} / ")
t.feed("\\x1b[2;1H\\x1bMY")
show(t)
`,
		expected: "a|c|X|d @2,1 sb=0 / a|Y|c|d @1,1",
	},
	{
		name: "scroll_up_down",
		source: `
var t = Terminal(3, 3, 0)
t.feed("a\\r\\nb\\r\\nc\\x1b[S")
show(t)
Console.write(" / ")
t.feed("\\x1b[2T")
show(t)
`,
		expected: "b|c| @2,1 / ||b @2,1",
	},
	{
		name: "sgr_basic",
		source: `
var t = Terminal(10, 1, 0)
t.feed("\\x1b[1;3;4;31;42mA\\x1b[22;39mB\\x1b[0mC\\x1b[7;9;95;104mD")
var col = 0
while col < 4; col += 1 {
	const c = t.cell(0, col)
	Console.write("\\{c.attrs}/\\{c.fg}/\\{c.bg} ")
}
`,
		expected: "13/2/3 12/0/3 0/0/0 160/14/13 ",
	},
	{
		name: "sgr_extended_colours",
		source: `
var t = Terminal(10, 1, 0)
t.feed("\\x1b[38;5;196mA\\x1b[38:5:21mB\\x1b[38;2;10;20;30mC\\x1b[48:2::1:2:3mD\\x1b[38:2:4:5:6mE")
const a = t.cell(0, 0)
const b = t.cell(0, 1)
const c = t.cell(0, 2)
const d = t.cell(0, 3)
const e = t.cell(0, 4)
Console.write("\\{TermColor.index(a.fg)} \\{TermColor.index(b.fg)} ")
Console.write("\\{TermColor.is_rgb(c.fg)} \\{TermColor.rgb(c.fg)} \\{TermColor.rgb(d.bg)} \\{TermColor.rgb(e.fg)}")
`,
		expected: "196 21 true 660510 66051 263430",
	},
	{
		name: "sgr_underline_sub",
		source: `
var t = Terminal(10, 1, 0)
t.feed("\\x1b[4:3mA\\x1b[4:0mB\\x1b[58;5;3;1mC")
Console.write("\\{t.cell(0, 0).attrs} \\{t.cell(0, 1).attrs} \\{t.cell(0, 2).attrs}")
`,
		expected: "8 0 1",
	},
	{
		name: "palette",
		source: `
Console.write("\\{TermColor.palette_rgb(1)} \\{TermColor.palette_rgb(16)} \\{TermColor.palette_rgb(231)} \\{TermColor.palette_rgb(232)} \\{TermColor.palette_rgb(255)} \\{TermColor.rgb(0, 7)}")
`,
		expected: "13434880 0 16777215 526344 15658734 7",
	},
	{
		name: "wide_chars",
		source: `
var t = Terminal(5, 2, 0)
t.feed("abcd中x")
show(t)
Console.write(" \\{t.cell(1, 0).width} \\{t.cell(1, 1).width} \\{t.cell(1, 1).code == WIDE_TAIL}")
`,
		expected: "abcd|中x @1,3 2 0 true",
	},
	{
		name: "wide_overwrite",
		source: `
var t = Terminal(6, 1, 0)
t.feed("中文\\x1b[1;2HX")
show(t)
`,
		expected: " X文 @0,2",
	},
	{
		name: "combining",
		source: `
var t = Terminal(5, 1, 0)
t.feed("e\\xcc\\x81x")
show(t)
Console.write(" \\{t.text(0, 0)} \\{t.cell(0, 0).code >= GRAPHEME_BASE} \\{t.cell(0, 0).width}")
`,
		expected: "e\u0301x @0,2 e\u0301 true 1",
	},
	{
		name: "emoji_sequences",
		source: `
var t = Terminal(10, 1, 0)
// A ZWJ family, a flag and a skin-toned thumbs-up: one wide cell each.
t.feed("\\xf0\\x9f\\x91\\xa8\\xe2\\x80\\x8d\\xf0\\x9f\\x91\\xa9\\xf0\\x9f\\x87\\xb3\\xf0\\x9f\\x87\\xbf\\xf0\\x9f\\x91\\x8d\\xf0\\x9f\\x8f\\xbd.")
const c = t.cursor()
Console.write("\\{c.col} \\{t.text(0, 0).length} \\{t.text(0, 2).length} \\{t.text(0, 4).length} \\{t.text(0, 6)}")
`,
		expected: "7 11 8 8 .",
	},
	{
		name: "char_width",
		source: `
Console.write("\\{CharWidth.of(97)} \\{CharWidth.of(0x4E2D)} \\{CharWidth.of(0x301)} \\{CharWidth.of(0x1F600)} \\{CharWidth.of(0x200D)} \\{CharWidth.of(7)} \\{CharWidth.of(0xAC00)} \\{CharWidth.of(0x378)}")
`,
		expected: "1 2 0 2 0 0 2 1",
	},
	{
		name: "utf8_split_and_invalid",
		source: `
var t = Terminal(5, 1, 0)
t.feed("\\xe4\\xb8")
t.feed("\\xad\\xffA")
Console.write("\\{t.row_text(0)} \\{t.cell(0, 2).code}")
`,
		expected: "中�A 65533",
	},
	{
		name: "sequence_split",
		source: `
var t = Terminal(5, 1, 0)
t.feed("\\x1b[3")
t.feed("1mX\\x1b")
t.feed("[0mY")
Console.write("\\{t.cell(0, 0).fg} \\{t.cell(0, 1).fg} \\{t.row_text(0)}")
`,
		expected: "2 0 XY",
	},
	{
		name: "cancel",
		source: `
var t = Terminal(5, 1, 0)
t.feed("\\x1b[31\\x18X")
Console.write("\\{t.cell(0, 0).fg} \\{t.row_text(0)}")
`,
		expected: "0 X",
	},
	{
		name: "dec_graphics",
		source: `
var t = Terminal(6, 1, 0)
t.feed("\\x1b(0lqk\\x1b(Bq\\x0ex\\x0fx")
Console.write(t.row_text(0))
`,
		expected: "┌─┐qxx",
	},
	{
		name: "dec_graphics_g1",
		source: `
var t = Terminal(6, 1, 0)
t.feed("\\x1b)0\\x0ex\\x0fx")
Console.write(t.row_text(0))
`,
		expected: "│x",
	},
	{
		name: "tabs",
		source: `
var t = Terminal(20, 1, 0)
t.feed("a\\tb\\tc\\x1b[3gd")
Console.write("\\{esc(t.row_text(0))} ")
t.feed("\\r\\x1b[5C\\x1bH\\r\\tX\\x1b[2ZY")
show(t)
`,
		expected: "a       b       cd Y    X  b       cd @0,1",
	},
	{
		name: "repeat",
		source: `
var t = Terminal(10, 1, 0)
t.feed("x\\x1b[3b")
show(t)
`,
		expected: "xxxx @0,4",
	},
	{
		name: "alternate_screen",
		source: `
var t = Terminal(6, 2, 10)
t.feed("main\\x1b[?1049h")
Console.write("\\{t.alternate_screen()} ")
show(t)
t.feed("alt\\r\\nx\\r\\ny")
Console.write(" / ")
show(t)
t.feed("\\x1b[?1049l")
Console.write(" / \\{t.alternate_screen()} ")
show(t)
Console.write(" sb=\\{t.scrollback_lines()}")
`,
		expected: "true | @0,4 / x|y @1,1 / false main| @0,4 sb=0",
	},
	{
		name: "save_restore",
		source: `
var t = Terminal(8, 2, 0)
t.feed("ab\\x1b7\\x1b[31m\\x1b[2;5Hxy\\x1b8z\\x1b[sQ\\x1b[2;1H\\x1b[uR")
show(t)
Console.write(" \\{t.cell(0, 2).fg}")
`,
		expected: "abzR|    xy @0,4 0",
	},
	{
		name: "origin_mode",
		source: `
var t = Terminal(4, 4, 0)
t.feed("\\x1b[2;3r\\x1b[?6h\\x1b[1;1HA\\x1b[9;1HB\\x1b[6n")
show(t)
Console.write(" \\{esc(t.take_replies())}")
`,
		expected: "|A|B| @2,1 ^[[2;2R",
	},
	{
		name: "replies",
		source: `
var t = Terminal(10, 3, 0)
t.feed("\\x1b[2;4H\\x1b[6n\\x1b[5n\\x1b[c\\x1b[>c")
Console.write(esc(t.take_replies()))
Console.write(" [\\{t.take_replies()}]")
`,
		expected: "^[[2;4R^[[0n^[[?62;22c^[[>1;10;0c []",
	},
	{
		name: "title",
		source: `
var t = Terminal(10, 1, 0)
t.feed("\\x1b]0;first\\x07")
Console.write("\\{t.title()} ")
t.feed("\\x1b]2;sec")
t.feed("ond\\x1b\\\\X")
Console.write("\\{t.title()} \\{t.row_text(0)}")
`,
		expected: "first second X",
	},
	{
		name: "dcs_ignored",
		source: `
var t = Terminal(10, 1, 0)
t.feed("\\x1bPq#0;2;0;0;0\\x1b\\\\ok\\x1b_apc\\x1b\\\\!")
Console.write(t.row_text(0))
`,
		expected: "ok!",
	},
	{
		name: "modes",
		source: `
var t = Terminal(10, 1, 0)
t.feed("\\x1b[?1h\\x1b[?2004h\\x1b[?1002h\\x1b[?25l\\x1b[5 q\\a\\a")
const c = t.cursor()
Console.write("\\{t.application_cursor()} \\{t.bracketed_paste()} \\{t.mouse_mode()} \\{c.visible} \\{c.style} \\{t.take_bells()} \\{t.take_bells()}")
t.feed("\\x1bc")
const d = t.cursor()
Console.write(" / \\{t.application_cursor()} \\{t.bracketed_paste()} \\{t.mouse_mode()} \\{d.visible} \\{d.style}")
`,
		expected: "true true 1002 false 5 2 0 / false false 0 true 0",
	},
	{
		name: "full_reset",
		source: `
var t = Terminal(5, 2, 0)
t.feed("ab\\x1b[31m\\x1b]2;t\\x07\\x1bcX")
show(t)
Console.write(" \\{t.cell(0, 0).fg} [\\{t.title()}]")
`,
		expected: "X| @0,1 0 []",
	},
	{
		name: "alignment",
		source: `
var t = Terminal(3, 2, 0)
t.feed("\\x1b#8")
show(t)
`,
		expected: "EEE|EEE @0,0",
	},
	{
		name: "resize",
		source: `
var t = Terminal(6, 4, 10)
t.feed("aaaaaa\\r\\nbb中\\r\\ncc\\r\\ndd")
t.resize(3, 2)
show(t)
Console.write(" sb=\\{t.scrollback_lines()} \\{t.scrollback_text(0)},\\{t.scrollback_text(1)} / ")
t.resize(8, 3)
show(t)
Console.write(" \\{t.cols()}x\\{t.rows()} \\{t.scrollback_text(0)}")
`,
		expected: "cc|dd @1,2 sb=2 aaaaaa,bb中 / cc|dd| @1,2 8x3 aaaaaa",
	},
	{
		name: "resize_cuts_wide",
		source: `
var t = Terminal(6, 1, 0)
t.feed("ab中")
t.resize(3, 1)
Console.write("[\\{t.row_text(0)}]")
`,
		expected: "[ab]",
	},
	{
		name: "dirty_rows",
		source: `
var t = Terminal(5, 5, 0)
t.clear_dirty()
t.feed("\\x1b[3;1Hx")
var rows = t.dirty_rows()
var i = 0
while i < rows.length; i += 1 {
	Console.write("\\{rows.at_or(i, -1)} ")
}
t.clear_dirty()
Console.write("/ \\{t.dirty_rows().length} \\{t.is_dirty(2)} \\{t.is_dirty(0)}")
`,
		expected: "0 2 / 1 true false",
	},
	{
		name: "keys",
		source: `
var t = Terminal(5, 1, 0)
var keys = List<string>()
keys.push(t.encode_key(TermKey.up, 0, ""))
keys.push(t.encode_key(TermKey.left, MOD_CTRL, ""))
keys.push(t.encode_key(TermKey.home, 0, ""))
keys.push(t.encode_key(TermKey.text, MOD_CTRL, "c"))
keys.push(t.encode_key(TermKey.text, MOD_CTRL, "["))
keys.push(t.encode_key(TermKey.text, MOD_ALT, "x"))
keys.push(t.encode_key(TermKey.text, 0, "é"))
keys.push(t.encode_key(TermKey.tab, MOD_SHIFT, ""))
keys.push(t.encode_key(TermKey.backspace, 0, ""))
keys.push(t.encode_key(TermKey.delete, 0, ""))
keys.push(t.encode_key(TermKey.page_up, MOD_SHIFT, ""))
keys.push(t.encode_key(TermKey.function(1), 0, ""))
keys.push(t.encode_key(TermKey.function(5), 0, ""))
keys.push(t.encode_key(TermKey.function(12), MOD_ALT, ""))
keys.push(t.encode_key(TermKey.enter, 0, ""))
t.feed("\\x1b[?1h")
keys.push(t.encode_key(TermKey.up, 0, ""))
keys.push(t.encode_key(TermKey.end, 0, ""))
var i = 0
while i < keys.length; i += 1 {
	Console.write("\\{esc(keys.at_or(i, "").replace_all("\\r", "CR").replace_all("\\x7f", "DEL"))} ")
	const k = keys.at_or(i, "")
	if k.length == 1 && (k.at_or(0, ' ') as int) < 32 {
		Console.write("(\\{k.at_or(0, ' ') as int}) ")
	}
}
`,
		expected:
			"^[[A ^[[1;5D ^[[H \u0003 (3) ^[ (27) ^[x é ^[[Z DEL ^[[3~ ^[[5;2~ ^[OP ^[[15~ ^[[24;3~ CR (13) ^[OA ^[OF ",
	},
	{
		name: "paste",
		source: `
var t = Terminal(5, 1, 0)
Console.write("\\{esc(t.encode_paste("a\\nb\\r\\nc").replace_all("\\r", "CR"))} ")
t.feed("\\x1b[?2004h")
Console.write(esc(t.encode_paste("x\\x1b[201~y\\n").replace_all("\\r", "CR")))
`,
		expected: "aCRbCRc ^[[200~x[201~yCR^[[201~",
	},
	{
		name: "mouse",
		source: `
var t = Terminal(10, 5, 0)
Console.write("\\{t.encode_mouse(MOUSE_PRESS, 0, 1, 2, 0).length} ")
t.feed("\\x1b[?1000h")
Console.write(esc(t.encode_mouse(MOUSE_PRESS, 1, 3, 4, 0)) + " ")
Console.write(esc(t.encode_mouse(MOUSE_RELEASE, 1, 3, 4, 0)) + " ")
Console.write("\\{t.encode_mouse(MOUSE_DRAG, 0, 3, 4, 0).length} ")
t.feed("\\x1b[?1002h\\x1b[?1006h")
Console.write(esc(t.encode_mouse(MOUSE_DRAG, 0, 3, 4, MOD_CTRL)) + " ")
Console.write(esc(t.encode_mouse(MOUSE_RELEASE, 2, 3, 4, 0)) + " ")
Console.write(esc(t.encode_mouse(MOUSE_PRESS, 64, 0, 0, MOD_SHIFT)) + " ")
t.feed("\\x1b[?1002l")
Console.write("\\{t.mouse_mode()}")
`,
		expected: "0 ^[[M!$% ^[[M#$% 0 ^[[<48;4;5M ^[[<2;4;5m ^[[<68;1;1M 0",
	},
];

/** Cases whose input or output is non-ASCII (native backends only). */
const NON_ASCII = new Set([
	"wide_chars",
	"wide_overwrite",
	"combining",
	"utf8_split_and_invalid",
	"dec_graphics",
	"dec_graphics_g1",
	"resize",
	"resize_cuts_wide",
]);

function program(cases: SnippetCase[]): string {
	const funcs = cases.map((c, i) => `func case_${i} = () {\n${c.source.trim()}\n}`);
	const calls = cases.map(
		(c, i) => `\tConsole.write("[${c.name}] ")\n\tcase_${i}()\n\tConsole.write("\\n")`,
	);
	return `import System\nimport System::Term\n${HELPERS}\n${funcs.join("\n\n")}\n\npub func main = () {\n${calls.join("\n")}\n}\n`;
}

describe("System::Term", () => {
	for (const arch of ["aarch64", "c", "js"] as const) {
		test(`Terminal cases (${arch})`, async () => {
			const cases = arch === "js" ? CASES.filter((c) => !NON_ASCII.has(c.name)) : CASES;
			await run_cached(`term_cases`, program(cases), snippet_expected(cases), {
				arch,
				audit: arch !== "js",
				raw: true,
			});
		});
	}
});
