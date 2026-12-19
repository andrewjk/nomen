import { describe, expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports.ts";
import { compile_module } from "./spec/_helpers.ts";

describe("channel_bounded", () => {
	const batch = output_batch("channel_bounded");

	// Bounded Channel<T>(capacity): send waits while the queue is full — a
	// coroutine parks, a thread blocks — and a receive (or close) makes room.

	describe("Bounded Channel", () => {
		batch.test(
			"a full channel's send parks the coroutine until a receive",
			`import System

func produce = (Channel<int> ch, Channel<string> log) {
	for i of 0..5 {
		ch.send(i)
		log.send("sent \\{i}")
	}
	ch.close()
}

pub func main = () {
	var ch = Channel<int>(2)
	var log = Channel<string>()
	async {
		Coroutine(produce(ch, log)).start()
		Coroutine.yield()
		var total = 0
		for v of ch {
			total += v
		}
		log.close()
		var lines = 0
		for line of log {
			lines += 1
		}
		Console.write_line("total \\{total}, \\{lines} sends logged")
	}
}
`,
			"channel_bounded_coroutine",
			"total 10, 5 sends logged\n",
			{ raw: true },
		);

		batch.test(
			"a full channel's send blocks a thread until a receive",
			`import System

func produce = (Channel<string> ch) {
	for i of 0..6 {
		ch.send("m\\{i}")
	}
	ch.close()
}

pub func main = () {
	var ch = Channel<string>(1)
	async {
		Thread(produce(ch)).start()
		var all = ""
		for msg of ch {
			all = all + msg
		}
		Console.write_line(all)
	}
}
`,
			"channel_bounded_thread",
			"m0m1m2m3m4m5\n",
			{ raw: true },
		);

		batch.test(
			"a bounded channel below capacity never waits",
			`
var ch = Channel<int>(3)
ch.send(1)
ch.send(2)
ch.send(3)
const a = ch.receive() !! 0
ch.send(4)
ch.close()
var total = a
for v of ch {
	total += v
}
Console.write_line("\\{total}")
`,
			"channel_bounded_below",
			"10\n",
			{ js: true },
		);

		test("a capacity below 1 panics", async () => {
			const input = `
var ch = Channel<int>(0)
ch.send(1)
`;
			let failed = false;
			try {
				await build_and_check_output(input, "channel_bounded_zero", "", false);
			} catch (e) {
				failed = true;
				expect(String(e)).toContain("a bounded Channel needs a capacity of at least 1");
			}
			expect(failed).toBe(true);
		});

		test("the capacity is an int", () => {
			const errors = compile_module(`var ch = Channel<int>("big")\n`);
			expect(errors.length).toBeGreaterThan(0);
		});
	});
});

describe("channel_close", () => {
	const batch = output_batch("channel_close");

	// Channel.close() and the `T ! ChannelError` receive: queued messages still
	// arrive after a close, then receive reports `.closed`; a close wakes every
	// waiter (parked coroutines and blocked threads alike); sending on a closed
	// channel aborts.

	describe("Channel close", () => {
		batch.test(
			"receive drains the queue, then reports closed",
			`
var ch = Channel<int>()
ch.send(1)
ch.send(2)
ch.close()
ch.close()
var total = 0
var done = false
while !done {
	match ch.receive() {
		case .ok(v) -> total += v
		case .fail(e) {
			match e {
				case .closed -> done = true
				case .cancelled -> done = true
			}
		}
	}
}
Console.write_line("total: \\{total}")
`,
			"channel_close_drain",
			"total: 3\n",
			{ js: true },
		);

		batch.test(
			"close wakes a coroutine parked on an empty channel",
			`import System

func consume = (Channel<string> ch, out int) {
	var count = 0
	var open = true
	while open {
		match ch.receive() {
			case .ok(s) -> count += s.length
			case .fail(_) -> open = false
		}
	}
	return count
}

pub func main = () {
	var ch = Channel<string>()
	async {
		var t = Coroutine(consume(ch)).start()
		ch.send("ab")
		ch.send("cde")
		ch.close()
		Console.write_line("chars: \\{t.result() !! 0}")
	}
}
`,
			"channel_close_wakes_coroutine",
			"chars: 5\n",
			{ raw: true },
		);

		batch.test(
			"close wakes a thread blocked on an empty channel",
			`import System

func consume = (Channel<int> ch, out int) {
	var total = 0
	var open = true
	while open {
		match ch.receive() {
			case .ok(v) -> total += v
			case .fail(_) -> open = false
		}
	}
	return total
}

pub func main = () {
	var ch = Channel<int>()
	async {
		var t = Thread(consume(ch)).start()
		ch.send(40)
		ch.send(2)
		ch.close()
		Console.write_line("total: \\{t.result() !! 0}")
	}
}
`,
			"channel_close_wakes_thread",
			"total: 42\n",
			{ raw: true },
		);

		batch.test(
			"a struct payload comes out of a Result receive whole",
			`
struct Point {
	var int x
	var int y
}

var ch = Channel<Point>()
ch.send(Point(3, 4))
ch.close()
const p = ch.receive() !! Point(0, 0)
const q = ch.receive() !! Point(9, 9)
Console.write_line("\\{p.x} \\{p.y} \\{q.x} \\{q.y}")
`,
			"channel_close_struct",
			"3 4 9 9\n",
			{ js: true },
		);

		test("sending on a closed channel aborts with an explanation", async () => {
			const input = `import System

pub func main = () {
	var ch = Channel<int>()
	ch.close()
	Console.write_line("closed")
	ch.send(1)
}
`;
			let failed = false;
			try {
				await build_and_check_output(input, "channel_send_closed", "closed\n", true, {
					audit: false,
				});
			} catch (e) {
				failed = true;
				const err = e as { stderr?: string; message?: string };
				const text = (err.stderr ?? "") + (err.message ?? "");
				expect(text).toContain("send on a closed Channel");
			}
			expect(failed).toBe(true);
		});

		batch.test(
			"for-of drains a channel until it is closed",
			`import System

func produce = (Channel<string> ch, int n) {
	for i of 0..n {
		ch.send("m\\{i}")
	}
	ch.close()
}

pub func main = () {
	var ch = Channel<string>()
	async {
		Coroutine(produce(ch, 3)).start()
		var all = ""
		for msg of ch {
			all = all + msg + " "
		}
		Console.write_line(all)
	}
}
`,
			"channel_for_of_drain",
			"m0 m1 m2 \n",
			{ raw: true },
		);

		batch.test(
			"for-of over a channel takes break, continue and an update clause",
			`
var ch = Channel<int>()
for i of 1..8 {
	ch.send(i)
}
ch.close()
var seen = 0
var total = 0
for v of ch; seen += 1 {
	if v == 2 {
		continue
	}
	if v == 5 {
		break
	}
	total += v
}
const rest = ch.receive() !! -1
Console.write_line("\\{total} \\{seen} \\{rest}")
`,
			"channel_for_of_break",
			"8 4 6\n",
			{ js: true },
		);

		batch.test(
			"for-of over a nullable channel binds the nullable",
			`
var ch = Channel<int?>()
ch.send(4)
ch.send(null)
ch.send(6)
ch.close()
var total = 0
var nulls = 0
for v of ch {
	total += v ?? 0
	if v == null {
		nulls += 1
	}
}
Console.write_line("\\{total} \\{nulls}")
`,
			"channel_for_of_nullable",
			"10 1\n",
		);

		test("for-of over a channel refuses ref and a call", () => {
			const prelude = `func make = (out Channel<int>) {
	return Channel<int>()
}
`;
			const by_ref = compile_module(`var ch = Channel<int>()
for ref v of ch {
	Console.write_line("\\{v}")
}
`);
			expect(by_ref.map((e) => e.message)).toContain(
				"'ref' iteration is not supported for a Channel — each received value is the loop's own",
			);
			const by_call = compile_module(`${prelude}for v of make() {
	Console.write_line("\\{v}")
}
`);
			expect(by_call.map((e) => e.message).join("\n")).toContain(
				"'for x of' over a Channel needs a named channel",
			);
		});
	});
});

describe("channel_set", () => {
	const batch = output_batch("channel_set");

	// ChannelSet: waiting on several channels at once. `wait` returns the index of
	// a watched channel holding a message (channels take turns), `.closed`
	// once every one is closed and drained, `.cancelled` on cancellation.

	describe("ChannelSet", () => {
		batch.test(
			"waits on channels of different types fed by coroutines",
			`import System

func count_up = (Channel<int> ch, int n) {
	for i of 1..n + 1 {
		ch.send(i)
	}
	ch.close()
}

func words = (Channel<string> ch) {
	ch.send("ab")
	ch.send("cde")
	ch.close()
}

pub func main = () {
	var nums = Channel<int>()
	var text = Channel<string>()
	async {
		Coroutine(count_up(nums, 4)).start()
		Coroutine(words(text)).start()
		var ready = ChannelSet()
		const from_nums = nums.add_to(ready)
		const from_text = text.add_to(ready)
		var total = 0
		var chars = 0
		while true {
			const i = ready.wait() !! break
			if i == from_nums {
				total += nums.receive() !! 0
			}
			if i == from_text {
				const s = text.receive() !! ""
				chars += s.length
			}
		}
		Console.write_line("total \\{total}, chars \\{chars}")
	}
}
`,
			"channel_set_coroutines",
			"total 10, chars 5\n",
			{ raw: true },
		);

		// A generic method on a non-generic System struct: its specialization
		// is per-program code, emitted into the user TU while ChannelSet
		// itself stays in the precompiled system object.
		batch.test(
			"set.add takes channels of any element type",
			`import System

pub func main = () {
	var a = Channel<int>(1)
	var b = Channel<string>(1)
	var ready = ChannelSet()
	const ia = ready.add(a)
	const ib = ready.add(b)
	b.send("hi")
	const i = ready.wait() !! -1
	Console.write_line("\\{ia} \\{ib} \\{i}")
}
`,
			"channel_set_add",
			"0 1 1\n",
			{ raw: true },
		);

		batch.test(
			"waits on channels fed by threads",
			`import System

func feed = (Channel<int> ch, int base) {
	for i of 0..3 {
		ch.send(base + i)
	}
	ch.close()
}

pub func main = () {
	var a = Channel<int>()
	var b = Channel<int>(1)
	async {
		Thread(feed(a, 10)).start()
		Thread(feed(b, 100)).start()
		var ready = ChannelSet()
		a.add_to(ready)
		b.add_to(ready)
		var total = 0
		var picks = 0
		while true {
			match ready.wait() {
				case .ok(i) {
					picks += 1
					if i == 0 {
						total += a.receive() !! 0
					}
					if i == 1 {
						total += b.receive() !! 0
					}
				}
				case .fail(_) {
					break
				}
			}
		}
		Console.write_line("\\{picks} picks, total \\{total}")
	}
}
`,
			"channel_set_threads",
			"6 picks, total 336\n",
			{ raw: true },
		);

		batch.test(
			"ready channels take turns, then wait reports closed",
			`
var a = Channel<int>()
var b = Channel<int>()
a.send(1)
a.send(2)
a.send(3)
b.send(4)
a.close()
b.close()
var ready = ChannelSet()
a.add_to(ready)
b.add_to(ready)
var order = ""
while true {
	const i = ready.wait() !! break
	if i == 0 {
		const v = a.receive() !! 0
		order = order + "a\\{v} "
	}
	if i == 1 {
		const v = b.receive() !! 0
		order = order + "b\\{v} "
	}
}
var none = ChannelSet()
const empty = none.wait() !! -1
Console.write_line("\\{order}| \\{empty}")
`,
			"channel_set_turns",
			"a1 b4 a2 a3 | -1\n",
			{ js: true },
		);

		batch.test(
			"a cancelled coroutine's wait reports cancelled",
			`import System

func watch = (Channel<int> a, out int) {
	var ready = ChannelSet()
	a.add_to(ready)
	var code = 0
	match ready.wait() {
		case .ok(_) -> code = 1
		case .fail(e) {
			match e {
				case .closed -> code = 2
				case .cancelled -> code = 3
			}
		}
	}
	return code
}

pub func main = () {
	var quiet = Channel<int>()
	async {
		var t = Coroutine(watch(quiet)).start()
		t.cancel()
		Console.write_line("\\{t.result() !! 0}")
	}
}
`,
			"channel_set_cancel",
			"3\n",
			{ raw: true },
		);

		batch.test(
			"wait_for times out, sees a ready channel, and reports closed",
			`import System

func name_of = (ChannelTimeoutError e, out string) {
	return match e {
		case .timeout -> "timeout"
		case .closed -> "closed"
		case .cancelled -> "cancelled"
	}
}

func describe = (ChannelSet set, int ms, out string) {
	return match set.wait_for(ms) {
		case .ok(i) -> "ready \\{i}"
		case .fail(e) -> name_of(e)
	}
}

pub func main = () {
	const a = Channel<int>()
	const b = Channel<int>()
	const set = ChannelSet()
	a.add_to(set)
	b.add_to(set)
	Console.write_line(describe(set, 20))
	b.send(7)
	Console.write_line(describe(set, 0))
	const got = b.receive() !! 0
	a.close()
	b.close()
	Console.write_line("\\{got} \\{describe(set, 20)}")
}
`,
			"channel_set_wait_for",
			"timeout\nready 1\n7 closed\n",
			{ raw: true, js: true },
		);

		batch.test(
			"wait_for in a thread wakes on a send before its deadline",
			`import System

func late = (Channel<int> ch) {
	Time.sleep_ms(20)
	ch.send(5)
}

pub func main = () {
	const ch = Channel<int>()
	const set = ChannelSet()
	ch.add_to(set)
	async {
		Thread(late(ch)).start()
		const i = set.wait_for(5000) !! -1
		Console.write_line("\\{i} \\{ch.receive() !! 0}")
	}
}
`,
			"channel_set_wait_for_thread",
			"0 5\n",
			{ raw: true },
		);

		batch.test(
			"a coroutine's wait_for parks until its deadline or a send",
			`import System

func waiter = (Channel<int> ch, Channel<string> log) {
	const set = ChannelSet()
	ch.add_to(set)
	match set.wait_for(30) {
		case .ok(_) -> log.send("early")
		case .fail(e) {
			if e == .timeout {
				log.send("timed out")
			}
		}
	}
	const i = set.wait_for(5000) !! -1
	log.send("ready \\{i} \\{ch.receive() !! 0}")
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
`,
			"channel_set_wait_for_coroutine",
			"timed out\nready 0 9\n",
			{ raw: true },
		);
	});
});

describe("channel_typed", () => {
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

		batch.test(
			"owning library structs, arrays and nullables move through a channel",
			`import System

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
`,
			"channel_typed_library_structs",
			"2 2 7 maybe none 15 6 built\n",
			{ raw: true },
		);

		batch.test(
			"a Box channel moves the box, and frees undelivered ones",
			`import System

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
`,
			"channel_typed_box",
			"0 n0 1 n1\n",
			{ raw: true },
		);

		batch.test(
			"a Box channel across a thread",
			`import System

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
`,
			"channel_typed_box_thread",
			"total 15\n",
			{ raw: true },
		);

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
			batch.test(
				"times out, receives a queued message, and reports closed",
				`import System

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
`,
				"channel_receive_for",
				"timeout\ngot hi\ntimeout\ngot last\nclosed\n",
				{ raw: true, js: true },
			);

			batch.test(
				"a thread's receive_for wakes on a send before its deadline",
				`import System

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
`,
				"channel_receive_for_thread",
				"5\n",
				{ raw: true },
			);

			batch.test(
				"a coroutine's receive_for parks until its deadline or a send",
				`import System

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
`,
				"channel_receive_for_coroutine",
				"timed out\ngot 9\n",
				{ raw: true },
			);
		});
	});

	describe("channel_send_mv", () => {
		// `Channel<string>.send` takes an owned string variable with `mv`, like
		// `List.push`: the sender gives it up, and nothing is freed twice or leaked
		// whether the message is received or left in the queue.

		for (const arch of ["c", "aarch64"] as const) {
			batch.test(
				`send(mv s) moves the string in without a leak or double free (${arch})`,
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
				{ raw: true, arches: [arch], audit: true },
			);
		}
	});

	describe("channel of tuples", () => {
		// A tuple holding strings is copied into the node like a string (the
		// sender keeps and frees its own: a temp, a moved local, a literal),
		// moved out by receive, and freed with the node if never received.
		const tuples = `import System

func pair = (int n, out [int, string]) {
	return [n, "x" + n.to_string()]
}

pub func main = () {
	var ch = Channel<[int, string]>(8)
	ch.send([1, "one" + 1.to_string()])
	var p2 = pair(2)
	ch.send(mv p2)
	ch.send([3, "lit"])
	ch.send(pair(4))
	ch.send([5, "undelivered" + 5.to_string()])
	ch.close()
	const a = ch.receive() !! [0, "fallback"]
	const [n, e] = ch.receive() !! [0, "fb"]
	match ch.receive() {
		case .ok(v) -> Console.write_line(v._1)
		case .fail(err) -> Console.write_line("fail")
	}
	const r = ch.receive()
	match r {
		case .ok(v) -> Console.write_line(v._1)
		case .fail(err) -> Console.write_line("fail")
	}
	Console.write_line("\\{a._1} \\{n} \\{e}")
}
`;
		batch.test(
			"a channel of tuples keeps the sent strings",
			tuples,
			"channel_tuples",
			"lit\nx4\none1 2 x2\n",
			{ raw: true },
		);
		// Without the audit runtime, whose free tolerates a literal's bytes.
		batch.test(
			"a channel of tuples keeps the sent strings (system allocator)",
			tuples,
			"channel_tuples_plain",
			"lit\nx4\none1 2 x2\n",
			{ raw: true, audit: false },
		);
	});
});
