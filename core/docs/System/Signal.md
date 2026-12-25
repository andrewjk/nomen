# Signal

## `struct Signal`

Lets a program notice Ctrl-C instead of being stopped by it.

After `catch_interrupt`, pressing Ctrl-C (SIGINT) no longer ends the program. It is
recorded, and `interrupted` reports it, so a loop can stop at a good moment and clean up.

```
Signal.catch_interrupt()
while !Signal.interrupted() {
    Time.sleep_ms(50)
}
Console.write_line("stopping")
```

Programs this one starts still stop on Ctrl-C.

**Members:**

- `func catch_interrupt = ()` — Record Ctrl-C from now on instead of stopping the program. A read that is waiting (`Console.read_line`) keeps waiting, so poll `interrupted` where the program can act. On the JS target this does nothing: Ctrl-C still stops the program.
- `func interrupted = (out bool)` — Whether Ctrl-C was pressed since the last call. Always false before `catch_interrupt`.
