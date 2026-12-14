import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output.ts";
import { output_batch } from "./output_batch.ts";
import parse_with_imports from "./parse_with_imports.ts";
import { compile_module } from "./spec/_helpers.ts";

const batch = output_batch("channel_typed");

// Typed Channel<T>: the element type is checked at every send/receive, and
// the payload rides one queue whatever T is (an owned string moves in with
// `mv`, like `List.push`, and moves out). Runs on both native backends and the JS backend.

describe("Channel<T>", () => {
	batch.test(
		"int channel across a thread",
		`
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
	total += ch.receive() !! 0
}
Console.write_line("total: \\{total}")
`,
		"channel_typed_int",
		"total: 2\n",
		{ js: true },
	);

	batch.test(
		"string channel: a copy keeps the sender's, mv moves it in",
		`
var ch = Channel<string>()
var greeting = "hel" + "lo"
var name = "wor" + "ld"
ch.send(greeting.copy())
ch.send(mv name)
ch.send("never received")
Console.write_line(greeting)
const a = ch.receive() !! ""
const b = ch.receive() !! ""
Console.write_line("\\{a} \\{b}")
`,
		"channel_typed_string",
		"hello\nhello world\n",
		{ js: true },
	);

	test("sending an owned string variable needs mv, like List.push", () => {
		const parsed = parse_with_imports(`
var ch = Channel<string>()
var greeting = "hel" + "lo"
ch.send(greeting)
`);
		expect(parsed.errors.map((e) => e.message)).toEqual([
			"Missing 'mv' keyword for mv parameter 'value'",
		]);
	});

	batch.test(
		"channels of two element types in one program",
		`
var counts = Channel<uint64>()
var names = Channel<string>()
var flags = Channel<bool>()
counts.send(41)
names.send("ada")
flags.send(true)
const n = (counts.receive() !! 0) + 1
const s = names.receive() !! ""
if flags.receive() !! false {
	Console.write_line("\\{s} \\{n}")
}
`,
		"channel_typed_mixed",
		"ada 42\n",
		{ js: true },
	);

	batch.test(
		"float and value-struct channels copy the payload",
		`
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
const f1 = cf.receive() !! 0.0
const f2 = cf.receive() !! 0.0
var c4 = Channel<float32>()
c4.send(2.5)
const h = c4.receive() !! 0.0
var cp = Channel<Pt>()
var p0 = Pt(1, 2)
cp.send(p0)
p0.x = 99
cp.send(Pt(3, 4))
const p1 = cp.receive() !! Pt(0, 0)
const p2 = cp.receive() !! Pt(0, 0)
var cb = Channel<Big>()
cb.send(Big(5, 6, 7, 8.5))
const g = cb.receive() !! Big(0, 0, 0, 0.0)
var ct = Channel<Tag>()
ct.send(Tag(true))
const t = ct.receive() !! Tag(false)
var unread = Channel<Big>()
unread.send(Big(1, 1, 1, 1.0))
Console.write_line("\\{f1} \\{f2} \\{h}")
Console.write_line("\\{p1.x} \\{p1.y} \\{p2.x} \\{p2.y}")
Console.write_line("\\{g.a} \\{g.b} \\{g.c} \\{g.d} \\{t.on}")
`,
		"channel_typed_float_struct",
		"1.5 -2.25 2.5\n1 2 3 4\n5 6 7 8.5 true\n",
		{ js: true },
	);

	batch.test(
		"a struct channel across a thread",
		`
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
	const r = ch.receive() !! Reading(0, 0.0, 0)
	stamps += r.stamp + r.sensor
	sum += r.value
}
Console.write_line("\\{stamps} \\{sum}")
`,
		"channel_typed_struct_thread",
		"306 1.5\n",
		{ js: true },
	);

	batch.test(
		"a mv struct channel moves the value in and out",
		`
mv struct Named {
	mv string name
	var int id
}

var ch = Channel<Named>()
var first = Named("ad" + "a", 1)
ch.send(mv first)
ch.send(Named("bob", 2))
ch.send(Named("never received", 3))
const a = ch.receive() !! Named("", 0)
const b = ch.receive() !! Named("", 0)
Console.write_line("\\{a.name} \\{a.id} \\{b.name} \\{b.id}")
`,
		"channel_typed_mv_struct",
		"ada 1 bob 2\n",
		{ js: true },
	);

	batch.test(
		"a mv struct owning a list moves through a channel",
		`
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
const b = ch.receive() !! Batch(List<int>(), 0)
var sum = 0
for v of b.items {
	sum += v
}
Console.write_line("\\{b.id} \\{b.items.length} \\{sum}")
`,
		"channel_typed_mv_struct_list",
		"10 3 33\n",
		{ js: true },
	);

	batch.test(
		"a mv struct channel across a thread",
		`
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
	const j = ch.receive() !! Job("", 0)
	total += j.cost
	chars += j.label.length
}
Console.write_line("\\{chars} \\{total}")
`,
		"channel_typed_mv_struct_thread",
		"20 60\n",
		{ js: true },
	);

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

	batch.test(
		"a payload enum channel copies the value",
		`
enum Shape {
	case circle(int radius)
	case rect(int w, int h)
	case dot
}

func area = (Shape s, out int) {
	return match s {
		case .circle(r) -> 3 * r * r
		case .rect(w, h) -> w * h
		case .dot -> 0
	}
}

var ch = Channel<Shape>()
var big = Shape.rect(3, 4)
ch.send(Shape.circle(2))
ch.send(big)
ch.send(Shape.dot)
ch.send(Shape.rect(9, 9))
const a = ch.receive() !! Shape.dot
const b = ch.receive() !! Shape.dot
const c = ch.receive() !! Shape.dot
Console.write_line("\\{area(a)} \\{area(b)} \\{area(c)} \\{area(big)}")
`,
		"channel_typed_enum",
		"12 12 0 12\n",
		{ js: true },
	);

	batch.test(
		"a mv enum channel deep-copies the payloads",
		`
mv struct Tag {
	mv string name
	var int weight
}

mv enum Msg {
	case text(string body)
	case tagged(Tag tag)
	case count(int n)
}

func show = (Msg m, out string) {
	return match m {
		case .text(b) -> "text \\{b}"
		case .tagged(t) -> "tag \\{t.name} \\{t.weight}"
		case .count(n) -> "count \\{n}"
	}
}

var ch = Channel<Msg>()
var hello = Msg.text("hel" + "lo")
ch.send(hello.copy())
ch.send(Msg.tagged(Tag("ur" + "gent", 9)))
ch.send(Msg.count(3))
ch.send(Msg.text("never received"))
ch.send(Msg.tagged(Tag("never" + " either", 1)))
Console.write_line(show(hello))
const a = ch.receive() !! Msg.count(0)
const b = ch.receive() !! Msg.count(0)
const c = ch.receive() !! Msg.count(0)
Console.write_line("\\{show(a)}, \\{show(b)}, \\{show(c)}")
`,
		"channel_typed_mv_enum",
		"text hello\ntext hello, tag urgent 9, count 3\n",
		{ js: true },
	);

	batch.test(
		"a mv enum channel across a thread",
		`
mv enum Event {
	case log(string line)
	case tick(int n)
}

func producer = (Channel<Event> ch) {
	for i of 0..3 {
		ch.send(Event.log("line " + i.to_string()))
		ch.send(Event.tick(i))
	}
}

var ch = Channel<Event>()
async {
	var t = Thread(producer(ch)).start()
	t.wait()
}
var chars = 0
var ticks = 0
for i of 0..6 {
	const e = ch.receive() !! Event.tick(0)
	match e {
		case .log(l) -> chars += l.length
		case .tick(n) -> ticks += n
	}
}
Console.write_line("\\{chars} \\{ticks}")
`,
		"channel_typed_mv_enum_thread",
		"18 3\n",
		{ js: true },
	);

	test("owning library structs, arrays and nullables move through a channel", async () => {
		const input = `import System

struct Point {
	pub var x = 0
	pub var y = 0
	pub func #init = (ref self, int x, int y) {
		self.x = x
		self.y = y
	}
}

pub func main = () {
	var lc = Channel<List<int>>()
	var mc = Channel<Map<string, int>>()
	var sc = Channel<string?>()
	var ac = Channel<int[]>()
	var pc = Channel<Point[]>()
	var bc = Channel<StringBuilder>()
	var l = List<int>()
	l.push(1)
	l.push(2)
	lc.send(mv l)
	var m = Map<string, int>()
	m.set("a", 7)
	mc.send(mv m)
	sc.send("maybe")
	sc.send(null)
	ac.send([4, 5, 6])
	pc.send([Point(1, 2), Point(3, 4)])
	var b = StringBuilder()
	b.append_string_view("built")
	bc.send(mv b)
	var unread = List<int>()
	unread.push(9)
	lc.send(mv unread)
	const rl = lc.receive() !! List<int>()
	const rm = mc.receive() !! Map<string, int>()
	const s1 = sc.receive() !! null
	const s2 = sc.receive() !! "z"
	const ra = ac.receive() !! [0]
	var sum = 0
	for x of ra {
		sum += x
	}
	const rp = pc.receive() !! [Point(0, 0)]
	var ys = 0
	for q of rp {
		ys += q.y
	}
	var rb = bc.receive() !! StringBuilder()
	Console.write_line("\\{rl.length} \\{rl.at_or(1, -1)} \\{rm.get("a")} \\{s1 ?? "none"} \\{s2 ?? "none"} \\{sum} \\{ys} \\{rb.to_string()}")
}
`;
		await build_and_check_output(
			input,
			"channel_typed_library_structs",
			"2 2 7 maybe none 15 6 built\n",
			true,
			{ audit: true },
		);
	});

	test("a Box channel moves the box, and frees undelivered ones", async () => {
		const input = `import System

pub mv struct Node {
	pub var value = 0
	pub mv label = ""
	pub func #init = (ref self, int value, mv string label) {
		self.value = value
		self.label = mv label
	}
}

func make = (int i, mv out Box<Node>) {
	return Box<Node>(Node(i, "n\\{i}"))
}

pub func main = () {
	var ch = Channel<Box<Node>>()
	for i of 0..4 {
		var b = make(i)
		ch.send(mv b)
	}
	const first = ch.receive() !! make(-1)
	const second = ch.receive() !! make(-1)
	Console.write_line("\\{first.value} \\{first.label} \\{second.value} \\{second.label}")
}
`;
		await build_and_check_output(input, "channel_typed_box", "0 n0 1 n1\n", true, {
			audit: true,
		});
	});

	test("a Box channel across a thread", async () => {
		const input = `import System

pub mv struct Job {
	pub var id = 0
	pub func #init = (ref self, int id) {
		self.id = id
	}
}

func producer = (Channel<Box<Job>> ch) {
	for i of 1..6 {
		var b = Box<Job>(Job(i))
		ch.send(mv b)
	}
	ch.close()
}

pub func main = () {
	var ch = Channel<Box<Job>>()
	var total = 0
	async {
		Thread(producer(ch)).start()
		for job of ch {
			total += job.id
		}
	}
	Console.write_line("total \\{total}")
}
`;
		await build_and_check_output(input, "channel_typed_box_thread", "total 15\n", true, {
			audit: true,
		});
	});

	test("an unsupported element type is an error at the use site", () => {
		const errors = compile_module(`
trait Speaker {
	func speak = (self, out string)
}

pub func main = () {
	var ch = Channel<Speaker>()
}
`);
		const error = errors.find((e) => e.message.startsWith("Channel<Speaker> is not supported"));
		expect(error?.line).toBe(8);
	});
});

