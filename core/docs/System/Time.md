# Time

## `struct Time`

Wall-clock time and sleeping (`now_ms`/`now_unix`/`sleep_ms`)

**Members:**

- `now_ms() -> uint64`
- `now_unix() -> uint64`
- `sleep_ms(uint64 ms)` (inside a coroutine it parks, so its worker runs other coroutines; a cancelled task stops sleeping early)
