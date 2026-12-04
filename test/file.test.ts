import { describe, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

describe("File write/read", () => {
	test("writeLine then readLine", async () => {
		const input = `
var File w = File()
match w.open("filetest_wl.txt", "w") {
	case .ok(did) {
		var _ = w.writeLine("hello")
		var _ = w.writeLine("world")
		var _ = w.close()
	}
	case .fail(e) {
		Console.write("open failed")
	}
}

var File r = File()
match r.open("filetest_wl.txt", "r") {
	case .ok(did) {
		match r.readLine() {
			case .ok(a) {
				match r.readLine() {
					case .ok(b) {
						Console.write("\\{a}|\\{b}")
					}
					case .fail(e2) {
						Console.write("read failed")
					}
				}
			}
			case .fail(e1) {
				Console.write("read failed")
			}
		}
	}
	case .fail(e0) {
		Console.write("open failed")
	}
}
`;
		await build_and_check_output(input, "file_write_read_line", "hello|world");
	});

	test("writeAll then readAll", async () => {
		const input = `
var File w = File()
match w.open("filetest_all.txt", "w") {
	case .ok(did) {
		var _ = w.writeAll("nomen file io")
		var _ = w.close()
	}
	case .fail(e) {
		Console.write("open failed")
	}
}

var File r = File()
match r.open("filetest_all.txt", "r") {
	case .ok(did) {
		match r.readAll() {
			case .ok(content) {
				Console.write(content)
			}
			case .fail(e2) {
				Console.write("read failed")
			}
		}
	}
	case .fail(e1) {
		Console.write("open failed")
	}
}
`;
		await build_and_check_output(input, "file_write_read_all", "nomen file io");
	});

	test("eof is set after readAll", async () => {
		const input = `
var File w = File()
match w.open("filetest_eof.txt", "w") {
	case .ok(did) {
		var _ = w.writeAll("x")
		var _ = w.close()
	}
	case .fail(e) {
		Console.write("open failed")
	}
}

var File r = File()
match r.open("filetest_eof.txt", "r") {
	case .ok(did) {
		match r.readAll() {
			case .ok(c) {
				if r.eof {
					Console.write("done")
				}
			}
			case .fail(e2) {
				Console.write("read failed")
			}
		}
	}
	case .fail(e1) {
		Console.write("open failed")
	}
}
`;
		await build_and_check_output(input, "file_eof", "done");
	});

	test("readChunk and writeChunk", async () => {
		const input = `
var File w = File()
match w.open("filetest_chunk.txt", "w") {
	case .ok(did) {
		var _ = w.writeChunk("abcdef", 6)
		var _ = w.close()
	}
	case .fail(e) {
		Console.write("open failed")
	}
}

var File r = File()
match r.open("filetest_chunk.txt", "r") {
	case .ok(did) {
		match r.readChunk(3) {
			case .ok(part) {
				Console.write(part)
			}
			case .fail(e2) {
				Console.write("read failed")
			}
		}
	}
	case .fail(e1) {
		Console.write("open failed")
	}
}
`;
		await build_and_check_output(input, "file_chunk", "abc");
	});
});

describe("File static helpers", () => {
	test("File.write_all and File.read_all round-trip", async () => {
		const input = `
match File.write_all("filetest_static.txt", "static io") {
	case .ok(did) {
		match File.read_all("filetest_static.txt") {
			case .ok(body) {
				Console.write(body)
			}
			case .fail(e2) {
				Console.write("read_all failed")
			}
		}
	}
	case .fail(e) {
		Console.write("write_all failed")
	}
}
`;
		await build_and_check_output(input, "file_static_read_write", "static io");
	});

	test("File.exists is true for present and false for absent", async () => {
		const input = `
var _ = File.write_all("filetest_exists.txt", "x")
if File.exists("filetest_exists.txt") {
	if File.exists("filetest_no_such_xyz.txt") {
		Console.write("both")
	} else {
		Console.write("one")
	}
} else {
	Console.write("none")
}
`;
		await build_and_check_output(input, "file_exists", "one");
	});

	test("File.delete removes the file", async () => {
		const input = `
var _ = File.write_all("filetest_delete.txt", "x")
match File.delete("filetest_delete.txt") {
	case .ok(did) {
		if File.exists("filetest_delete.txt") {
			Console.write("still here")
		} else {
			Console.write("gone")
		}
	}
	case .fail(e) {
		Console.write("delete failed")
	}
}
`;
		await build_and_check_output(input, "file_delete", "gone");
	});

	test("File.rename moves a file over another and reports a missing source", async () => {
		const input = `
var _ = File.write_all("filetest_rename_a.txt", "new")
var _ = File.write_all("filetest_rename_b.txt", "old")
match File.rename("filetest_rename_a.txt", "filetest_rename_b.txt") {
	case .ok(did) {
		match File.read_all("filetest_rename_b.txt") {
			case .ok(text) -> Console.write("\\{text} \\{File.exists("filetest_rename_a.txt")} ")
			case .fail(e) -> Console.write("read failed ")
		}
	}
	case .fail(e) {
		Console.write("rename failed ")
	}
}
match File.rename("filetest_rename_missing.txt", "filetest_rename_c.txt") {
	case .ok(did) -> Console.write("renamed?!")
	case .fail(e) {
		match e {
			case .not_found -> Console.write("not_found")
			case _ -> Console.write("other")
		}
	}
}
var _ = File.delete("filetest_rename_b.txt")
`;
		await build_and_check_output(input, "file_rename", "new false not_found");
	});

	test("File.open on a missing path reports not_found and later reads report not_open", async () => {
		const input = `
var File f = File()
match f.open("filetest_no_such_xyz.txt", "r") {
	case .ok(did) {
		Console.write("opened?!")
	}
	case .fail(e) {
		match e {
			case .not_found -> Console.write("not_found ")
			case _ -> Console.write("other ")
		}
	}
}
match f.readAll() {
	case .ok(text) {
		Console.write("read?!")
	}
	case .fail(e2) {
		match e2 {
			case .not_open -> Console.write("not_open")
			case _ -> Console.write("other")
		}
	}
}
`;
		await build_and_check_output(input, "file_open_missing", "not_found not_open");
	});

	test("File.read_all on missing file yields an error result", async () => {
		const input = `
match File.read_all("filetest_no_such_xyz.txt") {
	case .ok(body) {
		Console.write("content?!")
	}
	case .fail(e) {
		match e {
			case .not_found -> Console.write("empty")
			case _ -> Console.write("other")
		}
	}
}
`;
		await build_and_check_output(input, "file_read_all_missing", "empty");
	});
});
