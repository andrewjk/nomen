import { describe, test } from "vite-plus/test";

import { run_cached } from "./compile_cached";
import { run_snippet_cases, type SnippetCase } from "./run_cases";

// Regex.compile / compile_ci and the CompiledRegex methods, plus the
// anchored and nullable search paths they share with the static functions.
// Every case table runs as one program per backend (see run_snippet_cases).
const ARCHES = ["c", "aarch64", "js"] as const;

const CASES: SnippetCase[] = [
	// one compiled value, every method
	{
		name: "rc_methods",
		source: `
const re = Regex.compile("([a-z]+)=([0-9]+)")
Console.write("\\{re.test("x a=1")} \\{re.test("nothing")} ")
Console.write(re.match("x ab=12 c=3") + " ")
Console.write("\\{re.count("a=1 b=2 c")} ")
Console.write(re.replace_all("a=1, b=2", "#") + " ")
var m = RegexMatch()
re.find("-- k=7", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.end} \\{m.length} \\{m.text} ")
var caps = List<string>()
if re.captures("set width=80", ref caps) {
	for c of caps {
		Console.write("<" + c + ">")
	}
}
`,
		expected: "true false ab=12 2 #, # true 3 6 3 k=7 <width=80><width><80>",
	},
	// a compiled value is reused across inputs
	{
		name: "rc_reuse",
		source: `
const re = Regex.compile("[0-9]+")
const inputs = ["a1", "b", "c22", "", "333"]
for s of inputs {
	Console.write(re.match(s) + ",")
}
`,
		expected: "1,,22,,333,",
	},
	// compile_ci and the static _ci twins
	{
		name: "rc_ci",
		source: `
const re = Regex.compile_ci("^hel+o|world")
Console.write("\\{re.test("HELLO there")} \\{re.test("a WoRlD")} \\{re.test("say hello")} ")
Console.write(re.match("HeLLo") + " ")
Console.write("\\{Regex.count_ci("ab", "AB ab aB x")} ")
Console.write(Regex.replace_all_ci("cat", "Cat cAT dog", "-") + " ")
var m = RegexMatch()
Regex.find_ci("B+", "aaBbB", ref m)
Console.write("\\{m.start} \\{m.text}")
`,
		expected: "true true false HeLLo 3 - - dog 2 BbB",
	},
	// anchored patterns try position 0 only: misses, hits, every method
	{
		name: "rc_anchored",
		source: `
const tag = Regex.compile("^<(a|b|span)>")
Console.write("\\{tag.test("<span>x")} \\{tag.test("x<span>")} \\{tag.test("")} ")
var m = RegexMatch()
tag.find("text <a> more", ref m)
Console.write("\\{m.found} ")
tag.find("<b> more", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.end} ")
var caps = List<string>()
Console.write("\\{tag.captures("x <a>", ref caps)} \\{caps.length} ")
Console.write("\\{Regex.count("^a", "aaa")} ")
Console.write(Regex.replace_all("^a", "aaa", "-") + " ")
Console.write("\\{Regex.test("^a|^b", "ba")} \\{Regex.test("^a|^b", "ca")} ")
Console.write(Regex.match("^$", "") + "|" + Regex.match("^x*", "xxy") + " ")
Console.write("\\{Regex.test("^$", "a")}")
`,
		expected: "true false false false true 0 3 false 0 1 -aa true false |xx false",
	},
	// an alternative without ^ keeps the pattern unanchored
	{
		name: "rc_partly_anchored",
		source: `
var m = RegexMatch()
Regex.find("^a|b", "xxb", ref m)
Console.write("\\{m.found} \\{m.start} ")
Regex.find("(^a)|b", "xab", ref m)
Console.write("\\{m.found} \\{m.start} ")
Console.write("\\{Regex.count("^a|b", "abab")}")
`,
		expected: "true 2 true 2 3",
	},
	// nullable patterns: find reports the first (possibly empty) match position
	{
		name: "rc_nullable",
		source: `
var m = RegexMatch()
Regex.find("x*", "abc", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.length} ")
Regex.find("b*", "abc", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.length} ")
Regex.find("a|", "zza", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.length} ")
Regex.find("c?d?", "", ref m)
Console.write("\\{m.found} \\{m.start} ")
const opt = Regex.compile("(ab)?")
opt.find("xab", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.length} ")
Console.write("\\{opt.count("xab")} ")
Console.write(opt.replace_all("xab", "-"))
`,
		expected: "true 0 0 true 0 0 true 0 0 true 0 true 0 0 2 -x-",
	},
	// non-nullable find skips ahead with the first-byte prefilter
	{
		name: "rc_prefilter_find",
		source: `
var m = RegexMatch()
const re = Regex.compile("[0-9]+|z")
re.find("abc 42", ref m)
Console.write("\\{m.start} \\{m.text} ")
re.find("abz", ref m)
Console.write("\\{m.start} \\{m.text} ")
re.find("abc", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.text}|")
Regex.find("(?=b)b", "aab", ref m)
Console.write("\\{m.start} ")
const sh = Regex.compile("[\\\\d_]+")
sh.find("a 12_4 b", ref m)
Console.write("\\{m.start} \\{m.text} \\{sh.count("a 12_4 b 5")} ")
Console.write(sh.replace_all("a 12_4 b", "#"))
`,
		expected: "4 42 2 z false 0 |2 2 12_4 2 a # b",
	},
];

// A compiled pattern kept in a long-lived struct and matched against the
// rest of the input from a cursor.
const STRUCT_SOURCE = `
mv struct Scanner {
	mv tag = Regex.compile("^<[a-z]+>")
	var hits = 0
}

func scan = (ref Scanner s {}, string text) {
	var i = 0
	while i < text.length; i += 1 {
		if text.at(i) == '<' {
			const tail = text.substring(i, text.length)
			if s.tag.test(tail) {
				s.hits += 1
			}
		}
	}
}

var s = Scanner()
scan(ref s, "a <b> < c <em>x</em> <")
Console.write("\\{s.hits}\\n")
`;

describe("Regex.compile", () => {
	for (const arch of ARCHES) {
		test(`compiled regex cases (${arch})`, async () => {
			await run_snippet_cases(`regex_compiled_${arch}`, CASES, { arch, audit: false });
		});

		test(`compiled regex in a struct field (${arch})`, async () => {
			await run_cached(`regex_compiled_struct_${arch}`, STRUCT_SOURCE, "2\n", {
				arch,
				audit: false,
			});
		});
	}
});
