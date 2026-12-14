import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("base64");

// System::Text::Base64 and Hex against RFC 4648 (sections 4, 5, 8 and the
// section 10 test vectors), run on aarch64, C and JS.

const HELPERS = `
func show = (view string text) {
	match Base64.decode(text) {
		case .ok(b) -> Console.write_line("ok \\{b}")
		case .fail(e) {
			match e {
				case .invalid_length -> Console.write_line("invalid_length")
				case .invalid_character(p) -> Console.write_line("invalid_character \\{p}")
				case .invalid_padding -> Console.write_line("invalid_padding")
			}
		}
	}
}

func show_url = (view string text) {
	match Base64.decode_url(text) {
		case .ok(b) -> Console.write_line("ok \\{Hex.encode(b)}")
		case .fail(e) {
			match e {
				case .invalid_length -> Console.write_line("invalid_length")
				case .invalid_character(p) -> Console.write_line("invalid_character \\{p}")
				case .invalid_padding -> Console.write_line("invalid_padding")
			}
		}
	}
}

func show_hex = (view string text) {
	match Hex.decode(text) {
		case .ok(b) -> Console.write_line("ok \\{b}")
		case .fail(e) {
			match e {
				case .invalid_length -> Console.write_line("invalid_length")
				case .invalid_character(p) -> Console.write_line("invalid_character \\{p}")
			}
		}
	}
}
`;

function run(title: string, name: string, body: string, expected: string): void {
	const input = `
import System
import System::Text
${HELPERS}
pub func main = () {
${body}
}
`;
	batch.test(title, input, name, expected, { raw: true, js: true });
}

const RFC_INPUTS = ["", "f", "fo", "foo", "foob", "fooba", "foobar"];
const RFC_BASE64 = ["", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "Zm9vYmE=", "Zm9vYmFy"];

describe("Base64 encode", () => {
	run(
		"RFC 4648 section 10 vectors, padded",
		"base64_encode_rfc",
		RFC_INPUTS.map((s) => `Console.write_line("[" + Base64.encode("${s}") + "]")`).join("\n"),
		RFC_BASE64.map((s) => `[${s}]\n`).join(""),
	);

	run(
		"URL-safe alphabet omits padding",
		"base64_encode_url",
		`
${RFC_INPUTS.map((s) => `Console.write_line("[" + Base64.encode_url("${s}") + "]")`).join("\n")}
Console.write_line(Base64.encode("\\xFB\\xFF") + " " + Base64.encode_url("\\xFB\\xFF"))
Console.write_line(Base64.encode("\\xFB\\xEF\\xBE") + " " + Base64.encode_url("\\xFB\\xEF\\xBE"))
`,
		RFC_BASE64.map((s) => `[${s.replace(/=/g, "")}]\n`).join("") + "+/8= -_8\n++++ ----\n",
	);

	// Bytes 0-255: decoded results hold NUL bytes, which must survive the
	// copy into the Result on every backend.
	{
		const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
		run(
			"every byte value round-trips through both alphabets",
			"base64_all_bytes",
			`
var sb = StringBuilder()
for i of 0 .. 256 {
	sb.append_char(i as char)
}
const data = sb.to_string()
Console.write_line(Base64.encode("\\x00\\x00\\x00\\x00"))
show_url("AAEC")
const std = Base64.encode(data)
const url = Base64.encode_url(data)
Console.write_line(std)
Console.write_line(url)
match Base64.decode(std) {
	case .ok(b) -> Console.write_line("\\{b == data}")
	case .fail(e) -> Console.write_line("fail")
}
match Base64.decode_url(url) {
	case .ok(b) -> Console.write_line("\\{b == data}")
	case .fail(e) -> Console.write_line("fail")
}
`,
			`AAAAAA==\nok 000102\n${bytes.toString("base64")}\n${bytes.toString("base64url")}\ntrue\ntrue\n`,
		);
	}
});

describe("Base64 decode", () => {
	run(
		"RFC 4648 section 10 vectors",
		"base64_decode_rfc",
		RFC_BASE64.map((s) => `show("${s}")`).join("\n"),
		RFC_INPUTS.map((s) => `ok ${s}\n`).join(""),
	);

	run(
		"URL-safe decode accepts padded and unpadded input",
		"base64_decode_url",
		`
show_url("Zg")
show_url("Zg==")
show_url("Zm8")
show_url("Zm8=")
show_url("-_8")
show_url("-_8=")
show_url("----")
`,
		"ok 66\nok 66\nok 666f\nok 666f\nok fbff\nok fbff\nok fbefbe\n",
	);

	run(
		"invalid input reports the error",
		"base64_decode_errors",
		`
show("Zg")
show("Zg=")
show("Zm9vY")
show("Zm9v!A==")
show("Zm9v\\nYmE")
show("-_8=")
show("Zg=a")
show("Z===")
show("====")
show("Zh==")
show("Zm9=")
show_url("Z")
show_url("Zg=")
show_url("+/8")
show_url("Zh")
`,
		"invalid_length\n" +
			"invalid_length\n" +
			"invalid_length\n" +
			"invalid_character 4\n" +
			"invalid_character 4\n" +
			"invalid_character 0\n" +
			"invalid_padding\n" +
			"invalid_padding\n" +
			"invalid_padding\n" +
			"invalid_padding\n" +
			"invalid_padding\n" +
			"invalid_length\n" +
			"invalid_padding\n" +
			"invalid_character 0\n" +
			"invalid_padding\n",
	);
});

describe("Hex", () => {
	run(
		"RFC 4648 base16 vectors, lowercase out, either case in",
		"hex_rfc",
		`
${RFC_INPUTS.map((s) => `Console.write_line("[" + Hex.encode("${s}") + "]")`).join("\n")}
Console.write_line(Hex.encode("\\x00\\x7F\\x80\\xFF"))
show_hex("666F6F626172")
match Hex.decode("00ff0001") {
	case .ok(b) -> Console.write_line("\\{b.length} \\{Hex.encode(b)}")
	case .fail(e) -> Console.write_line("fail")
}
show_hex("666f6F626172")
show_hex("")
show_hex("666")
show_hex("6g")
show_hex("x6")
`,
		"[]\n[66]\n[666f]\n[666f6f]\n[666f6f62]\n[666f6f6261]\n[666f6f626172]\n" +
			"007f80ff\n" +
			"ok foobar\n4 00ff0001\nok foobar\nok \ninvalid_length\ninvalid_character 1\ninvalid_character 0\n",
	);
});
