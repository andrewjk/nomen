# Test

## `mv struct Tester`

Records assertions and benchmarks for one test file.

A test function receives the tester by mutable reference:

	import System::Test

	pub func test_add = (ref Tester t) {
		t.expect(add(1, 1) == 2, "1 + 1 should be 2")
	}

Once an assertion in a test fails the remaining assertions in that test are
skipped, so a single root cause reports as a single failure. Check
`t.has_failed` to bail out of expensive follow-up work yourself.

**Members:**

- `var has_failed = false` — Whether the current test has recorded a failure. Check it to skip expensive follow-up work.
- `var bench_pending = false` — Whether a benchmark is waiting to be timed. The `nomen test` harness reads and resets it; tests don't use it directly.
- `mv bench_label = ""` — The label of the benchmark waiting to be timed. The `nomen test` harness reads it; tests don't use it directly.
- `var bench_samples = 1000` — How many iterations the harness runs a benchmark for (1000 unless set by `bench_n`).
- `func audit_count = (out int64)` — The program's current count of allocations not yet freed. `nomen test --audit` reads it around each test to find leaks.
- `func begin_test = (ref self { current }, string name)` — Harness hook: start test `name`. Called by the `main` that `nomen test` generates, not by test code.
- `func end_test = (ref self {})` — Harness hook: finish the current test and report it.
- `func any_failed = (self, out bool)` — Harness hook: whether any test in this file failed.
- `func expect = (ref self {}, bool condition, string message)` — Record a passing or failing assertion. Does nothing once the current test has already failed.
- `func equal<T> = (ref self {}, T actual, T expected, string message = "")` — Assert that two values are equal, showing both when they aren't. Does nothing once the current test has already failed.
- `func fail = (ref self {}, string message)` — Record an unconditional failure. Useful for branches that should be unreachable.
- `func expect_panic = (ref self {}, string message)` — Expect the rest of this test to panic, with a message that contains `message`. The test fails if it gets to its end instead. The other tests in the file still run.
- `func expect_output = (ref self {}, string text)` — Expect this test to print `text`, and nothing else. It is compared when the test has ended, so this can be anywhere in it. What goes to stderr doesn't count.
- `func expect_exit = (ref self {}, int code)` — Expect the rest of this test to end the program with this exit code. The other tests in the file still run.
- `func expect_compiles = (ref self {}, string source)` — Expect `source` to compile. It is written as for `expect_error`.
- `func expect_warning = (ref self {}, string source, string message, int line = 0)` — Expect `source` to compile with a warning whose message contains `message`, or whose code is `message`. It is written as for `expect_error`.
- `func expect_no_warnings = (ref self {}, string source)` — Expect `source` to compile without warnings. It is written as for `expect_error`.
- `func expect_error = (ref self {}, string source, string message, int line = 0)` — Expect `source` not to compile, with an error whose message contains `message` or whose code is `message`. `source` is what the body of a function in this file could hold, and is written as a string literal, because `nomen test` compiles it with the file.
- `func assert = (ref self {}, int? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, uint? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, int64? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, uint64? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, int8? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, uint8? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, float? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, bool? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, char? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func assert = (ref self {}, string? value, string message)` — Assert that `value` is not null, failing the test with `message` otherwise.
- `func bench = (ref self { bench_label }, string label, func() body)` — Register a benchmark. The timing itself is run by the `nomen test` harness — Nomen cannot call a function pointer from a parameter (the C backend has no way to emit it), so `bench` only *captures* the function and the harness measures it and reports the result via `record_bench`.
- `func bench_n = (ref self { bench_label }, string label, func() body, int samples)` — Like `bench`, but the harness runs exactly `samples` iterations. Use it for slow functions (where the default 1000 would dominate the suite) or for reproducible sample counts.
- `func record_bench = (ref self {}, string label, int n, int min, int median, int max, float mean, float stddev)` — Emit a benchmark record. Called by the `nomen test` harness after it has measured `bench_fn` itself — durations are nanoseconds and the harness passes the summary statistics it computed.
