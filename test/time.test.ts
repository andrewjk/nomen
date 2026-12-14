import { describe, test } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("time");

describe("Time", () => {
	batch.test(
		"Time.now_ms returns a positive value",
		`
const uint64 t = Time.now_ms()
if t > 0 {
	Console.write("ok")
} else {
	Console.write("bad")
}
`,
		"time_now_ms",
		"ok",
	);

	batch.test(
		"Time.now_unix returns a positive value",
		`
const uint64 t = Time.now_unix()
if t > 0 {
	Console.write("ok")
} else {
	Console.write("bad")
}
`,
		"time_now_unix",
		"ok",
	);

	batch.test(
		"Time.sleep_ms advances the clock",
		`
const uint64 before = Time.now_ms()
Time.sleep_ms(60)
const uint64 after = Time.now_ms()
if after > before {
	Console.write("slept")
} else {
	Console.write("nosleep")
}
`,
		"time_sleep",
		"slept",
	);
});
