# Queue

## `mv struct Queue<T>: Enumerable<T>, Copyable, SlotBorrowable<T>`

A first-in, first-out queue: `push` adds at the back and `pop` takes from the front, both
in constant time. `push_front` and `pop_back` work the other ends, so it is also a
double-ended queue.

```
var jobs = Queue<string>()
jobs.push("wash")
jobs.push("dry")
while jobs.length > 0 {
    Console.write_line(jobs.pop())   // wash, then dry
}
```

**Members:**

- `readonly int length: length >= 0 = 0` — The number of elements in the queue.
- `func push = (ref self { items }, mv T value, out: self.length += 1)` — Add `value` at the back. The value moves into the queue.
- `func push_front = (ref self { items }, mv T value, out: self.length += 1)` — Add `value` at the front, so it is the next one `pop` returns. The value moves into the queue.
- `func pop = (ref self { items }, mv out T: self.length -= 1)` — Remove and return the front element. Panics with "queue is empty" when there is none: check `length` first, or use `pop_or_null`.
- `func pop_or_null = (ref self { items }, mv out T?)` — Remove and return the front element, or `null` when the queue is empty.
- `func pop_back = (ref self { items }, mv out T: self.length -= 1)` — Remove and return the back element. Panics with "queue is empty" when there is none: check `length` first, or use `pop_back_or_null`.
- `func pop_back_or_null = (ref self { items }, mv out T?)` — Remove and return the back element, or `null` when the queue is empty.
- `func first = (self, ref out T)` — The front element, left in the queue. Panics with "queue is empty" when there is none: check `length` first, or use `at_or_null(0)`.
- `func at = (self, int i: i >= 0 && i < self.length, ref out T)` — The element at position `i`, counting from the front. The index must be provably within `[0, length)`; use `at_or_null` or `at_or_panic` otherwise.
- `func at_or_null = (self, int i, ref out T?)` — The element at position `i`, counting from the front, or `null` when `i` is out of range.
- `func at_or_panic = (self, int i, ref out T)` — The element at position `i`, counting from the front. Panics with "index out of range" when `i` is outside `[0, length)`.
- `func clear = (ref self { items }, out: self.length = 0)` — Remove every element. The storage is kept, so refilling the queue allocates nothing.
- `func copy = (self, out Queue<T>)` — A deep copy: a new queue holding an independent copy of every element. Not available for class or trait element types.
