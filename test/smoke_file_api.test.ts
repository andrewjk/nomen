import { output_batch } from "./output_batch";

const batch = output_batch("smoke_file_api");

batch.test(
	"File open/read/write round-trip via Results",
	`
var File w = File()
match w.open("smoke.txt", "w") {
	case .ok(did) {
		var _ = w.write_line("hello")
		var _ = w.write_line("world")
		var _ = w.close()
	}
	case .fail(e) {
		Console.write("open failed")
	}
}

var File r = File()
match r.open("smoke.txt", "r") {
	case .ok(did) {
		match r.read_line() {
			case .ok(a) {
				match r.read_line() {
					case .ok(b) {
						Console.write("\\{a}|\\{b}")
					}
					case .fail(e) {
						Console.write("read failed")
					}
				}
			}
			case .fail(e) {
				Console.write("read failed")
			}
		}
	}
	case .fail(e) {
		Console.write("open failed")
	}
}
`,
	"smoke_file_api",
	"hello|world",
);

batch.test(
	"File.open on missing path returns not_found; later ops report not_open",
	`
var File f = File()
match f.open("no_such_smoke.txt", "r") {
	case .ok(did) {
		Console.write("opened?!")
	}
	case .fail(e) {
		match e {
			case .not_found -> Console.write("not_found")
			case .access_denied -> Console.write("access_denied")
			case .already_exists -> Console.write("already_exists")
			case .not_open -> Console.write("not_open")
			case .other -> Console.write("other")
		}
	}
}
match f.read_all() {
	case .ok(text) {
		Console.write("read?!")
	}
	case .fail(e) {
		match e {
			case .not_open -> Console.write("not_open")
			case .not_found -> Console.write("not_found")
			case .access_denied -> Console.write("access_denied")
			case .already_exists -> Console.write("already_exists")
			case .other -> Console.write("other")
		}
	}
}
`,
	"smoke_file_error",
	"not_foundnot_open",
);

batch.test(
	"File static helpers via Results",
	`
var _ = File.write_all("smoke_static.txt", "static io")
match File.read_all("smoke_static.txt") {
	case .ok(body) {
		Console.write(body)
	}
	case .fail(e) {
		Console.write("read_all failed")
	}
}
if File.exists("smoke_static.txt") {
	match File.delete("smoke_static.txt") {
		case .ok(did) {
			if File.exists("smoke_static.txt") {
				Console.write("still here")
			} else {
				Console.write("gone")
			}
		}
		case .fail(e) {
			Console.write("delete failed")
		}
	}
}
`,
	"smoke_file_static",
	"static iogone",
);

batch.test(
	"Directory create/list/remove via Results",
	`
var _ = File.delete("smoke_dir/a.txt")
var _ = File.delete("smoke_dir/b.txt")
var _ = Directory.remove("smoke_dir")
match Directory.create("smoke_dir") {
	case .ok(did) {
		var _ = File.write_all("smoke_dir/a.txt", "x")
		var _ = File.write_all("smoke_dir/b.txt", "y")
		match Directory.list("smoke_dir") {
			case .ok(names) {
				Console.write(names.length.to_string())
			}
			case .fail(e) {
				Console.write("list failed")
			}
		}
		var _ = File.delete("smoke_dir/a.txt")
			var _ = File.delete("smoke_dir/b.txt")
			match Directory.remove("smoke_dir") {
				case .ok(did2) {
					Console.write("removed")
				}
			case .fail(e) {
				match e {
					case .not_empty -> Console.write("not_empty")
					case .not_found -> Console.write("not_found")
					case .access_denied -> Console.write("access_denied")
					case .already_exists -> Console.write("already_exists")
					case .other -> Console.write("other")
				}
			}
		}
	}
	case .fail(e) {
		Console.write("create failed")
	}
}
`,
	"smoke_dir_api",
	"2removed",
);
