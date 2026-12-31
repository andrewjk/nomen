# Possible improvements

Collected while porting the compiler from TypeScript. The port stays close to
the original, so these are for later. "Kept" means the port does the same.

## Compiler design

- **aarch64 backend:** its optimiser passes match assembly text with regexes
  (68k lines) and take most of a release build. Work on instruction records
  and print them once at the end.
- **Checker:** each branch copies every visible value's facts
  (`clone_status`), and a call drops facts by looking at all of them. Keep the
  facts in a table with an undo log, or share them until one is written. The
  copied traits, enums and bitsets are almost never changed, and merging the
  values after a branch does nothing when no arm learned a fact.
- **Checker and backends:** the ASTs are walked again for each question
  (moves, borrows, effects, names). Collect what the walks look for once per
  function.
- **Struct lookups:** `structs_named` finds types by name without a scan, but
  returns a new list each time, and enums, bitsets and traits are still
  scanned. Give each scope a symbol table.
- **Tokens:** each owns its text, and `peek_current` copies it. Use spans of
  the source, and an interned kind to compare.
- **Backends:** `last_result_is_heap` and similar flags say what the previous
  expression did, and go stale. Return the ownership with the value instead.

- **Node kinds** are compared as strings (`node_type == "func_call"`). Use an
  enum: it would also let a `match` be checked for missing kinds.
- **Emitted code** is one string grown by `+=`. The C backend grows it in place
  now; the aarch64 backend still copies all of it each time.
- **Memory:** records, lists and maps are handles into global pools. Those that
  plainly never leave a function are freed there (`lend.mjs`), and those nothing
  lasting can hold are freed after each declaration (`regions.mjs`). The rest are
  kept until the end: a self-build keeps about 10 million numbers, in a long tail
  of functions that each keep a few percent. Nodes that own their children, and an
  arena for each function's scratch data, would free those too.
  The plan is in `DATA_MODEL.md`.
- **Numbers in records are 64-bit** because `NO_INT` stands for a missing one.
  Positions and counts would fit in 32 with a smaller stand-in. (Ids and names
  already take 32: `narrow.mjs`.)
- **Names are numbers**: `intern.mjs` turns the string fields of records, the
  keys of maps, and many parameters into places in one table of strings. A
  `Name` type with its own literals would let the source say so.
- **Strings passed to functions that may grow a pool are copied first.** With
  names as numbers, about 1,100 of those copies are left.
- **Nodes** take about 600 bytes each: the base record has every field that two
  or more classes share. Give calls, types and statements a part of their own.
- **Compiling twice:** when the first try fails, the second starts with all of
  the first one's data still in memory.
- **`format` on many files** keeps every file's data until the end.

- **Untyped values** (`mixed.*`): what TypeScript typed as `any`. Most of them
  are a node, so give them their type (`scan_borrow_only_strings` reads 10
  fields of each node by name).
- **Walking a node's children** lists the names of its fields, then looks each
  one up. Write one `children(node)` per class.

- **Regex matches** are arrays of owned strings, one per group. Most callers
  want one group, or only whether it matched. Return spans.
- **Assembly passes** each leave millions of small arrays behind, which are
  freed together between passes (`build_aarch64_scratch.nm`), keeping only the
  lines. An arena per pass would do the same without the lists of what to keep.
- **A pass gives back its input when nothing changed**, so its caller can't tell
  whether the array it gets is a new one, and frees neither. Return `changed`
  and fill an array the caller owns.
- **About 90 assembly passes** each go over every line of the program, and take
  most of an aarch64 build in both versions. Run them a function at a time: less
  memory, and several functions at once. The few that need the whole program
  (tail targets, calls to small functions) can come first or last.
- **Known limit: the port can't build itself for aarch64** on a 16 GB machine. It is stopped at 7.8 GB, where the
  TypeScript version finishes in 27 minutes with 6.8 GB. The passes above hold the whole program's text while its
  tree is still in memory. It builds itself to C, and smaller programs build for aarch64 as before. Left for
  `FAST_COMPILER_PLAN.md`, which replaces that code.
