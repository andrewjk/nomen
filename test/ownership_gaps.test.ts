import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";

const batch = output_batch("ownership_gaps");

// Regression tests for the FOLLOWUP.md "Latent ownership-tracking holes":
// value-struct methods overwriting caller-tracked string fields, and mv
// sites only splicing the current scope frame.

// A value-struct method writing `self.name = <literal>` overwrites the
// caller's heap-tracked field value with a non-heap one. The caller's
// heap_string_fields record must be dropped at the call site — a surviving
// record freed the literal at scope exit (invalid free / abort). The
// displaced heap value conservatively leaks, so this runs without the leak
// audit.
batch.test(
	"value-struct method overwriting tracked string field",
	`
mv struct Person {
  mv string name

  func rename = (ref self, string new_name) {
    self.name = new_name.copy()
  }
}

var Person p = Person("Alice")
p.name = 42.to_string()
p.rename("Zed")
Console.write("\\{p.name}")
`,
	"self_write_drops_field_record",
	"Zed",
	{ audit: false },
);

// Same shape, plus the caller reassigning the field afterwards: the stale
// record would eagerly free the method's literal at that assignment.
batch.test(
	"caller reassignment after self-write uses fresh ownership state",
	`
mv struct Person {
  mv string name

  func rename = (ref self, string new_name) {
    self.name = new_name.copy()
  }
}

var Person p = Person("Alice")
p.name = 42.to_string()
p.rename("Zed")
p.name = "Cat"
Console.write("\\{p.name}")
`,
	"self_write_then_reassign",
	"Cat",
	{ audit: false },
);

// The write happens in a method the called method invokes on `self` — the
// scanner must follow same-struct self-calls.
test("self-write through a delegated self-call", async () => {
	const input = `
mv struct Person {
  mv string name

  func rename = (ref self, string new_name) {
    self.name = new_name.copy()
  }

  func reset = (ref self) {
    self.rename("Reset")
  }
}

var Person p = Person("Alice")
p.name = 42.to_string()
p.reset()
p.name = "Cat"
Console.write("\\{p.name}")
`;
	await build_and_check_output(input, "self_write_delegated", "Cat", false, { audit: false });
});

// A `mv` call inside an if branch with the variable declared in the outer
// scope: the C backend's mv-site splice only searched the current frame, so
// the outer scope-exit cleanup freed the instance the callee already owned
// (double-free).
batch.test(
	"mv of outer-scope variable inside if branch",
	`
mv struct Box {
  var int v = 0
}

func consume = (mv Box b, out int) {
  return b.v
}

var Box b = Box()
b.v = 7
if b.v > 0 {
  var int got = consume(mv b)
  Console.write("\\{got}")
}
Console.write("done")
`,
	"mov_outer_scope_if_branch",
	"7done",
	{ audit: true },
);

// Same hole on the method-call mv path (build_access_node).
batch.test(
	"method-call mv of outer-scope variable inside if branch",
	`
mv struct Box {
  var int v = 0
}

struct Collector {
  var int total = 0

  func take = (ref self, mv Box b) {
    self.total = self.total + b.v
  }
}

var Box b = Box()
b.v = 7
var Collector c = Collector()
if b.v > 0 {
  c.take(mv b)
}
Console.write("\\{c.total}")
`,
	"method_mov_outer_scope_if_branch",
	"7",
	{ audit: true },
);
