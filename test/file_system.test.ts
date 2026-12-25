import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

// `System::IO` beyond open/read/write: Path, FileInfo, copies, appends and
// directory trees. Each test works in its own folder under /tmp, named after
// its process, and removes it at the end.
const batch = output_batch("file_system");

/** `body` with `dir`, an empty folder of its own, and `show` / `show_dir`. */
function in_temp_dir(body: string): string {
	return `
import System
import System::IO

func show = (Result<bool, FileError> r, out string) {
	return match r {
		case .ok(done) -> "\\{done}"
		case .fail(e) -> match e {
			case .not_found -> "not_found"
			case .access_denied -> "access_denied"
			case .already_exists -> "already_exists"
			case .not_open -> "not_open"
			case .other -> "other"
		}
	}
}

func show_dir = (Result<bool, DirectoryError> r, out string) {
	return match r {
		case .ok(done) -> "\\{done}"
		case .fail(e) -> match e {
			case .not_found -> "not_found"
			case .access_denied -> "access_denied"
			case .already_exists -> "already_exists"
			case .not_empty -> "not_empty"
			case .other -> "other"
		}
	}
}

func text_of = (string path, out string) {
	return match File.read_all(path) {
		case .ok(text) -> text
		case .fail(e) -> "unreadable"
	}
}

func run = (string dir) {
${body}
}

pub func main = () {
	const dir = "/tmp/nomen_fs_\\{Process.id()}"
	var _ = Directory.create(dir)
	run(dir)
	var _ = Process.shell("chmod -R u+rwx \\{dir}; rm -rf \\{dir}")
}
`;
}

describe("Path", () => {
	const raw = (body: string) => `
import System
import System::IO

pub func main = () {
${body}
}
`;
	const lines = (calls: string[]) =>
		raw(calls.map((c) => `\tConsole.write_line("[" + ${c} + "]")`).join("\n"));

	batch.test(
		"join puts one slash between its parts",
		lines([
			`Path.join("a", "b")`,
			`Path.join("a/", "b")`,
			`Path.join("a", "/b/")`,
			`Path.join("/", "b")`,
			`Path.join("", "b")`,
			`Path.join("a", "")`,
			`Path.join("", "/b")`,
			`Path.join("a", "../b")`,
			`Path.join("a", "/")`,
		]),
		"path_join",
		"[a/b]\n[a/b]\n[a/b/]\n[/b]\n[b]\n[a]\n[/b]\n[a/../b]\n[a]\n",
		{ raw: true, js: true },
	);

	const PARTS: [path: string, parent: string, name: string, stem: string, extension: string][] = [
		["src/lib/main.nm", "src/lib", "main.nm", "main", ".nm"],
		["a/b.tar.gz", "a", "b.tar.gz", "b.tar", ".gz"],
		["main.nm", ".", "main.nm", "main", ".nm"],
		["/etc", "/", "etc", "etc", ""],
		["/", "/", "", "", ""],
		["//", "/", "", "", ""],
		["", ".", "", "", ""],
		["src/lib/", "src", "lib", "lib", ""],
		["a//b", "a", "b", "b", ""],
		["//b", "/", "b", "b", ""],
		["x/.gitignore", "x", ".gitignore", ".gitignore", ""],
		["x/.config.json", "x", ".config.json", ".config", ".json"],
		["a.b/c", "a.b", "c", "c", ""],
		["..", ".", "..", "..", ""],
		["a/..", "a", "..", "..", ""],
		["end.", ".", "end.", "end", "."],
	];
	batch.test(
		"parent, file_name, stem and extension",
		raw(
			`	for path of [${PARTS.map((p) => JSON.stringify(p[0])).join(", ")}] {
		Console.write_line("\\{Path.parent(path)}|\\{Path.file_name(path)}|\\{Path.stem(path)}|\\{Path.extension(path)}")
	}`,
		),
		"path_parts",
		PARTS.map((p) => `${p.slice(1).join("|")}\n`).join(""),
		{ raw: true, js: true },
	);

	const NORMAL: [string, string][] = [
		["", "."],
		[".", "."],
		["./a", "a"],
		["a/./b//../c/", "a/c"],
		["a/..", "."],
		["a/../..", ".."],
		["../x/../..", "../.."],
		["../../a", "../../a"],
		["/", "/"],
		["//a//", "/a"],
		["/../etc", "/etc"],
		["/a/b/../..", "/"],
		["a..b/..c", "a..b/..c"],
		["a../..", "."],
	];
	batch.test(
		"normalize, and is_absolute",
		raw(
			`	for path of [${NORMAL.map((p) => JSON.stringify(p[0])).join(", ")}] {
		Console.write_line(Path.normalize(path))
	}
	Console.write_line("\\{Path.is_absolute("/a")} \\{Path.is_absolute("a/b")} \\{Path.is_absolute("")}")`,
		),
		"path_normalize",
		NORMAL.map((p) => `${p[1]}\n`).join("") + "true false false\n",
		{ raw: true, js: true },
	);
});

