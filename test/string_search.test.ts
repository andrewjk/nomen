import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// String.index_of_from / contains / split / replace_all / replace_first search
// through `find_bytes` (memchr on the needle's first byte, then memcmp). The
// edges: a match at the very end, a needle longer than the text, overlapping
// candidates, `from` clamped from either side, and empty or absent needles.
test("substring search edges", async () => {
	const input = `import System

pub func main = () {
	const s = "abcabcabd"
	Console.write_line("\\{s.index_of("abd")} \\{s.index_of("abc")} \\{s.index_of_from("abc", 1)} \\{s.index_of_from("abc", 7)} \\{s.index_of_from("abc", -5)} \\{s.index_of_from("d", 99)} \\{s.index_of("abcabcabdx")}")
	const a = "aaaa"
	Console.write_line("\\{a.replace_all("aa", "X")} \\{a.replace_first("aa", "Y")} \\{a.index_of_from("aa", 1)} \\{a.split("aa").length}")
	const t = "x--y--z"
	Console.write_line("\\{t.replace_all("--", "+")} \\{t.replace_first("-", "")} \\{t.replace_all("q", "!")} \\{t.replace_first("", "!")} \\{t.contains("y--z")} \\{t.contains("z--")}")
}
`;
	await build_and_check_output(
		input,
		"string_search_edges",
		"6 0 3 -1 0 -1 -1\nXX Yaa 1 3\nx+y+z x-y--z x--y--z x--y--z true false\n",
		true,
		{ audit: true },
	);
});
