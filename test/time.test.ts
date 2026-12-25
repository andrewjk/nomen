import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// Duration, Instant and DateTime. Nothing here depends on the machine's time
// zone (a test that needs one sets TZ) or on how long anything takes, beyond
// "at least as long as it slept".
const batch = output_batch("time");

/** A program printing each expression on its own line. */
function lines(exprs: string[]): string {
	return `
import System

pub func main = () {
${exprs.map((e) => `\tConsole.write_line("\\{${e}}")`).join("\n")}
}
`;
}

/** Each expression with what it should print. */
function prints(title: string, name: string, cases: [expr: string, expected: string][]): void {
	batch.test(title, lines(cases.map((c) => c[0])), name, cases.map((c) => `${c[1]}\n`).join(""), {
		raw: true,
		js: true,
	});
}

describe("Duration", () => {
	prints("to_string picks its units", "duration_to_string", [
		["Duration()", "0s"],
		["Duration.nanoseconds(7)", "7ns"],
		["Duration.microseconds(-20)", "-20us"],
		["Duration.microseconds(1500)", "1.5ms"],
		["Duration.nanoseconds(1000050)", "1.00005ms"],
		["Duration.nanoseconds(999999999)", "999.999999ms"],
		["Duration.seconds(1)", "1s"],
		["Duration.seconds(61)", "1m1s"],
		["Duration.hours(2)", "2h0m0s"],
		["Duration.hours(1) + Duration.minutes(2) + Duration.milliseconds(3500)", "1h2m3.5s"],
		["Duration.days(-3)", "-72h0m0s"],
		["Duration.nanoseconds(9223372036854775807)", "2562047h47m16.854775807s"],
		["Duration.nanoseconds(-9223372036854775807 - 1)", "-2562047h47m16.854775808s"],
	]);

	prints("readers give whole units, toward zero", "duration_readers", [
		["Duration.hours(36).to_days()", "1"],
		["Duration.hours(-36).to_days()", "-1"],
		["Duration.minutes(90).to_hours()", "1"],
		["Duration.seconds(119).to_minutes()", "1"],
		["Duration.milliseconds(1999).to_seconds()", "1"],
		["Duration.seconds(2).to_milliseconds()", "2000"],
		["Duration.milliseconds(3).to_microseconds()", "3000"],
		["Duration.microseconds(4).to_nanoseconds()", "4000"],
		["Duration.milliseconds(1500).to_seconds_float()", "1.5"],
		["Duration.from_seconds(0.25).to_milliseconds()", "250"],
		["Duration.from_seconds(-1.5)", "-1.5s"],
	]);

	prints("operators", "duration_operators", [
		["Duration.seconds(3) - Duration.seconds(5)", "-2s"],
		["Duration.seconds(3) * 4", "12s"],
		["Duration.seconds(3) / 2", "1.5s"],
		["Duration.seconds(1) == Duration.milliseconds(1000)", "true"],
		["Duration.seconds(1) != Duration.milliseconds(1000)", "false"],
		["Duration.seconds(-1) < Duration()", "true"],
		["Duration.seconds(2) >= Duration.seconds(3)", "false"],
		["(Duration.seconds(3) - Duration.seconds(5)).abs()", "2s"],
		["Duration.milliseconds(1499).round_to(Duration.seconds(1))", "1s"],
		["Duration.milliseconds(1500).round_to(Duration.seconds(1))", "2s"],
		["Duration.milliseconds(-1500).round_to(Duration.seconds(1))", "-2s"],
		["Duration.milliseconds(-1499).round_to(Duration.seconds(1))", "-1s"],
		["Duration.milliseconds(1499).round_to(Duration())", "1.499s"],
	]);

	batch.test(
		"works as a map key, a list element and with compound assignment",
		`
import System

pub func main = () {
	var total = Duration()
	total += Duration.minutes(1)
	total -= Duration.seconds(1)
	total *= 2
	Console.write_line("\\{total}")

	var names = Map<Duration, string>()
	names.set(Duration.seconds(60), "minute")
	Console.write_line(names.get_or(Duration.minutes(1), "none"))

	var lengths = List<Duration>()
	lengths.push(Duration.hours(1))
	lengths.push(Duration.seconds(5))
	lengths.push(Duration.minutes(3))
	lengths.sort()
	for length of lengths {
		Console.write_line("\\{length}")
	}
}
`,
		"duration_containers",
		"1m58s\nminute\n5s\n3m0s\n1h0m0s\n",
		{ raw: true, js: true },
	);
});