- **Compiled patterns** made for one name (`OVERFLOW_BASE_<label>_`) are kept, up
  to 4,096 of them (88 MB). Search for the text instead.
- **Sorting** (`ints.sort`, `strs.sort`, sorts with a comparison) is by
  insertion, so quadratic. Fine for the short lists it gets; the library's sort
  would do.
- **Text is indexed a character at a time** through functions that check the
  bounds and copy (`text_at`). Scan bytes instead.

## Behaviour to fix in both versions

- Block comment checks search the rest of the source for a file marker once per
  comment. Quadratic with no marker after them. Fixed in the port.
- Cloning a type has several versions that keep different fields. The one used
  for `x ?? return` drops the position. Kept.
- `clone_node` drops a declaration's constraint, a function's type parameters
  and `foreign`/`unsafe` marks, and qualifiers. Kept.
- `name_start` of an inferred `view`/`ref` binding holds a token index, not a
  source offset. Kept.
- `pub foreign func` always reports an error, as `foreign` isn't skipped. Kept.
- A stray `else` in an `unsafe` block loops forever. The port stops.
- Reading past the last token throws, so some truncated files crash the
  original. The port reports errors.
- A source that ends inside `"\{` gives an extra `{` token, and a lone `"` as a
  panic message is kept as the text. The port does neither.
- A program with any error is checked twice (`parse_program`), the second time with every library body, in case
  the first check wrongly skipped one. The first tree is still in memory then, so a large program with one mistake
  can run out of memory (the port's own source: over 6 GB) without ever printing it. Drop the first tree
  before the second check, or only check again for errors a skipped body can cause.
- The needless `.copy()` warning takes a literal for a variable: `Array<int>.with(1, 5)` links the
  array to a variable called `5`, and the `5` in its type (its length) then counts as a use that
  could change it, so the copy isn't reported.

## Language and library

- One big C file needs a lot of memory at `-O2`. Splitting the output into
  parts that compile side by side took the port from several minutes to one,
  as long as each part gets an inline copy of the small functions.
- Every struct starts with a pointer to its traits, used or not, and so does
  each struct inside it: three of the six words of a boxed `List<int>`. Leave
  it out of structs that never become a trait value.
- `StringBuilder.append(call())` picks the `char` overload.
- `for x of boxed.items` loses the list's element type.
- Changing a field through a borrow invalidates more borrows than it needs to.
- A free function can't return a borrow of a global (`ref out`), and the error
  for it brings a second one about `_recv_N`.
- `ref x = list.at_or_panic(i)` is an error, because only `.at(i)` borrows, and
  that needs a proof an id from elsewhere can't give. If the checked read could
  borrow too, a table of records could be a `StableList<T>`. It is a
  `List<Box<T>>` now, which costs an allocation and about 16 bytes for each.
- `Math` has no integer `min`/`max`.
- `Regex` recurses for each round of a repeated group (`FOLLOWUP.md`), so the
  compiler needs a big stack for a long string literal in the generated C.
- `text += "…\{f(x)}…"` copies all of `text` before calling `f`, in case `f` changes it, so building a
  long string that way is quadratic. The checker knows what a function writes, so it could skip the
  copy when `f` can't reach `text`. (The translator makes the new part first instead.)
- `mark_unused_params` looks for a parameter's name in the emitted body, which includes the paths in
  `#line`: in a folder called `self`, an unused `self` isn't noticed.
- A program that recurses as deeply as the compiler needs a larger stack than the CLI links with, and
  an unoptimised build needs far more (1.2 MB for each `check_function_call`).
- A container written in Nomen can't lend an element to be changed in place: `table.at(id).name = x` is
  "returns a copy" unless each element is in a `Box`, though `List.at` can. So a table of records in
  shared blocks needs a box for each, or a copy out and back for each write.
- `List.reserve` is internal, so a program that knows how long a list will be can't say so.
