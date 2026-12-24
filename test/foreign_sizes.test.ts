import { output_batch } from "./output_batch";

const batch = output_batch("foreign_sizes");

// A `uint64` foreign argument is a pointer or a plain size: the C symbol
// decides which.
batch.test(
	"uint64 arguments that are pointers, sizes and numbers",
	`
foreign func memset = (uint64 at, int32 value, uint64 count, out uint64)
foreign func calloc = (uint64 n, uint64 size, out uint64)
foreign func free = (uint64 at)
foreign func strtoull = (string s, uint64 end, int32 base, out uint64)
const p = calloc(4, 8)
const q = memset(p, 7, 32)
Console.write_line("\\{p == q} \\{strtoull("42", 0, 10)}")
free(p)
`,
	"uint64_args",
	"true 42\n",
);