describe("Instant", () => {
	batch.test(
		"measures a sleep",
		`
import System

pub func main = () {
	const started = Instant.now()
	Time.sleep(Duration.microseconds(1500))
	const slept = started.elapsed()
	Console.write_line("\\{slept >= Duration.microseconds(1500)}")
	// Nothing to wait for.
	Time.sleep(Duration.seconds(-5))
	Time.sleep(Duration())
	Console.write_line("\\{Instant.now() >= started}")
}
`,
		"instant_sleep",
		"true\ntrue\n",
		{ raw: true, js: true },
	);

	batch.test(
		"moves by a Duration, and subtracts to one",
		`
import System

pub func main = () {
	const start = Instant.now()
	const later = start + Duration.minutes(5)
	Console.write_line("\\{later - start} \\{start - later}")
	Console.write_line("\\{later > start} \\{later - Duration.minutes(5) == start}")
}
`,
		"instant_arithmetic",
		"5m0s -5m0s\ntrue true\n",
		{ raw: true, js: true },
	);

	batch.test(
		"Task.sleep fails in a cancelled task",
		`
import System

func nap = (out ! Cancelled) {
	Task.sleep(Duration.hours(1))!
}

pub func main = () {
	const started = Instant.now()
	async {
		var task = Coroutine(nap()).start()
		task.cancel()
		match task.result() {
			case .ok -> Console.write_line("slept")
			case .fail(e) -> Console.write_line("cancelled")
		}
	}
	Console.write_line("\\{started.elapsed() < Duration.minutes(30)}")
}
`,
		"task_sleep_cancelled",
		"cancelled\ntrue\n",
		{ raw: true },
	);
});

/** A checksum over the calendar fields of every 37th day for 2200 years each way. */
function calendar_checksum(): bigint {
	let sum = 0n;
	for (let day = -800000; day < 800000; day += 37) {
		const d = new Date(day * 86400000);
		const year_start = new Date(0);
		year_start.setUTCFullYear(d.getUTCFullYear(), 0, 1);
		const parts = [
			d.getUTCFullYear(),
			d.getUTCMonth() + 1,
			d.getUTCDate(),
			d.getUTCDay() || 7,
			day - year_start.getTime() / 86400000 + 1,
		];
		for (const part of parts) sum = (sum * 31n + BigInt(part)) % 1000000007n;
	}
	return sum;
}

const or_epoch = (e: string) => `(${e} ?? DateTime())`;

