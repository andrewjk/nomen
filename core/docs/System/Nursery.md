# Nursery

## `struct Nursery: Sendable`

A handle to a named `async` block (`async pool { … }`), for spawning tasks into it from
another function: pass it with `ref` and call `pool.spawn(work(n))`. The block waits for
every task spawned into it before it exits. Options go on the declaration, as in
`async pool = Nursery(timeout = 2000) { … }`.
