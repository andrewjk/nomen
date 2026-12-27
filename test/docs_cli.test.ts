import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { parse_args } from "../cli/src/args";
import { collect_docs, docs_pages, run_docs } from "../cli/src/docs";
import { outfile_for, project_root_for } from "../cli/src/paths";
import build from "../src/build";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import { parse_program, parse_raw } from "./parse_with_imports";

const batch = output_batch("docs_cli");

// A tiny library: package.jsonc with `exports`, one root file and one nested
// namespace, so namespaces and the library-mode file walk are exercised.
function make_library(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-docs-"));
	fs.writeFileSync(
		path.join(dir, "package.jsonc"),
		'{ "name": "Lib", "exports": ["./Lib/*", "./Lib/Text/*"] }',
	);
	fs.mkdirSync(path.join(dir, "Lib", "Text"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, "Lib", "Stack.nm"),
		`/**
 * A last-in, first-out stack
 **/
pub mv struct Stack<T>: Countable {
	var length = 0
	internal var secret = 0

	/** Push a value on top */
	pub func push = (
		ref self,
		mv T value,
	) {
		self.length += 1
	}

	/**
	 * How many values the stack
	 * holds.
	 *
	 * Constant time.
	 **/
	pub inline func count = (self, out int) {
		return self.length
	}

	pub func empty = (out Stack<T>) {
		return Stack<T>()
	}

	func #destroy = (self) { }
}

/** Something countable */
pub trait Countable {
	func count = (self, out int)
}

/** A choice */
pub enum Pick<T> {
	/** Exactly one value **/
	case one(T value)
	case none
}

pub func helper = (int a, out int) {
	return a // the result
}

/** The answer */
pub const ANSWER = 42 // not part of the signature

func private_helper = () { }

/** File permissions */
pub bitset Perm {
	/** May read **/
	case read
	case write
}
`,
	);
	fs.writeFileSync(
		path.join(dir, "Lib", "Text", "Words.nm"),
		`/** Word utilities **/
pub struct Words {
	pub func count = (string s, out int) {
		return 0
	}
}
`,
	);
	return dir;
}