describe("File", () => {
	batch.test(
		"info gives the size, time, kind and mode; link_info looks at the link",
		in_temp_dir(`
	const path = Path.join(dir, "f.txt")
	const link = Path.join(dir, "link")
	const before = Time.now_ms()
	var _ = File.write_all(path, "hello")
	var _ = File.set_mode(path, 0o640)
	var _ = Process.shell("ln -s f.txt \\{link}")
	for p of [path.copy(), link.copy(), dir.copy()] {
		match File.info(p) {
			case .ok(info) {
				// Within a minute: file systems keep coarser times than the clock.
				const recent = info.modified_ms + 60000 > before && info.modified_ms < before + 60000
				Console.write_line("\\{info.is_file()} \\{info.is_directory()} \\{info.is_symlink()} \\{recent}")
				if info.is_file() {
					Console.write_line("\\{info.size} \\{info.mode == 0o640}")
				}
			}
			case .fail(e) -> Console.write_line("failed")
		}
	}
	match File.link_info(link) {
		case .ok(info) -> Console.write_line("\\{info.is_file()} \\{info.is_symlink()} \\{info.size}")
		case .fail(e) -> Console.write_line("failed")
	}
	var _ = Process.shell("touch -t 200109090146.40 \\{path}; ln -s gone \\{dir}/dangling")
	match File.info(path) {
		// 2001-09-09, give or take the time zone.
		case .ok(info) -> Console.write_line("\\{info.modified_ms / 100000000} \\{info.modified_ms % 1000}")
		case .fail(e) -> Console.write_line("failed")
	}
	match File.info(Path.join(dir, "dangling")) {
		case .ok(info) -> Console.write_line("found")
		case .fail(e) -> Console.write_line("\\{e == .not_found}")
	}
	Console.write_line("\\{File.exists(link)} \\{File.exists(Path.join(dir, "dangling"))}")
`),
		"file_info",
		"true false false true\n5 true\ntrue false false true\n5 true\nfalse true false true\nfalse true 5\n9999 0\ntrue\ntrue false\n",
		{ raw: true },
	);

	batch.test(
		"copy keeps the contents and mode, and replaces the target",
		in_temp_dir(`
	const from = Path.join(dir, "from")
	const to = Path.join(dir, "to")
	// More than one 64 KiB chunk, with NUL bytes.
	const text = "0123456789abcde\\0" * 10000
	var _ = File.write_all(from, text)
	var _ = File.set_mode(from, 0o500)
	var _ = File.write_all(to, "old" * 100000)
	Console.write_line(show(File.copy(from, to)))
	const copied = text_of(to)
	Console.write_line("\\{copied.length} \\{copied == text}")
	match File.info(to) {
		case .ok(info) -> Console.write_line("\\{info.mode == 0o500}")
		case .fail(e) -> Console.write_line("failed")
	}
	var _ = File.write_all(Path.join(dir, "empty"), "")
	Console.write_line("\\{show(File.copy(Path.join(dir, "empty"), Path.join(dir, "empty2")))} [\\{text_of(Path.join(dir, "empty2"))}]")
`),
		"file_copy",
		"true\n160000 true\ntrue\ntrue []\n",
		{ raw: true },
	);

	batch.test(
		"copy refuses a missing file, a directory and the file itself",
		in_temp_dir(`
	const path = Path.join(dir, "f")
	var _ = File.write_all(path, "kept")
	var _ = Process.shell("ln -s f \\{dir}/link; ln \\{path} \\{dir}/hard")
	Console.write_line(show(File.copy(Path.join(dir, "gone"), Path.join(dir, "new"))))
	Console.write_line(show(File.copy(dir, Path.join(dir, "new"))))
	Console.write_line(show(File.copy(path, Path.join(dir, "no/new"))))
	Console.write_line("\\{File.exists(Path.join(dir, "new"))}")
	for same of [path.copy(), Path.join(dir, "link"), Path.join(dir, "hard")] {
		Console.write_line("\\{show(File.copy(path, same))} \\{text_of(path)}")
	}
`),
		"file_copy_refuses",
		"not_found\nother\nnot_found\nfalse\nother kept\nother kept\nother kept\n",
		{ raw: true },
	);

	batch.test(
		"append_all adds to the end, creating the file first",
		in_temp_dir(`
	const path = Path.join(dir, "log")
	Console.write_line(show(File.append_all(path, "one\\n")))
	Console.write_line(show(File.append_all(path, "two\\n")))
	Console.write(text_of(path))
	Console.write_line(show(File.append_all(dir, "x")))
`),
		"file_append",
		"true\ntrue\none\ntwo\nother\n",
		{ raw: true },
	);

	batch.test(
		"read_all reads on from the current position",
		in_temp_dir(`
	const path = Path.join(dir, "f")
	var _ = File.write_all(path, "first\\nsecond\\nthird")
	var f = File()
	var _ = f.open(path, "r")
	match f.read_line() {
		case .ok(line) -> Console.write_line(line)
		case .fail(e) -> Console.write_line("failed")
	}
	match f.read_all() {
		case .ok(rest) -> Console.write_line("\\{rest} \\{f.eof}")
		case .fail(e) -> Console.write_line("failed")
	}
	match f.read_all() {
		case .ok(rest) -> Console.write_line("[\\{rest}]")
		case .fail(e) -> Console.write_line("failed")
	}
`),
		"file_read_rest",
		"first\nsecond\nthird true\n[]\n",
		{ raw: true },
	);

	batch.test(
		"reads and writes that fail say so",
		in_temp_dir(`
	const path = Path.join(dir, "f")
	var _ = File.write_all(path, "text")
	match File.read_all(dir) {
		case .ok(text) -> Console.write_line("read a directory")
		case .fail(e) -> Console.write_line("\\{e == .other}")
	}
	var r = File()
	var _ = r.open(path, "r")
	Console.write_line("\\{show(r.write_all("x"))} \\{show(r.write_line("x"))} \\{show(r.write_chunk("x", 1))}")
	var w = File()
	var _ = w.open(path, "w")
	match w.read_line() {
		case .ok(line) -> Console.write_line("read it")
		case .fail(e) -> Console.write_line("failed")
	}
	// No more than there is, however much is asked for.
	Console.write_line("\\{show(w.write_chunk("abc", 100))} \\{show(w.write_chunk("abc", -1))} \\{show(w.close())}")
	Console.write_line(text_of(path))
`),
		"file_failures",
		"true\nnot_open not_open not_open\nfailed\ntrue true true\nabc\n",
		{ raw: true },
	);

	test("a method's old camelCase name suggests the new one", () => {
		const input = `
var f = File()
var _ = f.readAll()
`;
		expect(parse_with_imports(input).errors.map((e) => e.message)).toEqual([
			"Function not found: File.readAll --> use 'read_all'",
		]);
	});
});

