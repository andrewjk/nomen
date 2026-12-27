# PriorityQueue

## `mv struct PriorityQueue<T, TP: OrderedElement>: Copyable`

A queue that gives back the value with the smallest priority first. Values with equal
priorities come out in the order they went in. `push` and `pop` take time proportional to
the logarithm of the length.

The priority can be any type `<` orders: a number, `char`, `string`, or a struct with
`#op_cmp`. For the largest first, negate a number, or give a struct the reverse order.

```
var due = PriorityQueue<string, int>()
due.push("sweep", 30)
due.push("cook", 10)
while due.length > 0 {
    Console.write_line(due.pop())   // cook, then sweep
}
```

**Members:**

- `readonly int length: length >= 0 = 0` — The number of values in the queue.
- `func push = (ref self { arrivals, priorities, values }, mv T value, mv TP priority, out: self.length += 1)` — Add `value` with the given priority. Both move into the queue.
- `func pop = (ref self { arrivals, priorities, values }, mv out T: self.length -= 1)` — Remove and return the value with the smallest priority. Panics with "queue is empty" when there is none: check `length` first, or use `pop_or_null`. Read its priority first, with `first_priority`, when you need that too.
- `func pop_or_null = (ref self { arrivals, priorities, values }, mv out T?)` — Remove and return the value with the smallest priority, or `null` when the queue is empty.
- `func first = (self, ref out T)` — The value with the smallest priority, left in the queue. Panics with "queue is empty" when there is none: check `length` first, or use `first_or_null`.
- `func first_or_null = (self, ref out T?)` — The value with the smallest priority, left in the queue, or `null` when the queue is empty.
- `func first_priority = (self, ref out TP)` — The smallest priority: that of the value `pop` returns next. Panics with "queue is empty" when there is none: check `length` first, or use `first_priority_or_null`.
- `func first_priority_or_null = (self, ref out TP?)` — The smallest priority, or `null` when the queue is empty.
- `func clear = (ref self { arrivals, priorities, values }, out: self.length = 0)` — Remove every value. The storage is kept, so refilling the queue allocates nothing.
- `func copy = (self, out PriorityQueue<T, TP>)` — A deep copy: a new queue with an independent copy of every value and priority. Not available for class or trait values.
