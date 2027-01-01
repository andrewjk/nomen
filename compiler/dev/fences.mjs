// fences.mjs [file…]: does the compiler take every example in the documents, and refuse those that are marked as an error? Each has to
// compile as it is, as what `main` does, or with the examples before it under the same heading. Without files: all of them. With -v: what each example says is
// wrong, next to what the compiler says.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = import.meta.dirname;
const root = path.join(import.meta.dirname, "../..");
const nomen = path.resolve(here, "../build/nomen");

/** Examples that aren't programs, and why. */
const SKIP = {
	"NOMEN_AGENTS.md|AGENTS.md > Quick Syntax Reference > Compile-time embedding|0":
		"needs a file on disk",
	"SPEC.md|Nomen Language Specification > Declarations > Imports|0": "display: `import ModuleName`",
	// SPEC — display/asset/library-only blocks.
	"SPEC.md|Nomen Language Specification > Statements > Return|0":
		"display: bare `return value` fragment",
	"SPEC.md|Nomen Language Specification > Expressions > Compile-time Embedding|0":
		"needs an assets/banner.txt on disk",
	"SPEC.md|Nomen Language Specification > Unsafe Code|1":
		"library-only: unsafe is reserved for the System library",
	"SPEC.md|Nomen Language Specification > Concurrency > Sendable|0":
		"library-only: System's own `Sendable` declaration (the name is reserved for it)",
	"SPEC.md|Nomen Language Specification > Compile-Time Conditionals > Compile-Time Errors (`#error`)|1":
		"intentional #error example (always fails)",
	"SPEC.md|Nomen Language Specification > Compile-Time Conditionals > Compile-Time Errors (`#error`)|2":
		"intentional #error example (always fails)",
	"SPEC.md|Nomen Language Specification > Concurrency > The Task Handle|0":
		"display: body-less method signature listing",
};

/**
 * Context a snippet assumes but does not show: a variable the surrounding
 * prose introduces, or declarations from an earlier section. The text is
 * prepended to the compiled unit; the block itself stays the doc's own.
 */
