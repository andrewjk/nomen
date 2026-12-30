import { describe, test } from "vite-plus/test";

import { run_cached } from "./compile_cached.ts";
import { run_snippet_cases, type SnippetCase } from "./run_cases.ts";

// Companion-C allocations aren't tracked by the audit wrappers (which only
// wrap assembly-side malloc/free), so audit would report a counter imbalance.
const opts = { arch: "aarch64", audit: false } as const;

// Regex behaviour cases. Each one links the Regex library, so they are built
// together as one program (see run_snippet_cases); the label on each output
// line names the case. Cases that need their own declarations stay as
// ordinary tests in the regex_*.test.ts files.
const CASES: SnippetCase[] = [
	// ── regex: spans
	{
		name: "regex_spans",
		source: `
const re = Regex.compile("(a+)(b)?(c)")
var spans = List<int>()
var from = 0
while re.spans("xaac abc", from, ref spans) {
	for at of spans {
		Console.write("\\{at} ")
	}
	Console.write("|")
	from = spans.at_or(1, 0)
}
Console.write("\\{spans.length}")
`,
		expected: "1 4 1 3 -1 -1 3 4 |5 8 5 6 6 7 7 8 |0",
	},
	// ── regex: Regex test
	// literal substring matches
	{
		name: "regex_test_literal",
		source: `
if Regex.test("fox", "the quick brown fox") {
	Console.write("yes")
} else {
	Console.write("no")
}
`,
		expected: "yes",
	},
	// no match returns false
	{
		name: "regex_test_none",
		source: `
if Regex.test("cat", "the quick brown fox") {
	Console.write("yes")
} else {
	Console.write("no")
}
`,
		expected: "no",
	},
	// character class matches
	{
		name: "regex_test_class",
		source: `
if Regex.test("[0-9]+", "abc123def") {
	Console.write("digit")
} else {
	Console.write("none")
}
`,
		expected: "digit",
	},
	// anchored pattern
	{
		name: "regex_test_anchor",
		source: `
if Regex.test("^hello", "hello world") {
	Console.write("anchored")
} else {
	Console.write("no")
}
`,
		expected: "anchored",
	},
	// ── regex: Regex match
	// returns the first matched substring
	{
		name: "regex_match_first",
		source: `
const string m = Regex.match("[0-9]+", "abc123def456")
Console.write(m)
`,
		expected: "123",
	},
	// returns empty string when no match
	{
		name: "regex_match_none",
		source: `
const string m = Regex.match("xyz", "hello")
if m.length == 0 {
	Console.write("empty")
} else {
	Console.write(m)
}
`,
		expected: "empty",
	},
	// matches a word pattern
	{
		name: "regex_match_word",
		source: `
const string m = Regex.match("[a-z]+", "123 hello 456")
Console.write(m)
`,
		expected: "hello",
	},
	// ── regex: Regex count
	// counts non-overlapping matches
	{
		name: "regex_count_basic",
		source: `
const int c = Regex.count("ab", "ababab")
Console.write(c.to_string())
`,
		expected: "3",
	},
	// returns 0 when no matches
	{
		name: "regex_count_none",
		source: `
const int c = Regex.count("xyz", "hello world")
Console.write(c.to_string())
`,
		expected: "0",
	},
	// counts single match
	{
		name: "regex_count_one",
		source: `
const int c = Regex.count("fox", "the quick brown fox")
Console.write(c.to_string())
`,
		expected: "1",
	},
	// counts with character class
	{
		name: "regex_count_class",
		source: `
const int c = Regex.count("[0-9]+", "abc123def456ghi789")
Console.write(c.to_string())
`,
		expected: "3",
	},
	// counts alternation patterns
	{
		name: "regex_count_alt",
		source: `
const int c = Regex.count("cat|dog", "cat and dog and cat")
Console.write(c.to_string())
`,
		expected: "3",
	},
	// counts overlapping-capable patterns
	{
		name: "regex_count_overlap",
		source: `
const int c = Regex.count("aa", "aaaa")
Console.write(c.to_string())
`,
		expected: "2",
	},
	// ── regex: Regex replace_all
	// replaces all occurrences
	{
		name: "regex_replace_basic",
		source: `
const string r = Regex.replace_all("o", "foo boo moo", "0")
Console.write(r)
`,
		expected: "f00 b00 m00",
	},
	// returns input when no matches
	{
		name: "regex_replace_none",
		source: `
const string r = Regex.replace_all("xyz", "hello world", "0")
Console.write(r)
`,
		expected: "hello world",
	},
	// replaces with empty string
	{
		name: "regex_replace_empty",
		source: `
const string r = Regex.replace_all(" ", "a b c", "")
Console.write(r)
`,
		expected: "abc",
	},
	// replaces with multi-char replacement
	{
		name: "regex_replace_multi",
		source: `
const string r = Regex.replace_all("fox", "the fox and the fox", "DOG")
Console.write(r)
`,
		expected: "the DOG and the DOG",
	},
	// replaces character class matches
	{
		name: "regex_replace_class",
		source: `
const string r = Regex.replace_all("[0-9]", "a1b2c3", "X")
Console.write(r)
`,
		expected: "aXbXcX",
	},
	// replaces alternation patterns
	{
		name: "regex_replace_alt",
		source: `
const string r = Regex.replace_all("cat|dog", "cat and dog", "ANIMAL")
Console.write(r)
`,
		expected: "ANIMAL and ANIMAL",
	},
	// replaces consecutive matches
	{
		name: "regex_replace_consec",
		source: `
const string r = Regex.replace_all("ab", "ababc", "X")
Console.write(r)
`,
		expected: "XXc",
	},
	// empty input returns empty
	{
		name: "regex_replace_empty_input",
		source: `
const string r = Regex.replace_all("x", "", "y")
Console.write(r)
`,
		expected: "",
	},
	// ── regex: Regex first-byte-set prefilter
	// optional group: match can start after the group
	// `(ab)?c` — first bytes {a, c}. A prefilter of only {a} would miss
	// the standalone `c` matches.
	{
		name: "regex_prefilter_opt_group_count",
		source: `
Console.write(Regex.count("(ab)?c", "c ab c x").to_string())
`,
		expected: "2",
	},
	// star group: match can start after the group
	{
		name: "regex_prefilter_star_group_count",
		source: `
Console.write(Regex.count("(ab)*c", "c abc ababc").to_string())
`,
		expected: "3",
	},
	// group with inner alternation: all branches are candidates
	// `(x|y)z` — first bytes {x, y}; a set missing either drops matches.
	{
		name: "regex_prefilter_group_alt_count",
		source: `
Console.write(Regex.count("(x|y)z", "xz yz zz").to_string())
`,
		expected: "2",
	},
	// chained optional groups
	// `(a)?(b)?c` — first bytes {a, b, c}.
	{
		name: "regex_prefilter_chained_opt_count",
		source: `
Console.write(Regex.count("(a)?(b)?c", "c bc ac abc").to_string())
`,
		expected: "4",
	},
	// optional literal: match can start after the literal
	// `a?b` — first bytes {a, b}. The literal branch of the first-byte
	// scan historically returned right after appending `a`, so the
	// prefilter was {a} and every standalone `b` position was skipped
	// (count 1 instead of 3).
	{
		name: "regex_prefilter_opt_literal_count",
		source: `
Console.write(Regex.count("a?b", "b ab aab").to_string())
`,
		expected: "3",
	},
	// optional class: match can start after the class
	// `[ab]?c` — first bytes {a, b, c}.
	{
		name: "regex_prefilter_opt_class_count",
		source: `
Console.write(Regex.count("[ab]?c", "c ac xbc").to_string())
`,
		expected: "3",
	},
	// optional escaped shorthand: match can start after it
	// `\d?x` — first bytes {0..9, x}. `\\\\` in this template is the
	// nomen escaped-backslash pair producing a real `\d` in the pattern.
	{
		name: "regex_prefilter_opt_shorthand_count",
		source: `
Console.write(Regex.count("\\\\d?x", "x 3x").to_string())
`,
		expected: "2",
	},
	// lazy optional literal: still nullable for the first-byte set
	// `a??b` — the lazy `??` is nullable exactly like `?`.
	{
		name: "regex_prefilter_lazy_opt_count",
		source: `
Console.write(Regex.count("a??b", "b ab").to_string())
`,
		expected: "2",
	},
	// plus quantifier is not nullable: first set stays the atom
	// `a+b` — `a` must match once, so `b` can NEVER be first; a prefilter
	// containing `b` would only over-approximate (harmless), but the
	// count must still be 2 here.
	{
		name: "regex_prefilter_plus_count",
		source: `
Console.write(Regex.count("a+b", "b xab aab").to_string())
`,
		expected: "2",
	},
	// optional real-CR literal before LF (blank-line shape)
	// `\r?\n` spelled with real CR/LF bytes in the pattern — the
	// link-reference blank-line test. First bytes {CR, LF}. `\\\\` in
	// this template is the nomen escaped-backslash pair, so nomen's own
	// `\r`/`\n` string escapes produce the real control bytes.
	{
		name: "regex_prefilter_opt_cr_text",
		source: `
if Regex.test("\\r?\\n", "line1\\nline2") {
	Console.write("blank")
} else {
	Console.write("none")
}
`,
		expected: "blank",
	},
	// anchored pattern: the anchor is not a first byte
	// `^ab` — first byte {a}; skipping the anchor must not disable or
	// corrupt the set.
	{
		name: "regex_prefilter_anchor_count",
		source: `
Console.write(Regex.count("^ab", "ab ab").to_string())
`,
		expected: "1",
	},
	// negated leading class: prefilter disabled, no matches dropped
	// `[^a]b` — the true first set is "any byte except a", not
	// expressible as an inclusion charset. Historically the charset was
	// under-approximated to {a} and strpbrk skipped every valid start —
	// this counted 0 instead of 3.
	{
		name: "regex_prefilter_neg_class_count",
		source: `
Console.write(Regex.count("[^a]b", "bb cb ab xb").to_string())
`,
		expected: "3",
	},
	// wildcard start: prefilter disabled, matches found everywhere
	{
		name: "regex_prefilter_wildcard_count",
		source: `
Console.write(Regex.count(".b", "ab bb").to_string())
`,
		expected: "2",
	},
	// regex-redux clean pattern over FASTA-shaped input
	// The benchmark's clean pattern `(>[^\\n]+)?\\n` — an optional group
	// (first byte '>') nullable to '\\n'. Both kinds of position must be
	// found.
	{
		name: "regex_prefilter_fasta_clean",
		source: `
const string r = Regex.replace_all("(>[^\\n]+)?\\n", ">one\\nACGT\\n>two\\nTGCA\\n", "")
Console.write(r)
`,
		expected: "ACGTTGCA",
	},
	// ── regex_escape: Regex escape sequences
	// engine \\r \\n \\t escapes match control bytes
	// "\\" in these templates is ONE backslash char in the nomen source,
	// so `\\r` is the ENGINE escape \r; `\n` is the NOMEN escape (a real
	// LF byte in the pattern/input). The first line is the FOLLOWUP
	// repro: `\r\n|\n` used to match literal "rn" and return false.
	{
		name: "regex_escape_control",
		source: `
Console.write("\\{Regex.test("\\\\r\\\\n|\\\\n", "line1\\nline2")}\\n")
Console.write("\\{Regex.count("\\\\t", "a\\tb")}\\n")
Console.write("\\{Regex.count("[\\\\r]", "a\\rb")}\\n")
Console.write("\\{Regex.test_ci("car\\\\r", "car\\r")}\\n")
Console.write("\\{Regex.count("\\\\rz", "arz")}\\n")
`,
		expected: "true\n1\n1\ntrue\n0\n",
	},
	// escaped control atoms keep the first-byte prefilter sound
	// `(\r)?\n` with ENGINE escapes — the prefilter's first bytes must
	// be {CR, LF} (the real control bytes), not {'r', 'n'}.
	{
		name: "regex_escape_prefilter",
		source: `
Console.write("\\{Regex.count("(\\\\r)?\\\\n", "a\\rb\\nc\\nd")}\\n")
Console.write("\\{Regex.count("\\\\t+", "x\\t\\ty")}\\n")
`,
		expected: "2\n1\n",
	},
	// unsupported letter escape still matches a literal letter (no error)
	{
		name: "regex_escape_literal_letter",
		source: `
Console.write("\\{Regex.test("val\\\\z", "valz")}\\n")
`,
		expected: "true\n",
	},
	// ── regex_extensions: Regex non-capturing groups
	// (?:...) matches without allocating a group
	{
		name: "regex_noncap_match",
		source: `
if Regex.test("(?:ab)+", "xababy") {
	Console.write("yes")
} else {
	Console.write("no")
}
`,
		expected: "yes",
	},
	// non-capturing groups do not shift capture indices
	{
		name: "regex_noncap_capture_indices",
		source: `
var List<string> dst = List<string>()
if Regex.captures("(?:a)(b)(c)", "abc", ref dst) {
	if dst.length == 3 {
		Console.write(dst.at(0))
		Console.write(":")
		Console.write(dst.at(1))
		Console.write(":")
		Console.write(dst.at(2))
	}
}
`,
		expected: "abc:b:c",
	},
	// quantified non-capturing group
	{
		name: "regex_noncap_quantified",
		source: `
Console.write(Regex.match("(?:ab)+", "zzababzz"))
`,
		expected: "abab",
	},
	// non-capturing group with alternation
	{
		name: "regex_noncap_alt",
		source: `
const string r = Regex.replace_all("(?:cat|dog)", "cat and dog", "X")
Console.write(r)
`,
		expected: "X and X",
	},
	// counted repetition of a non-capturing group
	{
		name: "regex_noncap_counted",
		source: `
Console.write(Regex.match("(?:ab){2,3}", "zzabababzz"))
`,
		expected: "ababab",
	},
	// ── regex_extensions: Regex counted repetition
	// {n} exact count
	{
		name: "regex_counted_exact",
		source: `
Console.write(Regex.match("[0-9]{3}", "a12345"))
`,
		expected: "123",
	},
	// {n,} minimum count
	{
		name: "regex_counted_min",
		source: `
Console.write(Regex.match("a{2,}", "xaaaa"))
`,
		expected: "aaaa",
	},
	// {n,m} bounded greedy takes the longest
	{
		name: "regex_counted_range",
		source: `
Console.write(Regex.match("[0-9]{2,3}", "a12345"))
`,
		expected: "123",
	},
	// {n,m}? lazy takes the shortest
	{
		name: "regex_counted_lazy",
		source: `
Console.write(Regex.match("[0-9]{2,3}?", "a12345"))
`,
		expected: "12",
	},
	// {0,n} is nullable for the first-byte prefilter
	{
		name: "regex_counted_nullable",
		source: `
Console.write(Regex.count("a{0,2}b", "b ab aab").to_string())
`,
		expected: "3",
	},
	// counted repetition that cannot be satisfied fails
	{
		name: "regex_counted_fail",
		source: `
if Regex.test("a{5}", "aaaa") {
	Console.write("yes")
} else {
	Console.write("no")
}
`,
		expected: "no",
	},
	// autolink scheme shape [a-z][a-z0-9+.-]{1,31}
	{
		name: "regex_counted_scheme",
		source: `
Console.write(Regex.match("[a-z][a-z0-9+.-]{1,31}", "scheme+ext"))
`,
		expected: "scheme+ext",
	},
	// {n} of a class rejects a longer run at exactly n
	{
		name: "regex_counted_exact_stop",
		source: `
Console.write(Regex.match("[a-z]{2}", "abcdef"))
`,
		expected: "ab",
	},
	// ── regex_extensions: Regex lookbehind and lookahead
	// positive lookbehind
	{
		name: "regex_lookbehind_pos",
		source: `
Console.write(Regex.count("(?<=a)b", "ab ab cb").to_string())
`,
		expected: "2",
	},
	// negative lookbehind
	{
		name: "regex_lookbehind_neg",
		source: `
Console.write(Regex.replace_all("(?<!a)b", "ab cb", "X"))
`,
		expected: "ab cX",
	},
	// positive lookahead
	{
		name: "regex_lookahead_pos",
		source: `
if Regex.test("foo(?=bar)", "foobar") {
	Console.write("yes")
} else {
	Console.write("no")
}
`,
		expected: "yes",
	},
	// negative lookahead
	{
		name: "regex_lookahead_neg",
		source: `
if Regex.test("foo(?!bar)", "foobaz") {
	Console.write("yes")
} else {
	Console.write("no")
}
`,
		expected: "yes",
	},
	// split on unescaped pipes (the table-split idiom)
	{
		name: "regex_lookbehind_split",
		source: `
const string r = Regex.replace_all("(?<!-)[|]", "a|b|-|c", "/")
Console.write(r)
`,
		expected: "a/b/-|c",
	},
	// how far back a lookbehind can start: counted, unbounded and grouped
	{
		name: "regex_lookbehind_widths",
		source: `
Console.write_line(Regex.replace_all("(?<=a{2,3})b", "ab aab aaab", "X"))
Console.write_line(Regex.replace_all("(?<=x+)b", "b xb xxxb", "X"))
Console.write_line(Regex.replace_all("(?<=(ab|c))d", "abd cd bd", "X"))
Console.write(Regex.replace_all("(?<!foo|b)r", "foor br ar", "X"))
`,
		expected: "ab aaX aaaX\nb xX xxxX\nabX cX bd\nfoor br aX",
	},
	// ── regex_alternation: Regex alternation retries into the continuation
	// a later alternative is tried when the continuation rejects an earlier one
	{
		name: "regex_alt_continuation",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("(head|header)(\\\\s|$|>)", "header>", ref m)
Console.write("\\{m.found} [\\{m.text}]\\n")
`,
		expected: "true [header>]\n",
	},
	// the winning alternative is the one the continuation agrees with
	{
		name: "regex_alt_captures",
		source: `
var List<string> caps = List<string>()
var bool ok = Regex.captures("(head|header)(\\\\s|$|>)", "<header>", ref caps)
var string joined = ""
for c of caps {
	joined = joined + "[" + c + "]"
}
Console.write("\\{ok} \\{joined}\\n")
`,
		expected: "true [header>][header][>]\n",
	},
	// first-match-wins still holds when the first alternative succeeds
	{
		name: "regex_alt_leftmost",
		source: `
var List<string> caps = List<string>()
var bool ok = Regex.captures("(head|header)", "header", ref caps)
var string joined = ""
for c of caps {
	joined = joined + "[" + c + "]"
}
Console.write("\\{ok} \\{joined}\\n")
`,
		expected: "true [head][head]\n",
	},
	// quantified and optional groups retry alternatives too
	{
		name: "regex_alt_quantified",
		source: `
Console.write("\\{Regex.test("^(head|header)+$", "headerhead")}\\n")
Console.write("\\{Regex.test("^(head|header)?er$", "header")}\\n")
Console.write("\\{Regex.test("^(head|header)?er$", "heade")}\\n")
`,
		expected: "true\ntrue\nfalse\n",
	},
	// nested groups and empty alternatives still behave
	{
		name: "regex_alt_nested",
		source: `
Console.write("\\{Regex.test("^(a|bc|)x$", "bcx")}\\n")
Console.write("\\{Regex.test("^(a|bc|)x$", "x")}\\n")
Console.write("\\{Regex.test("^((a|b)c)d$", "acd")}\\n")
`,
		expected: "true\ntrue\ntrue\n",
	},
	// ── regex_backref: Regex backreferences
	// \\1 matches the same text as group 1
	{
		name: "regex_backref_basic",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("(ab)\\1341", "xababab", ref m)
Console.write("[" + m.text + "] " + "\\{m.start} \\{m.end}\\n")
Regex.find("(ab)\\1341", "xabac", ref m)
Console.write("\\{m.found}\\n")
`,
		expected: "[abab] 1 5\nfalse\n",
	},
	// multiple backreferences in reverse order
	{
		name: "regex_backref_multi",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("(a)(b)\\1342\\1341", "abba", ref m)
Console.write("[" + m.text + "]\\n")
Regex.find("(a)(b)\\1342\\1341", "abab", ref m)
Console.write("\\{m.found}\\n")
`,
		expected: "[abba]\nfalse\n",
	},
	// alternation backreference requires the same arm
	{
		name: "regex_backref_alternation",
		source: `
Console.write("\\{Regex.test("(a|b)\\1341", "aa")}\\n")
Console.write("\\{Regex.test("(a|b)\\1341", "bb")}\\n")
Console.write("\\{Regex.test("(a|b)\\1341", "ab")}\\n")
`,
		expected: "true\ntrue\nfalse\n",
	},
	// unset optional group makes its backreference fail
	{
		name: "regex_backref_unset",
		source: `
Console.write("\\{Regex.test("(x)?y\\1341z", "yz")}\\n")
Console.write("\\{Regex.test("(x)?y\\1341z", "xyxz")}\\n")
`,
		expected: "false\ntrue\n",
	},
	// quantified backreference repeats the span
	{
		name: "regex_backref_star",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("(a)\\1341*", "aaa", ref m)
Console.write("[" + m.text + "]\\n")
Regex.find("(ab)\\1341+", "ababab", ref m)
Console.write("[" + m.text + "]\\n")
`,
		expected: "[aaa]\n[ababab]\n",
	},
	// lazy quantified backreference stops early
	{
		name: "regex_backref_lazy",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("(a)\\1341+?x", "aaax", ref m)
Console.write("[" + m.text + "]\\n")
Regex.find("(a)\\1341+?x", "aaxaax", ref m)
Console.write("[" + m.text + "]\\n")
`,
		expected: "[aaax]\n[aax]\n",
	},
	// backreference captures with positions
	{
		name: "regex_backref_captures",
		source: `
var List<string> groups = List<string>()
if Regex.captures("([ab])\\1341", "abb", ref groups) {
	if groups.length == 2 {
		Console.write("[" + groups.at(0) + "] [" + groups.at(1) + "]\\n")
	}
}
`,
		expected: "[bb] [b]\n",
	},
	// ── regex_captures: Regex captures
	// basic group extraction
	{
		name: "regex_captures_basic",
		source: `
var List<string> groups = List<string>()
if Regex.captures("a(b)c", "xabc", ref groups) {
	if groups.length == 2 {
		Console.write("[\\{groups.at(0)}] [\\{groups.at(1)}]\\n")
	}
}
`,
		expected: "[abc] [b]\n",
	},
	// multiple groups
	{
		name: "regex_captures_multi",
		source: `
var List<string> groups = List<string>()
if Regex.captures("([a-z]+)-([0-9]+)", "id: ab-12;", ref groups) {
	if groups.length == 3 {
		Console.write("\\{groups.at(0)}|\\{groups.at(1)}|\\{groups.at(2)}\\n")
	}
}
`,
		expected: "ab-12|ab|12\n",
	},
	// alternation group reports the matched arm
	{
		name: "regex_captures_alternation",
		source: `
var List<string> groups = List<string>()
if Regex.captures("(foo|bar)", "xbarz", ref groups) {
	if groups.length == 2 {
		Console.write("[\\{groups.at(0)}] [\\{groups.at(1)}]\\n")
	}
}
`,
		expected: "[bar] [bar]\n",
	},
	// optional group that did not participate is empty
	{
		name: "regex_captures_unmatched",
		source: `
var List<string> groups = List<string>()
if Regex.captures("a(b)?c", "ac", ref groups) {
	if groups.length == 2 {
		Console.write("[\\{groups.at(0)}] [\\{groups.at(1)}]\\n")
	}
}
`,
		expected: "[ac] []\n",
	},
	// repeated group reports its last iteration
	{
		name: "regex_captures_repeat_last",
		source: `
var List<string> groups = List<string>()
if Regex.captures("(a)+", "aaa", ref groups) {
	if groups.length == 2 {
		Console.write("[\\{groups.at(0)}] [\\{groups.at(1)}]\\n")
	}
}
`,
		expected: "[aaa] [a]\n",
	},
	// nested groups index by open paren
	{
		name: "regex_captures_nested",
		source: `
var List<string> groups = List<string>()
if Regex.captures("((a)(b))c", "abc", ref groups) {
	var int i = 0
	while i < groups.length; i += 1 {
		Console.write("[\\{groups.at(i)}]")
	}
	Console.write("\\n")
}
`,
		expected: "[abc][ab][a][b]\n",
	},
	// no match returns false and leaves the list empty
	{
		name: "regex_captures_no_match",
		source: `
var List<string> groups = List<string>()
if Regex.captures("a(b)c", "xyz", ref groups) {
	Console.write("matched\\n")
}
Console.write("\\{groups.length}\\n")
`,
		expected: "0\n",
	},
	// ── regex_ci: Regex case-insensitive
	// test_ci ignores case; test does not
	{
		name: "regex_ci_test",
		source: `
Console.write("\\{Regex.test("hello", "HeLLo world")}\\n")
Console.write("\\{Regex.test_ci("hello", "HeLLo world")}\\n")
Console.write("\\{Regex.test_ci("world", "HeLLo world")}\\n")
Console.write("\\{Regex.test_ci("xyz", "HeLLo world")}\\n")
`,
		expected: "false\ntrue\ntrue\nfalse\n",
	},
	// match_ci and find_ci report case-preserving text
	{
		name: "regex_ci_match_find",
		source: `
var string m = Regex.match_ci("[a-z]+", "ABC def")
Console.write("[" + m + "]\\n")
var RegexMatch f = RegexMatch()
Regex.find_ci("abc", "XAbC", ref f)
Console.write("[" + f.text + "] \\{f.start} \\{f.end}\\n")
`,
		expected: "[ABC]\n[AbC] 1 4\n",
	},
	// captures_ci keeps group structure
	{
		name: "regex_ci_captures",
		source: `
var List<string> groups = List<string>()
if Regex.captures_ci("(hello)-([a-z]+)", "say HELLO-WORLD!", ref groups) {
	if groups.length == 3 {
		Console.write("[\\{groups.at(0)}] [\\{groups.at(1)}] [\\{groups.at(2)}]\\n")
	}
}
`,
		expected: "[HELLO-WORLD] [HELLO] [WORLD]\n",
	},
	// replace_all_ci replaces every case variant
	{
		name: "regex_ci_replace",
		source: `
Console.write(Regex.replace_all_ci("foo", "FOO foo Fo f", "bar"))
Console.write("\\n")
`,
		expected: "bar bar Fo f\n",
	},
	// classes fold: ranges mirror, negation unaffected
	{
		name: "regex_ci_class",
		source: `
Console.write("\\{Regex.test_ci("[a-c]+", "ABC")}\\n")
Console.write("\\{Regex.test_ci("[^a]+", "AAA")}\\n")
Console.write("\\{Regex.test_ci("[^a]+", "bBb")}\\n")
`,
		expected: "true\nfalse\ntrue\n",
	},
	// ── regex_find: Regex find positions
	// reports start, end, length, and text of the first match
	{
		name: "regex_find_positions",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("[0-9]+", "abc123def456", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.end} \\{m.length} [\\{m.text}]\\n")
`,
		expected: "true 3 6 3 [123]\n",
	},
	// no match: found false, everything empty
	{
		name: "regex_find_no_match",
		source: `
var RegexMatch m = RegexMatch()
m.text = "stale"
Regex.find("[0-9]+", "abc", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.end} \\{m.length} [\\{m.text}]\\n")
`,
		expected: "false 0 0 0 []\n",
	},
	// empty match at position zero is still found
	{
		name: "regex_find_empty_match",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("x*", "ab", ref m)
Console.write("\\{m.found} \\{m.start} \\{m.end} \\{m.length}\\n")
`,
		expected: "true 0 0 0\n",
	},
	// position bookkeeping: resume after a match
	{
		name: "regex_find_bookkeeping",
		source: `
var string input = "a1bb22ccc333"
var RegexMatch m = RegexMatch()
Regex.find("[0-9]+", input, ref m)
var int total = 0
var int offset = 0
while m.found {
	total += m.length
	offset += m.end
	var string rest = input.substring(offset, input.length)
	Regex.find("[0-9]+", rest, ref m)
}
Console.write("\\{total}\\n")
`,
		expected: "6\n",
	},
	// ── regex_lazy: Regex lazy quantifiers
	// .+? stops at the first terminator; .+ is greedy
	{
		name: "regex_lazy_dot",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("a.+?b", "aXXbYb", ref m)
Console.write("[\\{m.text}] \\{m.start} \\{m.end}\\n")
Regex.find("a.+b", "aXXbYb", ref m)
Console.write("[\\{m.text}] \\{m.start} \\{m.end}\\n")
`,
		expected: "[aXXb] 0 4\n[aXXbYb] 0 6\n",
	},
	// HTML-comment shape <!--.+?-->
	{
		name: "regex_lazy_comment",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("<!--.+?-->", "a<!-- x -->b<!-- y -->c", ref m)
Console.write("[\\{m.text}] \\{m.start} \\{m.end}\\n")
`,
		expected: "[<!-- x -->] 1 11\n",
	},
	// lazy star and lazy optional
	{
		name: "regex_lazy_star_optional",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("a.*?c", "abcabc", ref m)
Console.write("[\\{m.text}]\\n")
Regex.find("ab??c", "abc", ref m)
Console.write("[\\{m.text}]\\n")
Regex.find("ab?c", "abc", ref m)
Console.write("[\\{m.text}]\\n")
`,
		expected: "[abc]\n[abc]\n[abc]\n",
	},
	// lazy star can match empty when the rest allows
	{
		name: "regex_lazy_star_empty",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("a*?b", "aaab", ref m)
Console.write("[\\{m.text}] \\{m.start} \\{m.end}\\n")
Regex.find("a*?b", "bbb", ref m)
Console.write("[\\{m.text}] \\{m.start} \\{m.end}\\n")
`,
		expected: "[aaab] 0 4\n[b] 0 1\n",
	},
	// lazy group quantifier (a)+? stops early
	{
		name: "regex_lazy_group",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("a+?a", "aaa", ref m)
Console.write("[\\{m.text}]\\n")
Regex.find("a+a", "aaa", ref m)
Console.write("[\\{m.text}]\\n")
var List<string> groups = List<string>()
if Regex.captures("(a+?)(a*)", "aaa", ref groups) {
	if groups.length == 3 {
		Console.write("[\\{groups.at(1)}] [\\{groups.at(2)}]\\n")
	}
}
`,
		expected: "[aa]\n[aaa]\n[a] [aa]\n",
	},
	// ── regex_shorthand: Regex class shorthands
	// \\d matches ASCII digits
	{
		name: "regex_shorthand_digit",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("\\\\d+", "abc 123 def", ref m)
Console.write("[" + m.text + "] " + "\\{m.start} \\{m.end}\\n")
Console.write("\\{Regex.test("\\\\d", "x")}\\n")
`,
		expected: "[123] 4 7\nfalse\n",
	},
	// \\w matches word characters
	{
		name: "regex_shorthand_word",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("\\\\w+", "  foo_bar1!  ", ref m)
Console.write("[" + m.text + "]\\n")
Console.write("\\{Regex.test("\\\\w", "!")}\\n")
Console.write("\\{Regex.test("\\\\w", "_")}\\n")
`,
		expected: "[foo_bar1]\nfalse\ntrue\n",
	},
	// \\b and \\B are zero-width, and the ends of the input are not words
	{
		name: "regex_word_boundary",
		source: `
for p of ["\\\\bcat\\\\b", "\\\\Bcat", "cat\\\\B", "\\\\b[a-z]+", "a\\\\b|b", "(?:^|x)\\\\bcat", "[^c]\\\\b"] {
	const re = Regex.compile(p)
	var line = ""
	for text of ["cat", "a cat.", "concat", "cat_1", "xcat", ""] {
		line += re.replace_all(text, "#") + "|"
	}
	Console.write_line(line)
}
Console.write_line("\\{Regex.test_ci("\\\\bCAT\\\\b", "a cat")} \\{Regex.test_ci("\\\\Bcat", "a cat")}")
`,
		expected:
			"#|a #.|concat|cat_1|xcat||\ncat|a cat.|con#|cat_1|x#||\ncat|a cat.|concat|#_1|xcat||\n#|# #.|#|#_1|#||\ncat|# cat.|concat|cat_1|xcat||\n#|a cat.|concat|#_1|xcat||\nca#|##ca#.|conca#|cat_#|xca#||\ntrue false\n",
	},
	// Each pattern, over each text, replaces what JavaScript does: a group is
	// gone back into when the rest fails, and an escape doesn't end a class
	{
		name: "regex_backtracks_into_groups",
		source: `
for p of ["(a+)ab", "(a|ab)(c|bcd)$", "^(\\\\S+), (\\\\S+)$", "(?:a|ab){2}c", "(x(?:\\\\d|1[0-7]))\\\\]", "(a*)+b", "(a?)?b", "[^[]*\\\\[(x|y)[\\\\],]", "[\\\\]a]+", "[ -!#-[\\\\]-~]+", "(\\\\([^)]*\\\\))?;", "(?<=a+)b", "^([a-z]*?)(?:@P)?$", "(?:ab??)??c"] {
	const re = Regex.compile(p)
	var line = ""
	for text of ["aaab", "abcd", "x1, x19", "aabc", "[x12]", "f(a, [b]);", "a]\\"b", "x@P", ""] {
		line += re.replace_all(text, "#") + "|"
	}
	Console.write_line(line)
}
`,
		expected:
			'#|abcd|x1, x19|#c|[x12]|f(a, [b]);|a]"b|x@P||\naaab|#|x1, x19|a#|[x12]|f(a, [b]);|a]"b|x@P||\naaab|abcd|#|aabc|[x12]|#|a]"b|x@P||\naaab|abcd|x1, x19|#|[x12]|f(a, [b]);|a]"b|x@P||\naaab|abcd|x1, x19|aabc|[#|f(a, [b]);|a]"b|x@P||\n#|#cd|x1, x19|#c|[x12]|f(a, [#]);|a]"#|x@P||\naa#|#cd|x1, x19|a#c|[x12]|f(a, [#]);|a]"#|x@P||\naaab|abcd|x1, x19|aabc|[x12]|f(a, [b]);|a]"b|x@P||\n#b|#bcd|x1, x19|#bc|[x12#|f(#, [b#);|#"b|x@P||\n#|#|#|#|#|#|#"#|#||\naaab|abcd|x1, x19|aabc|[x12]|f#|a]"b|x@P||\naaa#|a#cd|x1, x19|aa#c|[x12]|f(a, [b]);|a]"b|x@P||\n#|#|x1, x19|#|[x12]|f(a, [b]);|a]"b|#||\naaab|#d|x1, x19|a#|[x12]|f(a, [b]);|a]"b|x@P||\n',
	},
	// \\s matches ASCII whitespace
	{
		name: "regex_shorthand_space",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("\\\\s+", "a\\t\\nb c", ref m)
Console.write("[" + m.text + "]\\n")
Console.write("\\{Regex.test("\\\\s", "x")}\\n")
`,
		expected: "[\t\n]\nfalse\n",
	},
	// complement shorthands invert the set
	{
		name: "regex_shorthand_complements",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("\\\\D+", "12ab34", ref m)
Console.write("[" + m.text + "]\\n")
Regex.find("\\\\W+", "ab.-!cd", ref m)
Console.write("[" + m.text + "]\\n")
Regex.find("\\\\S+", "  xy ", ref m)
Console.write("[" + m.text + "]\\n")
`,
		expected: "[ab]\n[.-!]\n[xy]\n",
	},
	// shorthands work inside classes
	{
		name: "regex_shorthand_in_class",
		source: `
var RegexMatch m = RegexMatch()
Regex.find("[\\\\d_]+", "a 12_4 b", ref m)
Console.write("[" + m.text + "]\\n")
Console.write("\\{Regex.test("[\\\\s]", "x")}\\n")
`,
		expected: "[12_4]\nfalse\n",
	},
	// quantified shorthands with the prefilter
	{
		name: "regex_shorthand_count_replace",
		source: `
Console.write("\\{Regex.count("\\\\d", "a1b22c333")}\\n")
Console.write(Regex.replace_all("\\\\d", "a1b22c333", "N"))
Console.write("\\n")
`,
		expected: "6\naNbNNcNNN\n",
	},
	// case-insensitive folding leaves shorthands intact
	{
		name: "regex_shorthand_ci",
		source: `
var RegexMatch m = RegexMatch()
Regex.find_ci("\\\\d+", "ab:77", ref m)
Console.write("[" + m.text + "]\\n")
Console.write("\\{Regex.test_ci("\\\\w", "!")}\\n")
`,
		expected: "[77]\nfalse\n",
	},
	// ── shift-and fast path: equal-length alternatives of literals/classes
	{
		name: "regex_shift_and_count",
		source: `
Console.write("\\{Regex.count("agggtaaa|tttaccct", "agggtaaatttaccctxxagggtaaa")} ")
Console.write("\\{Regex.count("[cgt]gggtaaa|tttaccc[acg]", "cgggtaaatttacccaggggtaaa")} ")
Console.write("\\{Regex.count("aa", "aaaaa")} ")
Console.write("\\{Regex.count("ab|c", "abcab")} ")
Console.write("\\{Regex.count("\\\\.\\\\.", "a...b....")} ")
Console.write("\\{Regex.count("[^a]b", "abxbbb")}\\n")
`,
		expected: "3 3 2 3 3 2\n",
	},
	{
		name: "regex_shift_and_replace",
		source: `
Console.write(Regex.replace_all("a[NSt]|BY", "xaNyBYzat", "<2>") + "\\n")
Console.write(Regex.replace_all("tHa[Nt]", "tHaNtHat", "<4>") + "\\n")
Console.write(Regex.replace_all("bc", "abc", "!") + "\\n")
Console.write(Regex.replace_all("zz", "abc", "!") + "\\n")
Console.write(Regex.replace_all_ci("ab", "xAbyaB", "-") + "\\n")
`,
		expected: "x<2>y<2>z<2>\n<4><4>\na!\nabc\nx-y-\n",
	},
	// ── shift-and with unequal-length alternatives: leftmost start first,
	// then the earlier alternative at the same start
	{
		name: "regex_shift_and_unequal",
		source: `
Console.write("\\{Regex.count("abcd|bc", "abcd")} ")
Console.write("\\{Regex.count("cat|horse|ox", "a horse, a cat and an ox; oxcat")}\\n")
Console.write(Regex.replace_all("abcd|bc", "abcbcd", "!") + "\\n")
Console.write(Regex.replace_all("ab|abc", "abcab", "-") + "\\n")
Console.write(Regex.replace_all("abc|ab", "abcab", "-") + "\\n")
Console.write(Regex.replace_all("xab|a", "xab", "!") + "\\n")
Console.write(Regex.replace_all("xabq|a", "xabz", "!") + "\\n")
Console.write(Regex.replace_all("abc|a", "abd abc", "!") + "\\n")
Console.write(Regex.replace_all("a|abc", "abc", "!") + "\\n")
`,
		expected: "1 5\na!!d\n-c-\n--\n!\nx!bz\n!bd !\n!bc\n",
	},
];

