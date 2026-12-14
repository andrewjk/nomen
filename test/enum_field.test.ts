import { output_batch } from "./output_batch";

const batch = output_batch("enum_field");

// Ownership of enum-with-string-payload values stored INSIDE structs, on both
// backends: construction copies the payload into the field, reassignment frees
// the displaced payload and copies the new one, struct destroy walks enum
// fields, and the sret boundary takes mv copies on field-read returns.

batch.test(
	"enum field constructed inline and matched through the field",
	`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
}

var Holder h = Holder(Maybe.some("inline"))
match h.m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
	"enum_field_inline",
	"got:inline",
);

batch.test(
	"enum field reassignment frees the displaced payload",
	`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
}

var Holder h = Holder(Maybe.none)
h.m = Maybe.some("first")
match h.m {
  case .some(v) -> Console.write("a:\\{v}")
  case .none -> Console.write("a:none")
}
h.m = Maybe.some("second")
match h.m {
  case .some(v) -> Console.write(" b:\\{v}")
  case .none -> Console.write(" b:none")
}
`,
	"enum_field_reassign",
	"a:first b:second",
);

batch.test(
	"enum field survives a factory return boundary",
	`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
}

func make = (out Holder) {
  var Holder h = Holder(Maybe.some("factory"))
  return h
}

var Holder h = make()
match h.m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
	"enum_field_factory",
	"got:factory",
);

batch.test(
	"enum field read returned through the sret boundary",
	`
mv enum Maybe {
  case some(string value)
  case none
}

mv struct Holder {
  var Maybe m
  pub func get = (self, out Maybe) {
    return self.m
  }
}

var Holder h = Holder(Maybe.some("sret"))
match h.get() {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
	"enum_field_sret",
	"got:sret",
);
