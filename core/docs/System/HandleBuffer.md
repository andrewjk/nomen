# HandleBuffer

## `mv struct HandleBuffer<T>: Copyable`

A flat buffer of owned handles of type T — the backing store for collections of class instances and traits

**Members:**

- `readonly int cap: cap >= 0 = 0` — The number of slots. Read-only: only the buffer's own methods change it.
- `func alloc = (ref self {}, int size, out int: out >= size && self.cap = size)` — Allocate `size` empty slots, replacing the current storage, and return the new capacity.
- `func grow = (ref self {}, int needed, out int: out >= needed && self.cap += 0)` — Grow to at least `needed` slots, keeping existing slots, and return the new capacity.
- `func load = (self, int i: i >= 0 && i < self.cap, ref out T)` — The object in slot `i`, borrowed (the slot still owns it).
- `func move = (ref self {}, int i: i >= 0 && i < self.cap, mv out T)` — Move the object out of slot `i` and return it, leaving the slot empty. The caller now owns it.
- `func modify = (ref self {}, int i: i >= 0 && i < self.cap, func(mv T, out T) f)` — Replace the object in slot `i` with `f(old object)`.
- `func copy = (self, out HandleBuffer<T>: out.cap == self.cap)` — A new buffer of the same capacity, holding a clone of every `Box<T>` in this one (empty slots stay empty). Only `Box<T>` elements can be copied: other class and trait instances have no clone, and the checker rejects a container copy that would reach here for them.
- `func replace = (ref self {}, int i: i >= 0 && i < self.cap, mv T val)` — Store `val` in slot `i`, destroying the object it replaces.
- `func shift = (ref self {}, int dst: dst >= 0 && dst < self.cap, int src: src >= 0 && src < self.cap)` — Move the object in slot `src` into slot `dst` (destroying what `dst` held) and empty `src`.
- `func slice = (self, int start: start >= 0, int end: end >= start && end <= self.cap, out view T)` — A borrowed view of the slots in `[start, end)`. Invalidated if the buffer is reassigned.