describe("nomen docs", () => {
	test("collects a structured model of pub declarations", () => {
		const dir = make_library();
		try {
			const model = collect_docs(dir);
			const names = model.entries.map((e) => `${e.namespace}::${e.name}`);
			expect(names).toEqual([
				"Lib::Stack",
				"Lib::Countable",
				"Lib::Pick",
				"Lib::helper",
				"Lib::ANSWER",
				"Lib::Perm",
				"Lib::Text::Words",
			]);

			const stack = model.entries[0];
			expect(stack).toMatchObject({
				kind: "struct",
				file: "Lib/Stack.nm",
				line: 4,
				signature: "mv struct Stack<T>: Countable",
				doc: "A last-in, first-out stack",
				type_params: ["T"],
				traits: ["Countable"],
			});
			// Multi-line parameter lists fold onto one line; `pub`/`inline`
			// drop; internal members and `#destroy` are left out.
			expect(stack.members.map((m) => [m.kind, m.signature, m.doc])).toEqual([
				["field", "var length = 0", undefined],
				["method", "func push = (ref self, mv T value)", "Push a value on top"],
				[
					"method",
					"func count = (self, out int)",
					"How many values the stack\nholds.\n\nConstant time.",
				],
				["static", "func empty = (out Stack<T>)", undefined],
			]);

			const pick = model.entries[2];
			// A case takes its own doc comment; an undocumented case after it
			// doesn't inherit it (nor the enum's).
			expect(pick.members.map((m) => [m.signature, m.doc, m.line])).toEqual([
				["case one(T value)", "Exactly one value", 41],
				["case none", undefined, 42],
			]);
			expect(model.entries[3].signature).toBe("func helper = (int a, out int)");
			expect(model.entries[4].signature).toBe("const ANSWER = 42");
			// Bitset flags take docs the same way.
			expect(model.entries[5].members.map((m) => [m.signature, m.doc, m.line])).toEqual([
				["case read", "May read", 57],
				["case write", undefined, 58],
			]);
			expect(model.entries[6].members[0]).toMatchObject({
				kind: "static",
				signature: "func count = (string s, out int)",
			});
			expect(model.warnings).toEqual(["func `helper` has no doc comment (Stack.nm:45)"]);
		} finally {
			fs.rmSync(dir, { recursive: true });
		}
	});

	test("an enum's methods are its members", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-docs-enum-"));
		try {
			fs.writeFileSync(
				path.join(dir, "Side.nm"),
				`/** One of two sides **/
pub enum Side: Stringable {
	case left
	case right

	/**
	 * The other side.
	 **/
	pub func flip = (self, out Side) {
		return if self == .left -> Side.right else -> Side.left
	}

	pub func to_string = (self, mv out string) {
		return "side"
	}
}
`,
			);
			const model = collect_docs(dir);
			expect(model.warnings).toEqual([]);
			expect(model.entries.map((e) => e.name)).toEqual(["Side"]);
			expect(model.entries[0].traits).toEqual(["Stringable"]);
			expect(model.entries[0].members.map((m) => [m.kind, m.name, m.signature, m.doc])).toEqual([
				["case", "left", "case left", undefined],
				["case", "right", "case right", undefined],
				["method", "flip", "func flip = (self, out Side)", "The other side."],
				["method", "to_string", "func to_string = (self, mv out string)", undefined],
			]);
		} finally {
			fs.rmSync(dir, { recursive: true });
		}
	});

	test("writes markdown, and api.json with --json", () => {
		const dir = make_library();
		const log = console.log;
		console.log = () => {};
		try {
			run_docs(dir, { json: true });
			const md = fs.readFileSync(path.join(dir, "docs", "Lib", "Stack.md"), "utf8");
			expect(md).toContain("## `mv struct Stack<T>: Countable`");
			expect(md).toContain("- `func push = (ref self, mv T value)` — Push a value on top");
			// A wrapped doc's first paragraph, joined onto one line.
			expect(md).toContain("- `func count = (self, out int)` — How many values the stack holds.\n");
			expect(md).toContain("- `case one(T value)` — Exactly one value");
			expect(fs.existsSync(path.join(dir, "docs", "Lib", "Text", "Words.md"))).toBe(true);
			const json = JSON.parse(fs.readFileSync(path.join(dir, "docs", "api.json"), "utf8"));
			expect(json.entries).toHaveLength(7);
		} finally {
			console.log = log;
			fs.rmSync(dir, { recursive: true });
		}
	});

	test("a project with an entry documents its module folder into <project>/docs", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-docs-app-"));
		const files: Record<string, string> = {
			"package.jsonc": JSON.stringify({
				name: "App",
				entry: "src/main.nm",
				// A dependency URL must survive comment stripping, and the
				// checkout under .nomen/ must not be documented.
				dependencies: { Greet: "https://github.com/someone/greet" },
			}),
			"src/main.nm": "pub func main = () {\n\tvar x = 1\n}\n",
			"src/hi.nm": "/** Say hi. **/\npub func hi = (out int) => greet()\n",
			".nomen/packages/Greet-0123456789ab/src/greet.nm":
				"/** Dep. **/\npub func greet = (out int) => 1\n",
		};
		for (const [rel, text] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
			fs.writeFileSync(path.join(dir, rel), text);
		}
		const model = collect_docs(dir);
		expect(model.entries.map((e) => e.name).sort()).toEqual(["hi", "main"]);
		expect(model.out_root).toBe(path.join(dir, "docs"));
		run_docs(dir);
		expect(fs.existsSync(path.join(dir, "docs", "hi.md"))).toBe(true);
		expect(fs.existsSync(path.join(dir, "src", "docs"))).toBe(false);
	});

	test("generic methods and #if members are listed", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-docs-members-"));
		try {
			fs.writeFileSync(
				path.join(dir, "Tool.nm"),
				`/** A tool **/
pub struct Tool {
	pub func pick<T> = (self, T value, out T) {
		return value
	}
	#if META.arch == "c" {
		pub func native = (self, out int) => 1
	} else {
		pub func other = (self, out int) => 2
	}
}

#if META.arch == "c" {
	/** Only on C **/
	pub func on_c = (out int) => 1
}
`,
			);
			const model = collect_docs(dir);
			expect(model.entries.map((e) => e.name)).toEqual(["Tool", "on_c"]);
			expect(model.entries[0].members.map((m) => m.signature)).toEqual([
				"func pick<T> = (self, T value, out T)",
				"func native = (self, out int)",
			]);
		} finally {
			fs.rmSync(dir, { recursive: true });
		}
	});

	// Out of date? `npx tsx cli/src/index.ts docs --in core && npx vp fmt core/docs`,
	// and delete the page of a file that is gone.
	test("core/docs is what the library's source generates", () => {
		const root = path.resolve("core/docs");
		// (All the formatter changes is how code is indented, and `*this*`.)
		const lines = (text: string) =>
			text
				.split("\n")
				.map((line) => line.trim().replace(/(?<![*\w])\*(\w+)\*(?![*\w])/g, "_$1_"))
				.join("\n")
				.trim();
		const tracked = fs
			.readdirSync(root, { recursive: true, encoding: "utf8" })
			.filter((file) => file.endsWith(".md"))
			.map((file) => file.split(path.sep).join("/"));
		const pages = docs_pages(collect_docs("core"));
		expect(tracked.sort()).toEqual([...pages.keys()].sort());
		for (const [file, markdown] of pages) {
			expect(lines(fs.readFileSync(path.join(root, file), "utf8")), file).toBe(lines(markdown));
		}
	});

	test("--json is a boolean option", () => {
		expect(parse_args(["docs", "--json"]).json).toBe(true);
		expect(parse_args(["docs"]).json).toBe(false);
	});

	test("doc comments attach across modifiers and attributes", () => {
		const source = `/** A list **/
pub mv struct List<T> {
	var length = 0
}

/** Tagged **/
@table("t")
pub struct Row {
	/** The id **/
	pub var id = 0
}

/** Stray **/
const X = 1
pub struct NoDoc { }
`;
		const statements = parse(source).root.statements as unknown as { doc?: string }[];
		expect(statements.map((s) => s.doc)).toEqual(["A list", "Tagged", "Stray", undefined]);
	});
});

