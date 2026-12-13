import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// StableList.truncate keeps the directory slabs past the new length (the
// pool-reuse primitive), so the list's destroy must free every allocated
// slab, not only those under `length` — and destroy exactly the live slots
// in each. Each list here ends shorter than the slabs it once filled; the
// build runs under audit, so a slab or element left behind shows as a leak.
const PROGRAM = `import System

mv struct Named {
	mv string name
	var int n
}

struct P24 {
	var int a
	var int b
	var int c
}

pub func main = () {
	// Three slabs, truncated to empty, then a short refill.
	var ints = StableList<int>()
	var k = 0
	while k < 700; k += 1 {
		ints.push(k)
	}
	if 0 <= ints.length {
		ints.truncate(0)
	}
	k = 0
	while k < 10; k += 1 {
		ints.push(k + 1)
	}
	var isum = 0
	for v of ints {
		isum += v
	}
	Console.write_line("ints \\{ints.length} \\{isum}")

	// Strings: three slabs, truncated into chunk 0, refilled a little.
	var names = StableList<string>()
	k = 0
	while k < 600; k += 1 {
		names.push("s\\{k}")
	}
	if 100 <= names.length {
		names.truncate(100)
	}
	k = 0
	while k < 20; k += 1 {
		names.push("t\\{k}")
	}
	var nlen = 0
	for s of names {
		nlen += s.length
	}
	Console.write_line("names \\{names.length} \\{nlen}")

	// Owning structs: ends partway through chunk 1 with chunk 2 retained.
	var nameds = StableList<Named>()
	k = 0
	while k < 520; k += 1 {
		nameds.push(Named("m\\{k}", k))
	}
	if 300 <= nameds.length {
		nameds.truncate(300)
	}
	var nsum = 0
	for nd of nameds {
		nsum += nd.n + nd.name.length
	}
	Console.write_line("nameds \\{nameds.length} \\{nsum}")

	// Plain structs: ends exactly on a slab boundary.
	var ps = StableList<P24>()
	k = 0
	while k < 600; k += 1 {
		ps.push(P24(k, k + 1, k + 2))
	}
	if 512 <= ps.length {
		ps.truncate(512)
	}
	var psum = 0
	for p of ps {
		psum += p.c
	}
	Console.write_line("ps \\{ps.length} \\{psum}")

	// A list never truncated, ending partway through its last slab.
	var full = StableList<string>()
	k = 0
	while k < 300; k += 1 {
		full.push("f\\{k}")
	}
	Console.write_line("full \\{full.length}")
}
`;

const EXPECTED = "ints 10 55\nnames 120 340\nnameds 300 45940\nps 512 131840\nfull 300\n";

test("stable list frees slabs kept past its length", async () => {
	await build_and_check_output(PROGRAM, "stable_list_retained_slabs", EXPECTED, true);
});
