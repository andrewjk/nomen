import { describe, expect, test } from "vite-plus/test";

import { compile_module } from "./_helpers.ts";

describe("readme: concurrency — nursery", () => {
	test("async block spawns and joins tasks", () => {
		const input = `
func fetch = (uint64 id) {
    Console.write_line("fetching \\{id}")
}

pub func main = () {
    async {
        Coroutine(fetch(1)).start()
        Coroutine(fetch(2)).start()
        Coroutine(fetch(3)).start()
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("readme: concurrency — Coroutine", () => {
	test("a coroutine parks while it waits", () => {
		const input = `
func compute = (uint64 n, out uint64) {
    return n + 1
}

pub func main = () {
    async {
        var f = Coroutine(compute(41)).start()
        const r = f.result() !! 0          // parks, not blocks
        Console.write("\\{r}")
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("readme: concurrency — Thread", () => {
	test("Thread runs CPU-bound work on its own OS thread", () => {
		const input = `
func compute = (uint64 n) => n + 1

pub func main = () {
    async {
        var t = Thread(compute(41)).start()
        t.wait()
        const r = t.result() !! 0
        Console.write("\\{r}")
    }
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});

describe("readme: concurrency — Channel", () => {
	test("a typed channel carries strings between tasks", () => {
		const input = `
func produce = (Channel<string> ch) {
    ch.send("ping")
}

pub func main = () {
    var ch = Channel<string>()
    async {
        Coroutine(produce(ch)).start()
    }
    Console.write_line(ch.receive() !! "")   // "ping"
}
`;
		expect(compile_module(input)).toEqual([]);
	});
});
