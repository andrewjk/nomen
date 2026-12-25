import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("compression");

describe("Gzip, Zlib and Deflate", () => {
	batch.test(
		"round trips, limits, damage and truncation",
		`import System
import System::IO
import System::Text

func reason = (Result<string, CompressionError> r, mv out string) {
	match r {
		case .ok(text) {
			return "ok \\{text.length}"
		}
		case .fail(e) {
			return match e {
				case .invalid -> "invalid"
				case .truncated -> "truncated"
				case .bad_checksum -> "bad_checksum"
				case .too_large -> "too_large"
			}
		}
	}
}
pub func main = () {
	const text = "the cat sat on the mat, and the cat sat. ".repeat(50)
	const g = Gzip.compress(text)
	const z = Zlib.compress(text)
	const d = Deflate.compress(text)
	Console.write_line("\\{text.length} \\{g.length} \\{z.length} \\{d.length}")
	Console.write_line("\\{(Gzip.decompress(g) !! "") == text} \\{(Zlib.decompress(z) !! "") == text} \\{(Deflate.decompress(d) !! "") == text}")
	Console.write_line("\\{Hex.encode(Gzip.compress(""))} \\{Hex.encode(Zlib.compress("abc"))}")
	Console.write_line("\\{reason(Gzip.decompress(g, limit = 2050))} \\{reason(Gzip.decompress(g, limit = 2049))} \\{reason(Gzip.decompress(g + g, limit = 2050))} \\{reason(Gzip.decompress(g + g))} \\{reason(Gzip.decompress(g + Gzip.compress(""), limit = 2050))}")
	Console.write_line("\\{reason(Gzip.decompress(""))} \\{reason(Gzip.decompress("hello"))} \\{reason(Gzip.decompress(g + "x"))} \\{reason(Zlib.decompress(z + "x"))} \\{reason(Deflate.decompress(d + "x"))} \\{reason(Zlib.decompress("xx"))}")
	var truncated = true
	for i of 0..g.length {
		if reason(Gzip.decompress(g.substring(0, i))) != "truncated" {
			truncated = false
		}
	}
	// Every changed byte is caught, bar the header's time, flags and system.
	var missed = 0
	for i of 10..g.length {
		const bad = g.substring(0, i) + ((g.char_code_at_or(i, 0) ^ 16) as char).to_string() + g.substring(i + 1, g.length)
		match Gzip.decompress(bad) {
			case .ok(_) {
				missed += 1
			}
			case .fail(_) {
			}
		}
	}
	Console.write_line("\\{truncated} \\{missed}")
}
`,
		"compression_formats",
		`2050 66 54 48
true true true
1f8b08000000000000ff03000000000000000000 789c4b4c4a0600024d0127
ok 2050 too_large too_large ok 4100 ok 2050
truncated invalid invalid invalid invalid invalid
true 1
`,
		{ raw: true, js: true },
	);

	batch.test(
		"reads what zlib writes",
		`import System
import System::IO
import System::Text

func reason = (Result<string, CompressionError> r, mv out string) {
	match r {
		case .ok(text) {
			return "ok \\{text.length}"
		}
		case .fail(e) {
			return match e {
				case .invalid -> "invalid"
				case .truncated -> "truncated"
				case .bad_checksum -> "bad_checksum"
				case .too_large -> "too_large"
			}
		}
	}
}
pub func main = () {
	// Written by zlib: stored, fixed and dynamic blocks, and a gzip file with a name.
	Console.write_line(Deflate.decompress(Hex.decode("012600d9ff68656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2c2073746f726564206f72206e6f74") !! "") !! "?")
	Console.write_line(Deflate.decompress(Hex.decode("cb48cdc9c957c8402775148a4bf28b525314f28b14f2f24b00") !! "") !! "?")
	const letters = "aruutitsussd uotse  ruuelsiluortneeedhe do lehousshonodousie hdtadlitlnllh hdoiirsh resolu  danhludlntsdhtuah nsleseilrrr daahoeuohho hnrnsidhrle ulhuahuho esnrhoh sn nehhrurnsreuodahratuhuiedtteseuuioituranitaaihadidlislnsstei n uoitilhor eoe aelaslhd hodulhsohde drundd eliaoeittiila riaeherorsaulrhe ontord rostd ihsenr ieaonuruan oidt hndhsuhotletaaahoiunrhinnntiorulsarhutne t uaantrru trhortini"
	const packed = Hex.decode("78da0d90c909004008035bb13561850444c1a3fff5e71135a3d6ee707abb9f6c4e9bc895cc9bbe591366f660f252dc90274346be0b688237fa9ce3e18ecb92ac869475fa8a3c0df83e8fe987598544bbb5d1abeaba8ab44d200551d17c283759c749f7aad6514848878401b527aa9b788ad2592cedcddcc25d26674b83a34ae8e3d96a8fee314a1c18878e2cb13451736dc713e4bb6b9d7807581bef8939358d33a4ab14d56095d5ba5ef7868cc97a52d9f384688b129a666cad8624df1ccc439fff713b3707c93d0e46c4306bbdb5b0f7581959d598aa9539d01a063f6f299f09") !! ""
	Console.write_line("\\{(Zlib.decompress(packed) !! "") == letters}")
	const named = Hex.decode("1f8b08080100000002ff6e6f7465732e74787400cb4bcc4d4d5148cc4b51c8cd2f4a0500350961b70e000000") !! ""
	Console.write_line(Gzip.decompress(named) !! "?")
	const bad = packed.substring(0, packed.length - 1) + "x"
	Console.write_line("\\{reason(Zlib.decompress(bad))} \\{reason(Deflate.decompress(packed))}")
}
`,
		"compression_reads_zlib",
		`hello hello hello hello, stored or not
hello hello hello hello, stored or not
true
named and more
bad_checksum invalid
`,
		{ raw: true, js: true },
	);

	batch.test(
		"reads back what it writes, whatever the data",
		`import System
import System::IO
import System::Text

func reason = (Result<string, CompressionError> r, mv out string) {
	match r {
		case .ok(text) {
			return "ok \\{text.length}"
		}
		case .fail(e) {
			return match e {
				case .invalid -> "invalid"
				case .truncated -> "truncated"
				case .bad_checksum -> "bad_checksum"
				case .too_large -> "too_large"
			}
		}
	}
}
func same = (string data, out bool) => (Deflate.decompress(Deflate.compress(data)) !! "?") == data

pub func main = () {
	// Every byte, one byte, a long run, noise that doesn't shrink, and text with matches
	// further back than the 32 KB window.
	var bytes = StringBuilder()
	for i of 0..256 {
		bytes.append_char(i as char)
	}
	const all = bytes.to_string()
	var random = Random(7)
	var noise = StringBuilder()
	for _ of 0..40000 {
		noise.append_char(random.below(256) as char)
	}
	const rough = noise.to_string()
	Console.write_line("\\{same("")} \\{same("a")} \\{same(all)} \\{same("z".repeat(70000))} \\{same(rough)} \\{same(rough + "tail" + rough)}")
	Console.write_line("\\{Deflate.compress("z".repeat(70000)).length < 200} \\{Deflate.compress(rough).length < 40100}")
}
`,
		"compression_round_trips",
		`true true true true true true
true true
`,
		{ raw: true, js: true },
	);
});
