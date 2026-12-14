import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("memory_use_after_free");

describe("memory UAF", () => {
	batch.test(
		"struct with destroy: inner scope assigned to outer var",
		`
mv struct Counter {
  var int count

  func #destroy = (ref self) {
    self.count = 0
  }
}

var Counter c = Counter(0)
if 1 == 1 {
  var Counter inner = Counter(5)
  c = mv inner
}
Console.write("\\{c.count}")
`,
		"uaf_struct_scope",
		"5",
	);

	batch.test(
		"struct with destroy transfers fields on an mv move",
		`
mv struct Token {
  var int id

  func #destroy = (ref self) {
    self.id = 0
  }
}

var Token a = Token(1)
var Token b = mv a
Console.write("\\{b.id}")
Console.write("\\{b.id}")
`,
		"uaf_struct_alias",
		"11",
	);

	batch.test(
		"boxed alias with destroy reads through both names",
		`
mv struct Token {
  var int id

  func #destroy = (ref self) {
    self.id = 0
  }
}

var Box<Token> a = Box<Token>(Token(1))
ref Box<Token> b = a
Console.write("\\{a.id}")
Console.write("\\{b.id}")
`,
		"uaf_class_alias",
		"11",
	);
});
