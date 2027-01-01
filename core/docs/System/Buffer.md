# Buffer

## `mv struct Buffer<T>: Copyable, SlotBorrowable<T>, SlotStorable<T>`

A flat, low-level block of `cap` slots of type `T`: the backing store `List`, `Map` and the
other collections are built on. It has a capacity but no length, so you track which
slots are filled yourself; most code should use `List` instead.

**Members:**

- `readonly int cap: cap >= 0 = 0` — The number of slots. Read-only: only the buffer's own methods change it.
- `func alloc = (ref self {}, int size, out int: out >= size && self.cap = size)` — Allocate `size` zeroed slots, replacing the current storage, and return the new capacity. Panics if `size` is negative.
- `func grow = (ref self {}, int needed, out int: out >= needed && self.cap >= needed && self.cap += 0)` — Grow to at least `needed` slots, keeping existing slots' contents, and return the new capacity.
- `func load = (self, int i: i >= 0 && i < self.cap, ref out T)` — The value in slot `i` (a copy for strings and other owning values).
- `func move = (ref self {}, int i: i >= 0 && i < self.cap, mv out T)` — Move the value out of slot `i` and return it, leaving the slot zeroed. The caller now owns the value.
- `func modify = (ref self {}, int i: i >= 0 && i < self.cap, func(T, out T) f)` — Replace the value in slot `i` with `f(old value)`, freeing the old value. Safe even when the new value is derived from the old one.
- `func replace = (ref self {}, int i: i >= 0 && i < self.cap, mv T val)` — Store `val` in slot `i`, freeing the value it replaces. Correct for both empty and occupied slots.
- `func set = (ref self {}, int i: i >= 0 && i < self.cap, mv T value)` — Store `value` in slot `i`, freeing the value it replaces. The value moves into the buffer.
- `func shift = (ref self {}, int dst: dst >= 0 && dst < self.cap, int src: src >= 0 && src < self.cap)` — Move the value in slot `src` into slot `dst` (freeing what `dst` held) and zero `src`, so exactly one slot owns it.
- `func slice = (self, int start: start >= 0, int end: end >= start && end <= self.cap, out view T)` — A borrowed view of the slots in `[start, end)`, without copying. The view may not outlive the buffer and is invalidated if the buffer is reassigned.
- `func copy = (self, out Buffer<T>: out.cap == self.cap)` — A deep copy: a new buffer of the same capacity with an independent copy of every slot.
