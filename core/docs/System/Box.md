# Box

## `mv struct Box<T> : BoxReferable<T>`

An owning pointer to a heap-allocated value. Use it for recursive structs and stable
addresses (`var Box<Node>? next`); fields and methods of the boxed value are reached
straight through the box (`box.value` for a boxed struct's `value` field).

**Members:**

- `mv T __value` — The boxed value. You never name this field: access through the box is transparent.
