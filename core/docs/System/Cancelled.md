# Cancelled

## `error Cancelled`

Why a wait on a task gave up: the task doing the waiting was cancelled before the task it
waited on finished.

```
func worker = (out int ! Cancelled) {
    async {
        var t = Coroutine(compute()).start()
        const n = t.result()!
        return n * 2
    }
}
```

A fallible task's `result()` composes it with the task's own errors: a task running an
`out int ! FetchError` function gives `int ! FetchError, Cancelled`.

**Members:**

- `case cancelled` — The waiting task was cancelled before the task it waited on finished.
