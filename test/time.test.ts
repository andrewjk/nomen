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
