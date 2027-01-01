# Possible improvements

Ideas for the language and the library that came up while the compiler was being written in Nomen. They were noted with 0.19, so
check first whether one still holds.

## Language and library

- Changing a field through a borrow invalidates more borrows than it needs to.
- A free function can't return a borrow of a global (`ref out`), and the error
  for it brings a second one about `_recv_N`.
- `ref x = list.at_or_panic(i)` is an error, because only `.at(i)` borrows, and
  that needs a proof an id from elsewhere can't give. If the checked read could
  borrow too, a table of records could be a `StableList<T>`. It is a
  `List<Box<T>>` now, which costs an allocation and about 16 bytes for each.
- `text += "…\{f(x)}…"` copies all of `text` before calling `f`, in case `f` changes it, so building a
  long string that way is quadratic. The checker knows what a function writes, so it could skip the
  copy when `f` can't reach `text`. (The translator makes the new part first instead.)
- A container written in Nomen can't lend an element to be changed in place: `table.at(id).name = x` is
  "returns a copy" unless each element is in a `Box`, though `List.at` can. So a table of records in
  shared blocks needs a box for each, or a copy out and back for each write.
- `List.reserve` is internal, so a program that knows how long a list will be can't say so.
