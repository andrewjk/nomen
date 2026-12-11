import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import join, { resolve_src_module, strip_main_functions } from "../src/join.ts";

// ---------------------------------------------------------------------------
// strip_main_functions
// ---------------------------------------------------------------------------

test("strip_main_functions removes pub func main and its body, keeping the rest", () => {
	const src = `import System

pub func add = (int a, int b, out int) => a + b

pub func main = (Init init) {
	const x = add(1, 2)
	Console.write_line("\\{x}")
}
`;
	expect(strip_main_functions(src)).toBe(`import System

pub func add = (int a, int b, out int) => a + b

`);
});

test("strip_main_functions handles private func main and a body with nested braces", () => {
	const src = `func main = () {
	if true {
		Console.write("y")
	}
	for i in 0..3 {
		Console.write("\\{i}")
	}
}
func helper = () => 1
`;
	expect(strip_main_functions(src)).toBe(`func helper = () => 1
`);
});

test("strip_main_functions strips an arrow-bodied main", () => {
	expect(
		strip_main_functions(`pub func main = () => Console.write("hi")\nfunc x = () => 1\n`),
	).toBe(`func x = () => 1\n`);
});

test("strip_main_functions leaves non-main functions, calls and strings untouched", () => {
	const src = `import System
pub func add = (int a, int b, out int) => a + b
func main = () {
	const _ = add(1, 1)
}
pub func call_main = () {
	main()
}
`;
	expect(strip_main_functions(src)).toBe(`import System
pub func add = (int a, int b, out int) => a + b
pub func call_main = () {
	main()
}
`);
});

test("strip_main_functions is a no-op when there is no main", () => {
	const src = `import System
pub func add = (int a, int b, out int) => a + b
`;
	expect(strip_main_functions(src)).toBe(src);
});

test("strip_main_functions strips main's body even when it contains main as text", () => {
	const src = `import System
pub func main = () {
	Console.write("func main is just text")
}
`;
	expect(strip_main_functions(src)).toBe(`import System
`);
});

// ---------------------------------------------------------------------------
// resolve_src_module
// ---------------------------------------------------------------------------

