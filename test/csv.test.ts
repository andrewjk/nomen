import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("csv");

describe("Csv", () => {
	batch.test(
		"quotes, line endings, separators, errors, and back to text",
		`import System
import System::Text

func show = (string text, char separator = ',') {
	match Csv.parse(text, separator) {
		case .ok(rows) {
			for row of rows {
				Console.write("(")
				for f of row {
					const g = f.replace_all("\\n", "~")
					Console.write("[\\{g.replace_all("\\r", "^")}]")
				}
				Console.write(")")
			}
			const again = Csv.parse(Csv.to_text(rows, separator), separator) !! List<List<string>>()
			var same = again.length == rows.length
			for i of 0..rows.length {
				if Csv.to_line(rows.at(i)) != Csv.to_line(again.at_or_panic(i)) {
					same = false
				}
			}
			Console.write_line(" \\{rows.length} \\{same}")
		}
		case .fail(e) {
			match e {
				case .unclosed_quote(line) -> Console.write_line("unclosed \\{line}")
				case .unexpected_quote(line) -> Console.write_line("unexpected \\{line}")
			}
		}
	}
}
pub func main = () {
	show("name,note\\nann,\\"tea, cake\\"\\n")
	show("a,b\\r\\nc,d")
	show("a\\rb\\r")
	show("")
	show("\\n\\n")
	show("a,,\\n,\\n,b")
	show("a,")
	show("\\"\\"\\n\\"a\\"\\"b\\"\\n\\"\\"\\"\\"")
	show("\\"x\\ny\\",\\"p\\r\\nq\\"\\nz")
	show(" a , \\"b\\"")
	show("\\"a\\" ,b")
	show("a\\n\\"b\\nc\\n")
	show("\\"a\\nb\\"\\nc\\"d")
	show("a\\tb,c", '\\t')
	show(Utf8.encode(65279) + "a,ü")
	var row = List<string>()
	for f of ["", "a b", "c,d", "e\\"f", "g\\nh"] {
		row.push(f.copy())
	}
	Console.write_line(Csv.to_line(row))
}
`,
		"csv",
		`([name][note])([ann][tea, cake]) 2 true
([a][b])([c][d]) 2 true
([a])([b]) 2 true
 0 true
 0 true
([a][][])([][])([][b]) 3 true
([a][]) 1 true
([])([a"b])(["]) 3 true
([x~y][p^~q])([z]) 2 true
unexpected 1
unexpected 1
unclosed 2
unexpected 3
([a][b,c]) 1 true
([a][ü]) 1 true
,a b,"c,d","e""f","g
h"
`,
		{ raw: true, js: true },
	);
});