describe("Directory", () => {
	batch.test(
		"list gives sorted names",
		in_temp_dir(`
	for name of ["b.txt", "a b.txt", "new\\nline", ".hidden", "B"] {
		var _ = File.write_all(Path.join(dir, name), "")
	}
	match Directory.list(dir) {
		case .ok(names) {
			for name of names {
				Console.write("[\\{name}]")
			}
			Console.write_line(" \\{names.length}")
		}
		case .fail(e) -> Console.write_line("failed")
	}
	match Directory.list(Path.join(dir, "B")) {
		case .ok(names) -> Console.write_line("listed a file")
		case .fail(e) -> Console.write_line("\\{e == .other}")
	}
`),
		"directory_list_sorted",
		"[.hidden][B][a b.txt][b.txt][new\nline] 5\ntrue\n",
		{ raw: true },
	);

	batch.test(
		"create_all makes the folders above",
		in_temp_dir(`
	const deep = Path.join(dir, "a/b/../c/")
	Console.write_line("\\{show_dir(Directory.create(deep))} \\{show_dir(Directory.create_all(deep))} \\{show_dir(Directory.create_all(deep))}")
	Console.write_line("\\{Directory.exists(Path.join(dir, "a/b"))} \\{Directory.exists(Path.join(dir, "a/c"))}")
	const file = Path.join(dir, "file")
	var _ = File.write_all(file, "")
	Console.write_line("\\{show_dir(Directory.create_all(file))} \\{show_dir(Directory.create_all(Path.join(file, "x/y")))}")
	Console.write_line("\\{show_dir(Directory.create_all("/"))} \\{show_dir(Directory.create_all("."))} \\{show_dir(Directory.create_all(""))}")
`),
		"directory_create_all",
		"not_found true true\ntrue true\nalready_exists other\ntrue true not_found\n",
		{ raw: true },
	);

	batch.test(
		"remove reports a directory that isn't empty",
		in_temp_dir(`
	var _ = File.write_all(Path.join(dir, "f"), "")
	Console.write_line(show_dir(Directory.remove(dir)))
`),
		"directory_not_empty",
		"not_empty\n",
		{ raw: true },
	);

	batch.test(
		"remove_all removes a tree without following symlinks",
		in_temp_dir(`
	const kept = Path.join(dir, "kept")
	const tree = Path.join(dir, "tree")
	var _ = Directory.create_all(Path.join(kept, "sub"))
	var _ = File.write_all(Path.join(kept, "sub/f"), "safe")
	var _ = Directory.create_all(Path.join(tree, "a/b/c"))
	var _ = File.write_all(Path.join(tree, "a/b/f"), "x")
	var _ = File.write_all(Path.join(tree, ".hidden"), "x")
	var _ = Process.shell("cd \\{tree} && ln -s ../kept to_dir && ln -s ../../kept/sub/f a/to_file && ln -s . a/loop && ln -s gone dangling && mkfifo pipe")
	Console.write_line("\\{show_dir(Directory.remove_all(tree))} \\{Directory.exists(tree)} \\{text_of(Path.join(kept, "sub/f"))}")
	// Nothing there is fine.
	Console.write_line(show_dir(Directory.remove_all(tree)))
	// The path itself is a symlink: only the link goes, even with a "/" after it.
	var _ = Process.shell("cd \\{dir} && ln -s kept link && ln -s kept link2")
	Console.write_line("\\{show_dir(Directory.remove_all(Path.join(dir, "link")))} \\{show_dir(Directory.remove_all(Path.join(dir, "link2/")))}")
	Console.write_line("\\{Directory.exists(Path.join(dir, "link"))} \\{Directory.exists(Path.join(dir, "link2"))} \\{text_of(Path.join(kept, "sub/f"))}")
`),
		"directory_remove_all",
		"true false safe\ntrue\ntrue true\nfalse false safe\n",
		{ raw: true },
	);

	batch.test(
		"remove_all refuses a file, and paths that name no folder",
		in_temp_dir(`
	const file = Path.join(dir, "f")
	var _ = File.write_all(file, "kept")
	for path of [file.copy(), Path.join(dir, "."), Path.join(dir, "x/.."), "".copy()] {
		Console.write_line(show_dir(Directory.remove_all(path)))
	}
	Console.write_line(text_of(file))
`),
		"directory_remove_all_refuses",
		"other\nother\nother\nother\nkept\n",
		{ raw: true },
	);

	batch.test(
		"remove_all removes what it can and reports what it couldn't",
		in_temp_dir(`
	const tree = Path.join(dir, "tree")
	var _ = Directory.create_all(Path.join(tree, "a/locked/in"))
	var _ = Directory.create_all(Path.join(tree, "a/unreadable"))
	var _ = Directory.create_all(Path.join(tree, "z"))
	var _ = File.set_mode(Path.join(tree, "a/locked"), 0o500)
	var _ = File.set_mode(Path.join(tree, "a/unreadable"), 0)
	Console.write_line(show_dir(Directory.remove_all(tree)))
	Console.write_line("\\{Directory.exists(Path.join(tree, "a/locked/in"))} \\{Directory.exists(Path.join(tree, "a/unreadable"))} \\{Directory.exists(Path.join(tree, "z"))}")
`),
		"directory_remove_all_partial",
		"access_denied\ntrue false false\n",
		{ raw: true },
	);

	batch.test(
		"walk lists the tree in order, without following symlinks",
		in_temp_dir(`
	var _ = Process.shell("cd \\{dir} && mkdir -p t/b/deep t/a t/empty && touch t/b/deep/x t/b/1 t/a/2 t/c && ln -s .. t/b/up && ln -s gone t/dangling && ln -s t link")
	for root of [Path.join(dir, "t"), Path.join(dir, "link/")] {
		match Directory.walk(root) {
			case .ok(paths) {
				for path of paths {
					Console.write(path.substring(dir.length, path.length) + " ")
				}
				Console.write_line("\\{paths.length}")
			}
			case .fail(e) -> Console.write_line("failed")
		}
	}
	var _ = File.set_mode(Path.join(dir, "t/b"), 0)
	for root of [Path.join(dir, "t"), Path.join(dir, "gone")] {
		match Directory.walk(root) {
			case .ok(paths) -> Console.write_line("walked")
			case .fail(e) -> Console.write_line("\\{e == .access_denied} \\{e == .not_found}")
		}
	}
`),
		"directory_walk",
		"/t/a /t/a/2 /t/b /t/b/1 /t/b/deep /t/b/deep/x /t/b/up /t/c /t/dangling /t/empty 10\n" +
			"/link/a /link/a/2 /link/b /link/b/1 /link/b/deep /link/b/deep/x /link/b/up /link/c /link/dangling /link/empty 10\n" +
			"true false\nfalse true\n",
		{ raw: true },
	);
});
