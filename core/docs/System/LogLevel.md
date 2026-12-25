# LogLevel

## `enum LogLevel`

How much a log line matters, from least to most.

**Members:**

- `case debug` — Detail for finding a problem, usually left out.
- `case info` — What normally happens.
- `case warning` — Something is wrong, but the program carries on as it should.
- `case error` — Something couldn't be done.
- `case off` — Above every line: nothing is written.
