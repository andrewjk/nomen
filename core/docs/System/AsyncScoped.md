# AsyncScoped

## `trait AsyncScoped`

A marker trait for values that can't outlive the `async` block they were
made in (a started `Task`, or a struct that holds one). They are never
`Sendable`.
