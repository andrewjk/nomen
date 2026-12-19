import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// System generic structs over the element types they own.

const batch = output_batch("library_instances");

describe("System generics over owning elements", () => {
	// aarch64 copied its own code bytes into the result.
	batch.test(
		"Map.get returns a zero struct or data enum for a missing key",
		`import System

struct Pt {
	var x = 0
	var y = 0
	var z = 0
}

mv struct Deep {
	mv items = List<int>()
	mv name = ""
}

enum Shape {
	case circle(int r)
	case square(int w, int h)
}

func probe = (Map<string, Deep> d, string key, out int) {
	return d.get(key).items.length
}

pub func main = () {
	var p = Map<string, Pt>()
	const empty = p.get("x")
	Console.write_line("\\{empty.x} \\{empty.z}")
	var one = Pt()
	one.z = 3
	p.set("k".copy(), one)
	const miss = p.get("x")
	Console.write_line("\\{miss.x} \\{miss.z} \\{p.get("k").z}")
	var d = Map<string, Deep>()
	Console.write_line("\\{probe(d, "x")}")
	var v = Deep()
	v.name = "deep".copy()
	v.items.push(1)
	d.set("k".copy(), mv v)
	Console.write_line("\\{probe(d, "x")} \\{probe(d, "k")} [\\{d.get("x").name}] \\{d.get("k").name}")
	var e = Map<string, Shape>()
	e.set("k".copy(), .square(2, 5))
	match e.get("x") {
		case .circle(r) {
			Console.write_line("circle \\{r}")
		}
		case .square(w, h) {
			Console.write_line("square \\{w} \\{h}")
		}
	}
}
`,
		"map_get_missing_struct",
		"0 0\n0 0 3\n0\n0 1 [] deep\ncircle 0\n",
		{ raw: true },
	);
});
