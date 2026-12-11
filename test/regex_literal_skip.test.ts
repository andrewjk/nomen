import { describe, test } from "vite-plus/test";

import { run_cached } from "./compile_cached";

// The compiled engine's search skips (Regex.nm rx_candidate / rx_after_fail):
// the required-literal skip with a bounded prefix (`a{2,3}b`), an unbounded
// one (`[a-z]+ing`, the run walked back from the literal) and a literal that
// recurs inside the run (`[a-z]*foo` on "bfoofoo"); and the leading-`.*`
// bump-along across lines, greedy, lazy and `.+` (the last two cases have no
// literal after the loop, so only the bump-along skips there). Each case prints match,
// count, replace_all, and find's start and end; the expected strings are
// JavaScript RegExp's answers for the same patterns.
const ARCHES = ["c", "aarch64", "js"] as const;

const SOURCE = `
func show = (string pattern, string input) {
	const re = Regex.compile(pattern)
	var m = RegexMatch()
	re.find(input, ref m)
	var start = -1
	var end = -1
	if m.found {
		start = m.start
		end = m.end
	}
	Console.write(re.match(input) + "|\\{re.count(input)}|" + re.replace_all(input, "#"))
	Console.write("|\\{start}|\\{end};")
}

show(".*stephen", "a stephen\\nno\\nxx stephen yy stephen\\nstephen")
show(".+x", "x\\nax\\nbbx ccx\\n")
show(".*?b", "aab\\nb\\ncab")
show(".*end", "x\\nend\\nthe end")
show("[a-z]+ing", "Singing; ring ing kinging")
show("[a-z]+ing ", "go singing now, bring it, ring")
show("[0-9]+px", "abc px 12px 3 px 45px")
show("a{2,3}b", "aaaab ab aab")
show("\\\\s[a-z]{0,4}ing\\\\s", "a running sing ing  ring x")
show("[a-q][^u-z]{3}x", "abcdx qrstx ebbbx ax")
show("x[a-z]?y", "xy xay xaay")
show("[a-z]*foo", "foo afoo bfoofoo")
show("ab.cd", "abxcd ab\\ncd abcd abccd")
show(".*[0-9]", "ab\\n5c\\nxy9\\nq")
show(".+[xy]", "x\\nay\\nbbx ccy\\nx")
`;

const EXPECTED =
	"a stephen|3|#\nno\n#\n#|0|9;ax|2|x\n#\n#\n|2|4;aab|3|#\n#\n#|0|3;end|2|x\n#\n#|2|5;inging|3|S#; # ing #|1|7;singing |2|go #now, #it, ring|3|11;12px|2|abc px # 3 px #|7|11;aaab|2|a# ab #|1|5; running |3|a#sing##x|1|10;abcdx|3|# # # ax|0|5;xy|2|# # xaay|0|2;foo|3|# # #|0|3;abxcd|2|# ab\ncd abcd #|0|5;5|2|ab\n#c\n#\nq|3|4;ay|2|x\n#\n#\nx|2|4;";

describe("regex literal skip and bump-along", () => {
	for (const arch of ARCHES) {
		test(`every backend agrees with RegExp (${arch})`, async () => {
			await run_cached(`regex_literal_skip_${arch}`, SOURCE, EXPECTED, { arch, audit: false });
		});
	}
});