test("regex cases (one program)", async () => {
	await run_snippet_cases("regex_cases", CASES, opts);
});

describe("regex_captures", () => {
	// Companion-C allocations aren't tracked by the audit wrappers (which only
	// wrap assembly-side malloc/free), so audit would report a counter imbalance.
	const opts = { arch: "aarch64", audit: false } as const;

	function run(source: string, name: string, expected: string) {
		return async () => {
			await run_cached(name, source, expected, opts);
		};
	}

	describe("Regex captures", () => {
		test(
			"group count ignores classes and escapes",
			run(
				// Pattern regex: \( [ab] (y) — the escaped '(' and the class are
				// not capture groups. ("\134" is a backslash byte; raw "\("
				// escapes aren't recognized by the aarch64 assembler's .asciz.)
				`
var List<string> groups = List<string>()
if Regex.captures("\\134([ab](y)", "(by", ref groups) {
	if groups.length == 2 {
		Console.write("[\\{groups.at(0)}] [\\{groups.at(1)}]\\n")
	}
}
`,
				"regex_captures_count_ignores_class_escape",
				"[(by] [y]\n",
			),
		);
	});
});

describe("regex_ci", () => {
	// Companion-C allocations aren't tracked by the audit wrappers (which only
	// wrap assembly-side malloc/free), so audit would report a counter imbalance.
	const opts = { arch: "aarch64", audit: false } as const;

	function run(source: string, name: string, expected: string) {
		return async () => {
			await run_cached(name, source, expected, opts);
		};
	}

	describe("Regex case-insensitive", () => {
		test(
			"escaped punctuation is structure, escaped letters fold",
			run(
				// "\134" is a backslash byte: pattern is \(x\) — literal parens —
				// and a\qz — an escaped letter folds to [qQ]. ("\134" dodges the
				// aarch64 assembler's .asciz, which lacks \( and \q escapes.)
				`
Console.write("\\{Regex.test_ci("\\134(x\\134)", "(X)")}\\n")
Console.write("\\{Regex.test_ci("\\134(x\\134)", "(x)")}\\n")
Console.write("\\{Regex.test_ci("a\\134qz", "AQZ")}\\n")
`,
				"regex_ci_escape",
				"true\ntrue\ntrue\n",
			),
		);
	});
});

describe("regex_compiled", () => {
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

func scan = (ref Scanner s, string text) {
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
});

describe("regex_literal_skip", () => {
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
});
