import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("uuid");

describe("Uuid", () => {
	batch.test(
		"make, read, write and compare",
		`import System

pub func main = () {
	const a = Uuid.v4()
	const b = Uuid.v7()
	const text = "\\{a}"
	Console.write_line("\\{text.length} \\{a.version()} \\{b.version()} \\{text.char_code_at_or(14, 0) - 48}")
	const back = Uuid.parse_or_null(text) ?? Uuid()
	Console.write_line("\\{back == a} \\{back == b} \\{Uuid()} \\{Uuid().is_nil()} \\{a.is_nil()}")
	const known = Uuid.parse_or_null("F81D4FAE-7dec-11d0-a765-00a0c91e6bf6") ?? Uuid()
	Console.write_line("\\{known} \\{known.version()} \\{known.hash() == known.hash()}")
	const bytes = known.to_bytes()
	Console.write_line("\\{bytes.length} \\{Uuid.from_bytes_or_null(bytes) ?? Uuid()} \\{Uuid.from_bytes_or_null("x") == null}")
	for bad of ["", "f81d4fae7dec11d0a76500a0c91e6bf6", "f81d4fae-7dec-11d0-a765-00a0c91e6bfg", "f81d4fae-7dec-11d0-a765-00a0c91e6bf67", "f81d4fae-7dec-11d0-a76500-a0c91e6bf6"] {
		Console.write("\\{Uuid.parse_or_null(bad) == null} ")
	}
	Console.write_line("")
	const first = Uuid.v7()
	Time.sleep(Duration.milliseconds(2))
	const second = Uuid.v7()
	Console.write_line("\\{first < second} \\{second < first} \\{known > Uuid()}")
	var seen = Set<Uuid>()
	for _ of 0..100 {
		seen.add(Uuid.v4())
	}
	seen.add(known)
	seen.add(Uuid.parse_or_null("\\{known}") ?? Uuid())
	Console.write_line("\\{seen.length} \\{seen.has(known)}")
}
`,
		"uuid",
		`36 4 7 4
true false 00000000-0000-0000-0000-000000000000 true false
f81d4fae-7dec-11d0-a765-00a0c91e6bf6 1 true
16 f81d4fae-7dec-11d0-a765-00a0c91e6bf6 true
true true true true true 
true false true
101 true
`,
		{ raw: true, js: true },
	);
});
