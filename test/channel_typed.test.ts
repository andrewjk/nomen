import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { compile_module } from "./spec/_helpers.ts";

// Typed Channel<T>: the element type is checked at every send/receive, and
// the payload rides one queue whatever T is (a string is copied in and
// moved out). Runs on both native backends and the JS backend.

describe("Channel<T>", () => {
	test("int channel across a thread", async () => {
		const input = `
func producer = (Channel<int> ch) {
	ch.send(1)
	ch.send(-2)
	ch.send(3)
}

var ch = Channel<int>()
async {
	var t = Thread(producer(ch)).start()
	t.wait()
}
var total = 0
for i of 0..3 {
	total += ch.receive()
}
Console.write_line("total: \\{total}")
`;
		await build_and_check_output(input, "channel_typed_int", "total: 2\n", false, { js: true });
	});

	test("string channel copies in and moves out", async () => {
		const input = `
var ch = Channel<string>()
var greeting = "hel" + "lo"
ch.send(greeting)
ch.send("world")
ch.send("never received")
Console.write_line(greeting)
const a = ch.receive()
const b = ch.receive()
Console.write_line("\\{a} \\{b}")
`;
		await build_and_check_output(input, "channel_typed_string", "hello\nhello world\n", false, {
			js: true,
		});
	});

	test("channels of two element types in one program", async () => {
		const input = `
var counts = Channel<uint64>()
var names = Channel<string>()
var flags = Channel<bool>()
counts.send(41)
names.send("ada")
flags.send(true)
const n = counts.receive() + 1
const s = names.receive()
if flags.receive() {
	Console.write_line("\\{s} \\{n}")
}
`;
		await build_and_check_output(input, "channel_typed_mixed", "ada 42\n", false, { js: true });
	});

	test("float and value-struct channels copy the payload", async () => {
		const input = `
struct Pt {
	var int x
	var int y
}
struct Big {
	var int a
	var int b
	var int c
	var float d
}
struct Tag {
	var bool on
}
var cf = Channel<float>()
cf.send(1.5)
cf.send(-2.25)
const f1 = cf.receive()
const f2 = cf.receive()
var c4 = Channel<float32>()
c4.send(2.5)
const h = c4.receive()
var cp = Channel<Pt>()
var p0 = Pt(1, 2)
cp.send(p0)
p0.x = 99
cp.send(Pt(3, 4))
const p1 = cp.receive()
const p2 = cp.receive()
var cb = Channel<Big>()
cb.send(Big(5, 6, 7, 8.5))
const g = cb.receive()
var ct = Channel<Tag>()
ct.send(Tag(true))
const t = ct.receive()
var unread = Channel<Big>()
unread.send(Big(1, 1, 1, 1.0))
Console.write_line("\\{f1} \\{f2} \\{h}")
Console.write_line("\\{p1.x} \\{p1.y} \\{p2.x} \\{p2.y}")
Console.write_line("\\{g.a} \\{g.b} \\{g.c} \\{g.d} \\{t.on}")
`;
		await build_and_check_output(
			input,
			"channel_typed_float_struct",
			"1.500000 -2.250000 2.500000\n1 2 3 4\n5 6 7 8.500000 true\n",
			false,
			{ audit: true, js: true },
		);
	});

	test("a struct channel across a thread", async () => {
		const input = `
struct Reading {
	var int sensor
	var float value
	var int stamp
}

func producer = (Channel<Reading> ch) {
	for i of 0..3 {
		ch.send(Reading(i, 0.5 * (i as float), 100 + i))
	}
}

var ch = Channel<Reading>()
async {
	var t = Thread(producer(ch)).start()
	t.wait()
}
var stamps = 0
var sum = 0.0
for i of 0..3 {
	const r = ch.receive()
	stamps += r.stamp + r.sensor
	sum += r.value
}
Console.write_line("\\{stamps} \\{sum}")
`;
		await build_and_check_output(input, "channel_typed_struct_thread", "306 1.500000\n", false, {
			audit: true,
			js: true,
		});
	});

	test("a mv struct channel moves the value in and out", async () => {
		const input = `
mv struct Named {
	mv string name
	var int id
}

var ch = Channel<Named>()
var first = Named("ad" + "a", 1)
ch.send(mv first)
ch.send(Named("bob", 2))
ch.send(Named("never received", 3))
const a = ch.receive()
const b = ch.receive()
Console.write_line("\\{a.name} \\{a.id} \\{b.name} \\{b.id}")
`;
		await build_and_check_output(input, "channel_typed_mv_struct", "ada 1 bob 2\n", false, {
			audit: true,
			js: true,
		});
	});

	test("a mv struct owning a list moves through a channel", async () => {
		const input = `
mv struct Batch {
	mv List<int> items
	var int id
}

func make = (int id, int n, out Batch) {
	var items = List<int>()
	for i of 0..n {
		items.push(i + id)
	}
	return Batch(mv items, id)
}

var ch = Channel<Batch>()
ch.send(make(10, 3))
ch.send(make(20, 2))
ch.send(make(30, 5))
const b = ch.receive()
var sum = 0
for v of b.items {
	sum += v
}
Console.write_line("\\{b.id} \\{b.items.length} \\{sum}")
`;
		await build_and_check_output(input, "channel_typed_mv_struct_list", "10 3 33\n", false, {
			audit: true,
			js: true,
		});
	});

	test("a mv struct channel across a thread", async () => {
		const input = `
mv struct Job {
	mv string label
	var int cost
}

func producer = (Channel<Job> ch) {
	for i of 0..4 {
		ch.send(Job("job " + i.to_string(), i * 10))
	}
}

var ch = Channel<Job>()
async {
	var t = Thread(producer(ch)).start()
	t.wait()
}
var total = 0
var chars = 0
for i of 0..4 {
	const j = ch.receive()
	total += j.cost
	chars += j.label.length
}
Console.write_line("\\{chars} \\{total}")
`;
		await build_and_check_output(input, "channel_typed_mv_struct_thread", "20 60\n", false, {
			audit: true,
			js: true,
		});
	});

	test("a mv struct send needs mv and gives the value up", () => {
		const prelude = `
mv struct Job {
	mv string label
	var int cost
}

pub func main = () {
	var jobs = Channel<Job>()
	var job = Job("resize", 3)
`;
		const bare = compile_module(`${prelude}	jobs.send(job)\n}\n`);
		expect(bare.map((e) => e.message)).toContain("Missing 'mv' keyword for mv parameter 'value'");
		const reuse = compile_module(
			`${prelude}	jobs.send(mv job)\n	Console.write_line(job.label)\n}\n`,
		);
		expect(reuse.length).toBeGreaterThan(0);
		expect(compile_module(`${prelude}	jobs.send(mv job)\n}\n`)).toEqual([]);
	});

	test("an unsupported element type is an error at the use site", () => {
		const errors = compile_module(`
enum Shape {
	case circle(int radius)
	case dot
}

pub func main = () {
	var ch = Channel<Shape>()
}
`);
		const error = errors.find((e) => e.message.startsWith("Channel<Shape> is not supported"));
		expect(error?.line).toBe(9);
	});
});
