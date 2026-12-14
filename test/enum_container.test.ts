import { output_batch } from "./output_batch";

const batch = output_batch("enum_container");

// Enums with mv (string) payloads as generic-container element types:
// Buffer_<Enum> slots own independent deep copies (store/replace/load/destroy),
// List<Enum> builds on top, and a match binding that escapes its branch returns
// a mv copy. Audit is ON in build_and_check_output, so any leak / double
// free / use-after-free fails the test.

batch.test(
	"List<enum> reads an element back twice",
	`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("one"))
xs.push(Maybe.some("two"))
match xs.at_or(0, Maybe.none) {
  case .some(v) -> Console.write("a:\\{v}")
  case .none -> Console.write("a:none")
}
match xs.at_or(1, Maybe.none) {
  case .some(v) -> Console.write(" b:\\{v}")
  case .none -> Console.write(" b:none")
}
match xs.at_or(0, Maybe.none) {
  case .some(v) -> Console.write(" c:\\{v}")
  case .none -> Console.write(" c:none")
}
`,
	"enum_container_read_twice",
	"a:one b:two c:one",
);

batch.test(
	"List<enum> element bound to a local then matched",
	`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("bound"))
var Maybe m = xs.at_or(0, Maybe.none)
match m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
	"enum_container_local",
	"got:bound",
);

batch.test(
	"List<enum> set replaces the displaced payload",
	`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("first"))
var Maybe second = Maybe.some("second")
var int i = 0
if i >= 0 && i < xs.length {
  xs.set(i, mv second)
}
match xs.at_or(0, Maybe.none) {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
	"enum_container_set",
	"got:second",
);

batch.test(
	"List<enum> pop transfers the payload out",
	`
mv enum Maybe {
  case some(string value)
  case none
}

var List<Maybe> xs = List<Maybe>()
xs.push(Maybe.some("popped"))
var Maybe m = xs.pop()
match m {
  case .some(v) -> Console.write("got:\\{v}")
  case .none -> Console.write("none")
}
`,
	"enum_container_pop",
	"got:popped",
);

batch.test(
	"Buffer<enum> direct store / load / destroy",
	`
mv enum Maybe {
  case some(string value)
  case none
}

var Buffer<Maybe> b = Buffer<Maybe>()
b.grow(2)
b.store(0, Maybe.some("buf"))
b.replace(1, Maybe.some("rep"))
match b.load(0) {
  case .some(v) -> Console.write("a:\\{v}")
  case .none -> Console.write("a:none")
}
match b.load(1) {
  case .some(v) -> Console.write(" b:\\{v}")
  case .none -> Console.write(" b:none")
}
`,
	"enum_container_buffer",
	"a:buf b:rep",
);

batch.test(
	"a match binding escapes its branch through a return",
	`
mv enum Maybe {
  case some(string value)
  case none
}

func pick = (Maybe m, out string) {
  return match m {
    case .some(v) -> v
    case .none -> "none"
  }
}

var Maybe m = Maybe.some("escaped")
Console.write(pick(m))
`,
	"enum_container_match_escape",
	"escaped",
);