test("resolve_src_module finds a src/ folder in the entry dir or its parent", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-src-module-"));
	try {
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(path.join(root, "src", "main.nm"), "pub func main = () {}\n");
		expect(resolve_src_module(root)).toBe(path.join(root, "src"));
		expect(resolve_src_module(path.join(root, "test"))).toBe(path.join(root, "src"));
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("resolve_src_module returns undefined when there is no src folder", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-no-src-"));
	try {
		expect(resolve_src_module(root)).toBeUndefined();
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------------------
// join: test files pull in the src/ module with main stripped
// ---------------------------------------------------------------------------

test("join for a test file inlines the src/ module with main stripped", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-test-"));
	try {
		fs.mkdirSync(path.join(root, "src"));
		fs.mkdirSync(path.join(root, "test"));
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\npub func add = (int a, int b, out int) => a + b\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);
		fs.writeFileSync(
			path.join(root, "test", "main.test.nm"),
			'import System\nimport System::Test\npub func test_add = (ref Tester t) {\n\tt.expect(add(2, 2) == 4, "2+2")\n}\n',
		);

		const input = join(path.join(root, "test", "main.test.nm"), undefined, { for_test: true });
		expect(input).toContain("pub func add = (int a, int b, out int) => a + b");
		expect(input).not.toContain("func main");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join for a test file resolves a src/ namespace import", () => {
	// `import Lib` from test/ resolves to src/Lib/ when there is no test/Lib.
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-test-ns-"));
	try {
		fs.mkdirSync(path.join(root, "src", "Lib"), { recursive: true });
		fs.mkdirSync(path.join(root, "test"));
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\nimport Lib\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);
		fs.writeFileSync(
			path.join(root, "src", "Lib", "a.nm"),
			"pub func lib_twice = (int x, out int) => x * 2\n",
		);
		fs.writeFileSync(
			path.join(root, "test", "lib.test.nm"),
			'import System\nimport System::Test\nimport Lib\npub func test_twice = (ref Tester t) {\n\tt.expect(Lib::lib_twice(2) == 4, "twice")\n}\n',
		);

		const input = join(path.join(root, "test", "lib.test.nm"), undefined, { for_test: true });
		expect(input).toContain("pub func lib_twice");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("importing a child namespace loads its parent's own files", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-parent-ns-"));
	try {
		fs.mkdirSync(path.join(root, "src", "Core", "Neon"), { recursive: true });
		fs.mkdirSync(path.join(root, "src", "Core", "Other"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\nimport Core::Neon\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);
		fs.writeFileSync(path.join(root, "src", "Core", "base.nm"), "pub func core_base = () {}\n");
		fs.writeFileSync(
			path.join(root, "src", "Core", "Neon", "a.nm"),
			"import Core\npub func neon_a = () {}\n",
		);
		fs.writeFileSync(path.join(root, "src", "Core", "Other", "b.nm"), "pub func other_b = () {}\n");

		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input).toContain("pub func neon_a");
		expect(input).toContain("pub func core_base");
		// Only the ancestors' own files: a sibling namespace stays out.
		expect(input).not.toContain("pub func other_b");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join for a regular program does not strip main", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-prog-"));
	try {
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\npub func add = (int a, int b, out int) => a + b\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);
		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input).toContain("func main");
		expect(input).toContain("pub func add");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join for a test file ignores stray .nm files in the parent dir", () => {
	// Test compiles frequently run from scratch dirs under the OS temp root;
	// stray `.nm` files left in that parent must not join the compile (the
	// entry declares no `func main`, so the program-skip can't filter them).
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-parent-"));
	try {
		fs.writeFileSync(
			path.join(root, "scratch.nm"),
			'pub func main = (Init init) {\n\tConsole.write_line("stray")\n}\n',
		);
		fs.writeFileSync(path.join(root, "helper.nm"), "pub func stray_helper = () {}\n");
		fs.mkdirSync(path.join(root, "run"));
		fs.writeFileSync(
			path.join(root, "run", "app.test.nm"),
			'import System\nimport System::Test\npub func test_noop = (ref Tester t) {\n\tt.expect(true, "ok")\n}\n',
		);

		const input = join(path.join(root, "run", "app.test.nm"), undefined, { for_test: true });
		expect(input).not.toContain("stray_helper");
		expect(input).not.toContain("scratch.nm");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join for a program skips main-bearing parent files but keeps the rest", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-parprog-"));
	try {
		fs.writeFileSync(
			path.join(root, "other.nm"),
			'pub func main = (Init init) {\n\tConsole.write_line("other")\n}\n',
		);
		fs.writeFileSync(path.join(root, "util.nm"), "pub func parent_util = () {}\n");
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);

		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input).toContain("pub func parent_util");
		expect(input.split("pub func main").length - 1).toBe(1);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join stops at a project root: the folder above package.jsonc is outside", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-projroot-"));
	try {
		fs.writeFileSync(path.join(root, "stray.nm"), "pub func stray_helper = () {}\n");
		fs.mkdirSync(path.join(root, "app"));
		fs.writeFileSync(path.join(root, "app", "package.jsonc"), '{ "name": "App" }\n');
		fs.writeFileSync(
			path.join(root, "app", "main.nm"),
			'import System\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);

		const input = join(path.join(root, "app", "main.nm"), undefined);
		expect(input).toContain('Console.write_line("hi")');
		expect(input).not.toContain("stray_helper");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join keeps a sibling whose strings or comments mention func main", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-strmain-"));
	try {
		fs.writeFileSync(
			path.join(root, "prompt.nm"),
			'// pub func main\nfunc s = (out string) => "use pub func main = (Init init) here"\n',
		);
		fs.writeFileSync(path.join(root, "other.nm"), "pub func main = (Init init) {}\n");
		fs.writeFileSync(
			path.join(root, "main.nm"),
			"import System\npub func main = () {\n\tConsole.write_line(s())\n}\n",
		);

		const input = join(path.join(root, "main.nm"), undefined);
		expect(input).toContain("func s = (out string)");
		expect(input).not.toContain("(Init init) {}");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------------------
// join: namespace (directory) imports + spaced `::` segments
// ---------------------------------------------------------------------------

function write_namespace_fixture(root: string): void {
	fs.mkdirSync(path.join(root, "src", "Types"), { recursive: true });
	fs.writeFileSync(
		path.join(root, "src", "Types", "Diff.nm"),
		"pub struct Diff {\n\tvar x = 0\n}\n",
	);
	fs.writeFileSync(
		path.join(root, "src", "Types", "Span.nm"),
		"pub struct Span {\n\tvar y = 0\n}\n",
	);
	fs.writeFileSync(path.join(root, "src", "Types", "notes.txt"), "not a module file\n");
}

test("join resolves a namespace import to every file in the directory", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-ns-"));
	try {
		write_namespace_fixture(root);
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\nimport Types\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);
		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input).toContain("pub struct Diff");
		expect(input).toContain("pub struct Span");
		expect(input).not.toContain("not a module file");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join tolerates whitespace around :: segments", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-spaced-"));
	try {
		write_namespace_fixture(root);
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\nimport Types:: Diff\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);
		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input).toContain("pub struct Diff");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join dedupes an explicit file import covered by a namespace import", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-dedupe-"));
	try {
		write_namespace_fixture(root);
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			'import System\nimport Types\nimport Types::Span\npub func main = (Init init) {\n\tConsole.write_line("hi")\n}\n',
		);
		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input.match(/pub struct Span \{/g)?.length).toBe(1);
		expect(input).toContain("pub struct Diff");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------------------