describe("DateTime", () => {
	batch.test(
		"the calendar agrees with JavaScript's, years before 0 included",
		`
import System

pub func main = () {
	var sum = 0
	for i of 0..43244 {
		const t = DateTime.from_unix((i * 37 - 800000) * 86400)
		for part of [t.year(), t.month(), t.day(), t.weekday().number(), t.day_of_year()] {
			sum = (sum * 31 + part) % 1000000007
		}
	}
	Console.write_line("\\{sum}")
}
`,
		"date_calendar",
		`${calendar_checksum()}\n`,
		{ raw: true, js: true },
	);

	prints("Unix times, before 1970 too", "date_unix", [
		["DateTime()", "1970-01-01T00:00:00Z"],
		["DateTime.from_unix(1767225599)", "2025-12-31T23:59:59Z"],
		["DateTime.from_unix(-1)", "1969-12-31T23:59:59Z"],
		["DateTime.from_unix_ms(-1)", "1969-12-31T23:59:59.999Z"],
		["DateTime.from_unix_ms(1500)", "1970-01-01T00:00:01.5Z"],
		["DateTime.from_unix_ns(-1)", "1969-12-31T23:59:59.999999999Z"],
		["DateTime.from_unix_ms(-1).to_unix()", "-1"],
		["DateTime.from_unix_ms(-1).to_unix_ms()", "-1"],
		["DateTime.from_unix_ns(-1).to_unix_ns()", "-1"],
		["DateTime.now() > DateTime.from_unix(1700000000)", "true"],
	]);

	prints("from_parts checks its parts", "date_from_parts", [
		[
			or_epoch(
				"DateTime.from_parts(2026, 12, 25, hour = 9, minute = 30, second = 5, nanosecond = 120)",
			),
			"2026-12-25T09:30:05.00000012Z",
		],
		[or_epoch("DateTime.from_parts(2024, 2, 29)"), "2024-02-29T00:00:00Z"],
		[or_epoch("DateTime.from_parts(0, 1, 1)"), "0000-01-01T00:00:00Z"],
		["DateTime.from_parts(2023, 2, 29) == null", "true"],
		["DateTime.from_parts(1900, 2, 29) == null", "true"],
		["DateTime.from_parts(2000, 2, 29) == null", "false"],
		["DateTime.from_parts(2026, 13, 1) == null", "true"],
		["DateTime.from_parts(2026, 0, 1) == null", "true"],
		["DateTime.from_parts(2026, 4, 31) == null", "true"],
		["DateTime.from_parts(2026, 4, 0) == null", "true"],
		["DateTime.from_parts(2026, 4, 1, hour = 24) == null", "true"],
		["DateTime.from_parts(2026, 4, 1, minute = 60) == null", "true"],
		["DateTime.from_parts(2026, 4, 1, second = -1) == null", "true"],
		["DateTime.from_parts(2026, 4, 1, nanosecond = 1000000000) == null", "true"],
		["DateTime.from_parts(10000, 1, 1) == null", "true"],
		["DateTime.days_in_month(2024, 2)", "29"],
		["DateTime.days_in_month(2026, 9)", "30"],
		["DateTime.days_in_month(2026, 13)", "0"],
	]);

	const jan31 = or_epoch("DateTime.from_parts(2024, 1, 31, hour = 12)");
	prints("arithmetic, with the month's last day when it is too short", "date_arithmetic", [
		[`${jan31}.add_months(1)`, "2024-02-29T12:00:00Z"],
		[`${jan31}.add_months(13)`, "2025-02-28T12:00:00Z"],
		[`${jan31}.add_months(-2)`, "2023-11-30T12:00:00Z"],
		[`${jan31}.add_months(-1)`, "2023-12-31T12:00:00Z"],
		[`${jan31}.add_months(1).add_years(1)`, "2025-02-28T12:00:00Z"],
		[`${jan31}.add_days(-31)`, "2023-12-31T12:00:00Z"],
		[`${jan31} + Duration.milliseconds(1500)`, "2024-01-31T12:00:01.5Z"],
		[`${jan31} - Duration.nanoseconds(1)`, "2024-01-31T11:59:59.999999999Z"],
		[`${jan31} - Duration.milliseconds(-1)`, "2024-01-31T12:00:00.001Z"],
		[`${jan31}.add_days(2) - ${jan31}`, "48h0m0s"],
		[`${jan31} - DateTime.from_unix(-100000000000)`, "2562047h47m16.854775807s"],
		[`${jan31}.start_of_day()`, "2024-01-31T00:00:00Z"],
		[`${jan31} < ${jan31} + Duration.nanoseconds(1)`, "true"],
		[`${jan31}.weekday()`, "Wednesday"],
		[`${jan31}.weekday() == .wednesday`, "true"],
	]);

	const PARSED: [text: string, result: string][] = [
		["2026-12-25T09:30:00Z", "2026-12-25T09:30:00Z"],
		["2026-12-25t09:30:00z", "2026-12-25T09:30:00Z"],
		["2026-12-25T09:30:00.500+02:00", "2026-12-25T09:30:00.5+02:00"],
		["2026-12-25T09:30:00,25-0530", "2026-12-25T09:30:00.25-05:30"],
		["2026-12-25 09:30", "2026-12-25T09:30:00Z"],
		["2026-12-25T09:30+01", "2026-12-25T09:30:00+01:00"],
		["2026-12-25", "2026-12-25T00:00:00Z"],
		["1969-12-31T23:59:59.9999999999Z", "1969-12-31T23:59:59.999999999Z"],
		["1850-01-01T00:00:00+00:19:32", "1850-01-01T00:00:00+00:19:32"],
		["2026-12-25T09:30:00-00:00", "2026-12-25T09:30:00Z"],
		["2026-02-29", "null"],
		["2026-12-25T", "null"],
		["2026-12-25T24:00:00Z", "null"],
		["2026-12-25T09:30:60Z", "null"],
		["2026-12-25T09:30:00.Z", "null"],
		["2026-12-25T09:30:00Z ", "null"],
		["2026-12-25T09:30:00+24:00", "null"],
		["2026-12-25T09:30:00+0", "null"],
		["2026-1-05", "null"],
		["-2026-01-05", "null"],
		["tomorrow", "null"],
		["", "null"],
	];
	batch.test(
		"parse_or_null reads RFC 3339",
		`
import System

pub func main = () {
	for text of [${PARSED.map((p) => JSON.stringify(p[0])).join(", ")}] {
		const t = DateTime.parse_or_null(text)
		if t == null {
			Console.write_line("null")
		} else {
			Console.write_line("\\{t}")
		}
	}
}
`,
		"date_parse_iso",
		PARSED.map((p) => `${p[1]}\n`).join(""),
		{ raw: true, js: true },
	);

	const morning = or_epoch(
		"DateTime.from_parts(2026, 3, 5, hour = 9, minute = 7, second = 2, nanosecond = 987654321)",
	);
	prints("format", "date_format", [
		[`${morning}.format("yyyy-MM-dd HH:mm:ss.fff")`, "2026-03-05 09:07:02.987"],
		[`${morning}.format("d/M/yy H:m:s")`, "5/3/26 9:7:2"],
		[`${morning}.format("dddd d MMMM, h:mm tt")`, "Thursday 5 March, 9:07 AM"],
		[`${morning}.format("ddd dd MMM")`, "Thu 05 Mar"],
		[
			`(${morning} + Duration.hours(12)).format("hh:mm tt 'at' 'o''clock' ''")`,
			"09:07 PM at o'clock '",
		],
		[`DateTime().format("h tt, HH")`, "12 AM, 00"],
		[`${morning}.format("f fffffffff K zzz")`, "9 987654321 Z +00:00"],
		[`${morning}.to_offset(Duration.minutes(-90)).format("HH:mm K zzz")`, "07:37 -01:30 -01:30"],
		// Runs that stand for nothing.
		[`${morning}.format("YYYY MMMMM yyy q")`, "YYYY MMMMM yyy q"],
	]);

	const PATTERNS: [text: string, pattern: string, result: string][] = [
		["Fri, 25 Dec 2026 21:30:05 GMT", "ddd, dd MMM yyyy HH:mm:ss 'GMT'", "2026-12-25T21:30:05Z"],
		["friday 25 DECEMBER 2026", "dddd d MMMM yyyy", "2026-12-25T00:00:00Z"],
		["20261225T213005.123", "yyyyMMddTHHmmss.fff", "2026-12-25T21:30:05.123Z"],
		["5/6/98 12:07 am", "d/M/yy h:mm tt", "1998-06-05T00:07:00Z"],
		["25/12/68 12:07 PM", "d/M/yy h:mm tt", "2068-12-25T12:07:00Z"],
		["09:15 +05:30", "HH:mm zzz", "1970-01-01T09:15:00+05:30"],
		["Thu, 25 Dec 2026", "ddd, dd MMM yyyy", "null"],
		["31 Apr 2026", "d MMM yyyy", "null"],
		["13:00 PM", "h:mm tt", "null"],
		["09:00 PM", "HH:mm tt", "null"],
		["2026-12-25", "yyyy/MM/dd", "null"],
		["2026-12-25x", "yyyy-MM-dd", "null"],
		["2026-12", "yyyy-MM-dd", "null"],
		["1/2/2026", "dd/MM/yyyy", "null"],
	];
	batch.test(
		"parse_or_null with a pattern",
		`
import System

func show = (string text, string pattern) {
	const t = DateTime.parse_or_null(text, pattern)
	if t == null {
		Console.write_line("null")
	} else {
		Console.write_line("\\{t}")
	}
}

pub func main = () {
${PATTERNS.map((p) => `\tshow(${JSON.stringify(p[0])}, ${JSON.stringify(p[1])})`).join("\n")}
}
`,
		"date_parse_pattern",
		PATTERNS.map((p) => `${p[2]}\n`).join(""),
		{ raw: true, js: true },
	);

	batch.test(
		"local time follows TZ, daylight saving included",
		`
import System

func show = (DateTime? t) {
	Console.write_line("\\{t ?? DateTime()}")
}

pub func main = () {
	Env.set("TZ", "America/New_York")
	show(DateTime.from_unix(1782000000).to_local())
	show(DateTime.from_unix(1767000000).to_local())
	// The clocks skip from 02:00 to 03:00.
	show(DateTime.from_local_parts(2026, 3, 8, hour = 1, minute = 59))
	show(DateTime.from_local_parts(2026, 3, 8, hour = 2, minute = 30))
	show(DateTime.from_local_parts(2026, 3, 8, hour = 3))
	// They go back from 02:00 to 01:00.
	show(DateTime.from_local_parts(2026, 11, 1, hour = 0, minute = 30))
	show(DateTime.from_local_parts(2026, 11, 1, hour = 1, minute = 30))
	show(DateTime.from_local_parts(2026, 11, 1, hour = 2))
	Console.write_line("\\{DateTime.from_local_parts(2026, 2, 30) == null}")

	Env.set("TZ", "Asia/Kolkata")
	const t = DateTime.from_unix(0).to_local()
	Console.write_line("\\{t} \\{t.offset()} \\{t.hour()} \\{t.start_of_day()}")
	Console.write_line("\\{t.to_utc()} \\{t == t.to_utc()} \\{t.to_offset(Duration.hours(-5))}")

	Env.set("TZ", "UTC0")
	Console.write_line("\\{DateTime.now_local().offset()}")
}
`,
		"date_local",
		`2026-06-20T20:00:00-04:00
2025-12-29T04:20:00-05:00
2026-03-08T01:59:00-05:00
2026-03-08T03:30:00-04:00
2026-03-08T03:00:00-04:00
2026-11-01T00:30:00-04:00
2026-11-01T01:30:00-04:00
2026-11-01T02:00:00-05:00
true
1970-01-01T05:30:00+05:30 5h30m0s 5 1970-01-01T00:00:00+05:30
1970-01-01T00:00:00Z true 1969-12-31T19:00:00-05:00
0s
`,
		{ raw: true, js: true },
	);
});