describe("channel_receive_for", () => {
	// Channel.receive_for(ms): receive with a deadline. `.timeout` when no message
	// arrives in time, `.closed` once the channel is closed and drained,
	// `.cancelled` on cancellation.

	describe("Channel.receive_for", () => {
		test("times out, receives a queued message, and reports closed", async () => {
			const input = `import System

func describe = (Channel<string> ch, int ms, out string) {
	return match ch.receive_for(ms) {
		case .ok(s) -> "got \\{s}"
		case .fail(e) -> match e {
			case .timeout -> "timeout"
			case .closed -> "closed"
			case .cancelled -> "cancelled"
		}
	}
}

pub func main = () {
	const ch = Channel<string>()
	Console.write_line(describe(ch, 20))
	ch.send("hi")
	Console.write_line(describe(ch, 0))
	Console.write_line(describe(ch, -5))
	ch.send("last")
	ch.close()
	Console.write_line(describe(ch, 20))
	Console.write_line(describe(ch, 20))
}
`;
			await build_and_check_output(
				input,
				"channel_receive_for",
				"timeout\ngot hi\ntimeout\ngot last\nclosed\n",
				true,
				{
					js: true,
				},
			);
		});

		test("a thread's receive_for wakes on a send before its deadline", async () => {
			const input = `import System

func late = (Channel<int> ch) {
	Time.sleep_ms(20)
	ch.send(5)
}

pub func main = () {
	const ch = Channel<int>()
	async {
		Thread(late(ch)).start()
		Console.write_line("\\{ch.receive_for(5000) !! -1}")
	}
}
`;
			await build_and_check_output(input, "channel_receive_for_thread", "5\n", true);
		});

		test("a coroutine's receive_for parks until its deadline or a send", async () => {
			const input = `import System

func waiter = (Channel<int> ch, Channel<string> log) {
	match ch.receive_for(30) {
		case .ok(_) -> log.send("early")
		case .fail(e) {
			if e == .timeout {
				log.send("timed out")
			}
		}
	}
	log.send("got \\{ch.receive_for(5000) !! -1}")
}

func late = (Channel<int> ch) {
	Time.sleep_ms(80)
	ch.send(9)
}

pub func main = () {
	const ch = Channel<int>()
	const log = Channel<string>()
	async {
		Coroutine(waiter(ch, log)).start()
		Coroutine(late(ch)).start()
	}
	Console.write_line(log.receive() !! "")
	Console.write_line(log.receive() !! "")
}
`;
			await build_and_check_output(
				input,
				"channel_receive_for_coroutine",
				"timed out\ngot 9\n",
				true,
			);
		});
	});
});

describe("channel_send_mv", () => {
	// `Channel<string>.send` takes an owned string variable with `mv`, like
	// `List.push`: the sender gives it up, and nothing is freed twice or leaked
	// whether the message is received or left in the queue.

	for (const arch of ["c", "aarch64"] as const) {
		test(`send(mv s) moves the string in without a leak or double free (${arch})`, async () => {
			await build_and_check_output(
				`
import System
pub func main = () {
	var ch = Channel<string>()
	var first = "hel" + "lo"
	var second = "wor" + "ld"
	var kept = "ke" + "pt"
	ch.send(mv first)
	ch.send(mv second)
	ch.send(kept.copy())
	ch.send(mv kept)
	const a = ch.receive() !! ""
	Console.write("\\{a} ")
	const b = ch.receive() !! ""
	Console.write("\\{b}")
}
`,
				`channel_send_mv_${arch}`,
				"hello world",
				true,
				{ arches: [arch], audit: true },
			);
		});
	}
});