// join: import-graph cycles and self-imports
// ---------------------------------------------------------------------------

test("join terminates on a self-import and warns", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-self-"));
	try {
		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(path.join(root, "src", "main.nm"), "import main\npub func main = () {}\n");
		const warnings: string[] = [];
		const original_error = console.error;
		console.error = (...args: unknown[]) => {
			warnings.push(args.join(" "));
		};
		let input: string;
		try {
			input = join(path.join(root, "src", "main.nm"), undefined);
		} finally {
			console.error = original_error;
		}
		expect(input).toContain("pub func main");
		expect(warnings.some((w) => w.includes("imports itself"))).toBe(true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join warns on a file importing its own namespace folder", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-own-ns-"));
	try {
		fs.mkdirSync(path.join(root, "src", "utils"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			"import System\nimport utils\npub func main = () {}\n",
		);
		fs.writeFileSync(path.join(root, "src", "utils", "a.nm"), "import utils\npub func a = () {}\n");
		const warnings: string[] = [];
		const original_error = console.error;
		console.error = (...args: unknown[]) => {
			warnings.push(args.join(" "));
		};
		let input: string;
		try {
			input = join(path.join(root, "src", "main.nm"), undefined);
		} finally {
			console.error = original_error;
		}
		expect(input).toContain("pub func a");
		expect(warnings.some((w) => w.includes("a.nm imports its own namespace"))).toBe(true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join terminates on mutual imports and includes each file once", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-mutual-"));
	try {
		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			"import System\nimport utils::a\npub func main = () {}\n",
		);
		fs.mkdirSync(path.join(root, "src", "utils"));
		fs.writeFileSync(
			path.join(root, "src", "utils", "a.nm"),
			"import utils::b\npub func a = () {}\n",
		);
		fs.writeFileSync(
			path.join(root, "src", "utils", "b.nm"),
			"import utils::a\npub func b = () {}\n",
		);
		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input).toContain("pub func a");
		expect(input).toContain("pub func b");
		expect(input.split("pub func b").length - 1).toBe(1);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join includes a diamond dependency exactly once", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-diamond-"));
	try {
		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			"import System\nimport shared\nimport left\npub func main = () {}\n",
		);
		fs.writeFileSync(path.join(root, "src", "shared.nm"), "pub func shared = () {}\n");
		fs.writeFileSync(path.join(root, "src", "left.nm"), "import shared\npub func left = () {}\n");
		const input = join(path.join(root, "src", "main.nm"), undefined);
		expect(input.split("pub func shared").length - 1).toBe(1);
		expect(input).toContain("pub func left");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("join reports an unresolvable import instead of a raw ENOENT", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nomen-join-missing-"));
	try {
		fs.mkdirSync(path.join(root, "src"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "src", "main.nm"),
			"import System\nimport nope\npub func main = () {}\n",
		);
		expect(() => join(path.join(root, "src", "main.nm"), undefined)).toThrowError(
			/does not resolve/,
		);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
