import { output_batch } from "./output_batch";

const batch = output_batch("reflect_lists");

// What JSON's list support is built on, each on its own.

batch.test(
	"an array field of small elements passed as an argument",
	`
mv struct D {
	pub var Array<bool> flags = [true, false]
	pub var Array<int32> small = [1, 2, 3]
}
func count = (Array<bool> flags, out int) {
	return flags.length
}
func total = (Array<int32> xs, out int) {
	var n = 0
	for x of xs {
		n += x
	}
	return n
}
const d = D()
Console.write_line("\\{count(d.flags)} \\{total(d.small)}")
`,
	"array_field_arg",
	["2 6"].join("\n") + "\n",
);