describe("nomen_agents_doc", () => {
	// NOMEN_AGENTS.md is the reference `nomen init` copies into every new
	// project as AGENTS.md: its complete examples must compile. (Blocks with
	// `...` placeholders are skipped; add a key here when adding a block.)

	const system = get_library(path.resolve("core"));
	const doc = fs.readFileSync("NOMEN_AGENTS.md", "utf8");
	const blocks = [...doc.matchAll(/```nomen\n([\s\S]*?)```/g)].map((m) => m[1]);
	const wanted = [
		"func describe",
		"func doubled",
		"pub func map<U>",
		"Channel<int>()",
		"func watch",
	];

	for (const key of wanted) {
		test(key, () => {
			const block = blocks.find((b) => b.includes(key));
			expect(block).toBeDefined();
			const top = key.startsWith("Channel")
				? `import System\n\npub func main = () {\n${block}\n}\n`
				: `import System\n\n${block}\npub func main = () {\n}\n`;
			const errors = parse(top, system).errors.map((e) => `${e.line}: ${e.message}`);
			expect(errors).toEqual([]);
		});
	}
});

describe("tour_sample", () => {
	// The front-page tour (site/src/samples/tour.nm) is highlighted on the home
	// page and compiled on demand in the playground — it must stay a working
	// program on both native backends, mv struct and all. Read from disk so the
	// test can never drift from the sample the site actually shows.

	const TOUR = fs.readFileSync(
		path.resolve(import.meta.dirname, "../site/src/samples/tour.nm"),
		"utf8",
	);

	test("the front-page tour compiles and runs on both backends", async () => {
		// rename to "painted door", then the `mv`-transfer demo renames again via
		// an existing binding; rect(2,3)*4 = 24, circle(1)*6 = 18 → total 42.
		const expected = "The good door: 24\nTotal area: 42\nPer worker: 14\nWith no workers: 0\n";
		for (const arch of ["aarch64", "c"] as const) {
			const parsed = parse_program(TOUR, { arch });
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch, audit: true });
			expect(result.errors ?? []).toEqual([]);
			await check_output(`tour_sample_${arch}`, result, expected, { arch, audit: true });
		}
	});

	test("the tour also builds for the js backend (playground target)", () => {
		const parsed = parse_program(TOUR, { arch: "js" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "js" });
		expect(result.errors ?? []).toEqual([]);
	});
});

