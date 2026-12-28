import { output_batch } from "./output_batch";

// `get` gives a zero value when nothing has the key, on every backend.

const batch = output_batch("map_missing_key");

batch.test(
	"a missing key gives a zero of the value's type",
	`import System

enum Color : Hashable, Equatable {
	case red
	case blue
}
struct P {
	var a = 5
	var bool b
	var float c
}
enum Shape {
	case dot(int size)
	case none
}
func key = (out string) {
	Console.write("k ")
	return "zz"
}
pub func main = () {
	var i = Map<string, int>()
	i.set("a", 3)
	Console.write("\\{i.get("a")} \\{i.get(key())} ")
	const f = Map<string, float>()
	const b = Map<string, bool>()
	const s = Map<int, string>()
	Console.write("\\{f.get("a")} \\{b.get("a")} [\\{s.get(1)}] ")
	const c = Map<string, Color>()
	Console.write("\\{c.get("a") == Color.red} ")
	const o = Map<string, int?>()
	Console.write("\\{o.get("a") ?? 8} ")
	const e = Map<string, Shape>()
	match e.get("a") {
		case .dot(n) {
			Console.write("dot \\{n} ")
		}
		case .none {
			Console.write("none ")
		}
	}
	const l = Map<string, List<int>>()
	Console.write("\\{l.get("a").length} ")
	const g = Set<string>()
	const h = Set<int>()
	Console.write("[\\{g.get("a")}] \\{h.get(4)} ")
	const ps = Map<string, P>()
	const p = ps.get("q")
	Console.write("\\{p.a} \\{p.b} \\{p.c}")
}`,
	"map_missing_key",
	"k 3 0 0.0 false [] true 8 dot 0 0 [] 0 0 false 0.0",
	{ js: true, raw: true },
);