const CONTEXT = {
	"NOMEN_AGENTS.md|AGENTS.md > Language Directives > Prefer implicit types|0": `const text = "a b"
func list_words = (string s, out List<string>) => s.split(" ").to_list()`,
	"NOMEN_AGENTS.md|AGENTS.md > Language Directives > Loop updates go in the header|0": `const n = 4
var i = 0
var total = 0`,
	"NOMEN_AGENTS.md|AGENTS.md > Language Directives > No `else if` — use `switch`|0": `const moved = true
const is_ins = false
var x = 0
var y = 0`,
	"NOMEN_AGENTS.md|AGENTS.md > Language Directives > Identifiers, logs, CSV, compression, URLs|0": `import System::Text
import System::IO
import System::Net
const text = "a"
const upload = "b"
const link = "c"
const port = 80`,
	"NOMEN_AGENTS.md|AGENTS.md > Quick Syntax Reference > Control flow|0": `const cond = false
const x = 1
const n = 2
var i = 0
var array = [1, 2]
const list = List<int>()
const set = Set<int>()
const map = Map<int, int>()`,
	"NOMEN_AGENTS.md|AGENTS.md > Quick Syntax Reference > Tasks and cancellation|0": `const key = "a"
func from_cache = (string key, out string) => key.copy()
func from_db = (string key, out string) => key.copy()`,
	"SPEC.md|Nomen Language Specification > Types > Reference Types > Declared Field Effects|1": `mv struct Stats {
    var int hits
}

mv struct Item {
    var int weight
    mv Box<Stats> stats

    func touch = (ref self {}, int by) {
        self.weight = self.weight + by
    }
}`,
	"SPEC.md|Nomen Language Specification > Types > Reference Types > One Object, Two Parameters|0": `mv struct Stats {
    var int hits
}

mv struct Item {
    var int weight
    mv Box<Stats> stats

    func touch = (ref self {}, int by) {
        self.weight = self.weight + by
    }
}`,
	"SPEC.md|Nomen Language Specification > Statements > Match Statement|5": `mv struct Tab {
    var visits = 0
}

mv enum Pane {
    case tab(Tab tab)
    case count(int n)
}`,
	"README.md|The Nomen Programming Language > Language Overview > Strings|0": `const name = "Alice"
var age = 30`,
	"README.md|The Nomen Programming Language > Language Overview > Pattern Matching|0": `enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)`,
	"README.md|The Nomen Programming Language > Language Overview > Pattern Matching|1": `enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)`,
	"README.md|The Nomen Programming Language > Language Overview > Pattern Matching|2": `enum Shape {
    case circle(int radius)
    case rect(int width, int height)
}

const shape = Shape.rect(10, 20)`,
	"SPEC.md|Nomen Language Specification > Errors > The `!!` Result Coalesce|0": `error FetchError {
    case notfound
}

func fetch = (string url, out int ! FetchError) {
    if url == "" {
        return .notfound
    }
    return 7
}`,
	"SPEC.md|Nomen Language Specification > Errors > Postfix `!` — Propagate|0": `error FetchError {
    case notfound
}`,
	"SPEC.md|Nomen Language Specification > Errors > Handling the Error Side: `try / catch`|2": `error LoadError {
    case timeout
    case offline
}

error ParseError {
    case syntax
    case corrupt
}

func load = (string path, out int ! LoadError, ParseError) {
    if path == "/slow" {
        return .timeout
    }
    if path == "/bad" {
        return .syntax
    }
    return 7
}`,
	"SPEC.md|Nomen Language Specification > Declarations > Match, Switch and If as Expressions|0":
		"var x = 5",
	"SPEC.md|Nomen Language Specification > Declarations > Match, Switch and If as Expressions|1":
		"var x = 5",
	"SPEC.md|Nomen Language Specification > Declarations > Match, Switch and If as Expressions|2":
		"var ok = true",
	"SPEC.md|Nomen Language Specification > Statements > If/Else|0": "var x = 5",
	"SPEC.md|Nomen Language Specification > Statements > If/Else|1": "var x = 5",
	"SPEC.md|Nomen Language Specification > Statements > If/Else|2": "var x = 5",
	"SPEC.md|Nomen Language Specification > Statements > If Expression (with `->` return syntax)|0":
		"var condition = true",
	"SPEC.md|Nomen Language Specification > Statements > Match Statement|0": "var x = 1",
	"SPEC.md|Nomen Language Specification > Statements > Match Statement|2": "var flag = true",
	"SPEC.md|Nomen Language Specification > Statements > Switch Statement|0": "var x = 1",
	"SPEC.md|Nomen Language Specification > Statements > While Loop|0": "var x = 0",
	"SPEC.md|Nomen Language Specification > Statements > For Loop|2": `struct Point {
    var int x
    var int y
}`,
	"SPEC.md|Nomen Language Specification > Statements > For Loop|5": "const int[] items = [1, 2, 3]",
	"SPEC.md|Nomen Language Specification > Statements > Branch Values|0":
		"var x = 1\nvar score = 95",
	"SPEC.md|Nomen Language Specification > Expressions > String Operations|0":
		'const name = "World"',
	"SPEC.md|Nomen Language Specification > Expressions > String Interpolation|0": `const name = "Alice"
const age = 30`,
	"SPEC.md|Nomen Language Specification > Expressions > Field Access|0": `struct Point {
    var int x
    var int y
}`,
	"SPEC.md|Nomen Language Specification > Expressions > Method Calls|0": `struct Point {
    var int x
    var int y

    func add = (self, Point other, out Point) {
        return Point(self.x + other.x, self.y + other.y)
    }
}

const point = Point(5, 10)
const other = Point(1, 2)`,
	"SPEC.md|Nomen Language Specification > Compile-Time Conditionals > Type-Body Loops and Generated Names (`#` splices)|0": `struct Base {
    var width = 0
}`,
	"SPEC.md|Nomen Language Specification > Standard Library > Task|0": `func compute = (uint64 n, out uint64) {
    return n + 1
}`,
	"SPEC.md|Nomen Language Specification > Standard Library > Task|1": `func compute = (uint64 n, out uint64) {
    return n + 1
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > Thread|3": `func fetch = (uint64 id) {
    Console.write_line("fetching \\{id}")
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > async block (nursery)|1": `error FetchError {
    case notfound
}

func warm_cache = () {
}

func fetch_page = (out int ! FetchError) {
    return .notfound
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > async block (nursery)|2": `func long_running = (uint64 n) {
    Console.write_line("long")
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > async value|0": `const key = 1

func fetch_from_cache = (int k, out string) {
    return "cached"
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > async value|1": `const key = 1

func fetch_from_cache = (int k, out string) {
    return "cached"
}

func fetch_from_db = (int k, out string) {
    return "db"
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > The Task Handle|1": `const id = 1

func load_user = (int id, out string) {
    return "ann"
}

func load_orders = (int id, out int) {
    return 3
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > Nursery (escape hatch)|0": `const conn = 1

func parse = (uint64 conn) {
    Console.write_line("\\{conn}")
}

func respond = (uint64 conn) {
    Console.write_line("\\{conn}")
}`,
	"SPEC.md|Nomen Language Specification > Concurrency > Nursery (escape hatch)|2": `const key = 1

func fetch_from_cache = (int k, out int) {
    return k
}

func fetch_from_db = (int k, out int) {
    return k
}`,
};

/** Extract fenced blocks with their heading trail and per-heading index. */
function extract_fences(file, lang) {
	const source = fs.readFileSync(path.resolve(root, file), "utf8");
	const lines = source.split("\n");
	const fences = [];
	const headings = [];
	const seen = new Map();
	let in_fence = false;
	let fence_lang = "";
	let code = [];
	let start = 0;
	let fence_heading = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		if (!in_fence && heading) {
			const level = heading[1].length;
			headings.length = level - 1;
			headings[level - 1] = heading[2].trim();
			continue;
		}
		const fence = /^```(.*)$/.exec(line);
		if (fence) {
			if (!in_fence) {
				in_fence = true;
				fence_lang = fence[1].trim();
				code = [];
				start = i + 1;
				fence_heading = headings.slice();
			} else {
				in_fence = false;
				if (fence_lang !== lang) continue;
				const trail = fence_heading.join(" > ");
				const index = seen.get(trail) ?? 0;
				seen.set(trail, index + 1);
				fences.push({
					key: `${path.basename(file)}|${trail}|${index}`,
					file,
					heading: fence_heading,
					index,
					line: start,
					code: code.join("\n"),
				});
			}
			continue;
		}
		if (in_fence) code.push(line);
	}
	return fences;
}

// (Not a line that is commented out.)
const ERROR_MARK = /^(?!\s*\/\/).*\/\/[^\n]*[Ee]rror:|^\s*\/\/ Error:/m;
const shows_texts = process.argv.includes("-v");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "fences-"));
let made = 0;

/** What the compiler says is wrong with a source. */
function faults(source) {
	const file = path.join(
		work,
		String(made++),
		/ref Tester/.test(source) ? "main.test.nm" : "main.nm",
	);
	fs.mkdirSync(path.dirname(file));
	fs.writeFileSync(file, source);
	return new Promise((done) => {
		execFile(nomen, ["check", "--json", "--in", file], { maxBuffer: 1 << 24 }, (_, out, err) => {
			try {
				const said = JSON.parse(out);
				done((said.diagnostics ?? said).filter((it) => it.severity === "error"));
			} catch {
				done([{ message: `crashed: ${out}${err}` }]);
			}
		});
	});
}

const IMPORTS = "import System\n";
// (For what the text says has to be imported.)
const ALL_IMPORTS = ["IO", "Text", "Net", "Crypto", "Test"]
	.map((name) => `import System::${name}\n`)
	.join("");
const as_module = (code) =>
	`${IMPORTS}${code}\n${/func main\b/.test(code) ? "" : "pub func main = () {}\n"}`;
// (What is imported is so for the whole file.)
const imported = (code) => code.match(/^import .*$/gm)?.join("\n") ?? "";
const as_main = (code) =>
	`${IMPORTS}${imported(code)}\npub func main = () {\n${code.replace(/^import .*$/gm, "")}\n}\n`;

async function look_at(fence, before, is_error) {
	const context = CONTEXT[fence.key] ?? "";
	const alone = `${context}\n${fence.code}`;
	const joined = `${context}\n${before.join("\n")}\n${fence.code}`;
	// (Two examples may both have a `p`.)
	const own = (list) =>
		list.filter(
			(it) =>
				!/is declared twice|already declared|is declared in this block already/.test(it.message),
		);
	if (is_error) {
		// (What is missing from an example isn't what is wrong in it.)
		const ways = [as_module(alone), as_main(alone), as_module(joined), as_main(joined)];
		const marks = [];
		fence.code.split("\n").forEach((line, i) => {
			if (ERROR_MARK.test(line)) marks.push([/^\s*(\/\/|\})/.test(line) ? 0 : i - 5, i]);
		});
		for (const way of ways) {
			// (Where the example starts: it is the last thing, but for a `main`.)
			const lines = way.split("\n");
			const last = fence.code.split("\n").length;
			let at = lines.length - last;
			while (at > 0 && lines[at] !== fence.code.split("\n")[0].replace(/^import .*$/, "")) at--;
			const wrong = own(await faults(way))
				.filter((it) => !/^Expected (a declaration|'= \()/.test(it.message))
				.filter((it) => !/^Unknown (name|type)/.test(it.message) || /unknown/i.test(fence.code));
			// (Said on its line, or under what it is about.)
			const found = wrong.find((it) =>
				marks.some(([from, to]) => it.line - 1 - at <= to && it.line - 1 - at >= from),
			);
			if (!found) continue;
			const said = /[Ee]rror: ?(.*(\n\s*\/\/.*)*)/.exec(fence.code)[1].replace(/\n\s*\/\/ */g, " ");
			if (shows_texts) console.log(`${fence.line}\n  ${said}\n  ${found.message.split("\n")[0]}`);
			return [wrong];
		}
		return;
	}
	const first = await faults(as_module(alone));
	if (!first.length) return;
	const second = await faults(as_main(alone));
	if (!second.length) return;
	let last = own(await faults(ALL_IMPORTS + as_module(joined)));
	if (!last.length) return;
	last = own(await faults(ALL_IMPORTS + as_main(joined)));
	if (!last.length) return;
	return [first, second, last].filter((list) => list.length);
}

const files = process.argv.slice(2).filter((it) => it !== "-v");
let [count, bad] = [0, 0];
for (const file of files.length
	? files
	: ["SPEC.md", "README.md", "NOMEN_AGENTS.md", "docs/MEMORY.md", "docs/UPGRADING.md"]) {
	const fences = extract_fences(file, "").concat(extract_fences(file, "nomen"));
	const jobs = [];
	for (const fence of fences) {
		if (SKIP[fence.key]) continue;
		const is_error = ERROR_MARK.test(fence.code);
		const trail = fence.heading.join(" > ");
		const before = fences.filter(
			(it) =>
				it.heading.join(" > ") === trail && it.index < fence.index && !ERROR_MARK.test(it.code),
		);
		jobs.push({ fence, is_error, before: before.map((it) => it.code) });
	}
	count += jobs.length;
	const work_on = async () => {
		for (let job = jobs.shift(); job; job = jobs.shift()) {
			const { fence, is_error, before } = job;
			const found = await look_at(fence, before, is_error);
			if (!!found === is_error) continue;
			bad++;
			if (shows_texts) console.log(fence.key);
			const where = `${file}:${fence.line} ${fence.heading.filter(Boolean).slice(-2).join(" > ")}`;
			console.log(
				`${where}: ${is_error ? "taken, and marked as an error" : found.map((list) => `\n    ${list[0].line ?? ""} ${list[0].message.split("\n")[0]}`).join("")}`,
			);
		}
	};
	await Promise.all([1, 2, 3, 4, 5, 6].map(work_on));
}
fs.rmSync(work, { recursive: true });
console.log(`${count} examples, ${bad} not as they say`);
process.exit(bad ? 1 : 0);