describe("demos_check", () => {
	// The demos must parse + check against the local compiler. (They are built
	// by the released CLI in CI; this keeps them green against HEAD.)
	describe("demos check", () => {
		const demos = ["button", "controls", "todo"];
		for (const demo of demos) {
			test(demo, () => {
				const source = fs.readFileSync(path.resolve("demos", demo, "src", "main.nm"), "utf8");
				const parsed = parse_raw(source);
				expect(parsed.errors).toEqual([]);
			});
		}
	});
});

describe("bench_test", () => {
	describe("bench/test.nm", () => {
		test("compiles without errors", () => {
			const lib = get_library(path.resolve(import.meta.dirname, "../core"));
			const src = fs.readFileSync(path.resolve(import.meta.dirname, "../bench/test.nm"), "utf-8");
			const parsed = parse(src, lib);
			expect(parsed.errors).toEqual([]);
		});
	});
});

describe("cli_out", () => {
	function make_project(): { dir: string; input: string } {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-out-"));
		fs.writeFileSync(path.join(dir, "package.jsonc"), "{}");
		fs.mkdirSync(path.join(dir, "src"), { recursive: true });
		const input = path.join(dir, "src", "bench_one.nm");
		fs.writeFileSync(input, "");
		return { dir, input };
	}

	describe("build --out", () => {
		test("explicit --out wins, resolved against cwd", () => {
			const { dir, input } = make_project();
			try {
				expect(outfile_for(input, false, "custom/bin")).toBe(path.resolve("custom/bin"));
				expect(outfile_for(input, false, "/abs/out")).toBe("/abs/out");
				expect(outfile_for(input, true, "custom/test_bin")).toBe(path.resolve("custom/test_bin"));
			} finally {
				fs.rmSync(dir, { recursive: true });
			}
		});

		test("default is build dir + entry basename", () => {
			const { dir, input } = make_project();
			try {
				expect(project_root_for(input)).toBe(dir);
				expect(outfile_for(input, false, undefined)).toBe(path.join(dir, "build", "bench_one"));
				expect(outfile_for(input, true, undefined)).toBe(
					path.join(dir, "build", "test", "bench_one"),
				);
			} finally {
				fs.rmSync(dir, { recursive: true });
			}
		});

		test("parse_args captures --out and -o", () => {
			expect(parse_args(["build", "--in", "a.nm", "--out", "b"]).out).toBe("b");
			expect(parse_args(["build", "-i", "a.nm", "-o", "b"]).out).toBe("b");
			expect(parse_args(["build", "--in", "a.nm"]).out).toBeUndefined();
		});
	});
});

describe("embed_file", () => {
	// `#embed_file("path")` — SPEC.md, "Compile-time Embedding". The literal is
	// materialized at parse time (the file is read by the compiler), so both
	// backends see an ordinary string literal. The embedded bytes include the
	// escape-sensitive forms (quote, tab, newline, a control byte) that the
	// literal encoding must round-trip.

	const CORPUS = 'hello\nembed "world"\ttab\x01end\n';

	describe("embedFile", () => {
		batch.test(
			"const initializer carries the file's bytes on both backends",
			`
const string corpus = #embed_file("test/fixtures/embed_corpus.txt")
Console.write(corpus)
Console.write("\\{corpus.length}\\n")
`,
			"embed_file_const",
			CORPUS + `${CORPUS.length}\n`,
		);

		// banner = "NOMEN\ncompile-time embedded text\n" — length 33, slice(0,5) = "NOMEN"
		batch.test(
			"interpolation and slicing see an ordinary string",
			`
const string banner = #embed_file("assets/banner.txt")
Console.write("\\{banner.length}|\\{banner.slice(0, 5).to_string()}|\\n")
`,
			"embed_file_methods",
			"33|NOMEN|\n",
		);
	});
});
